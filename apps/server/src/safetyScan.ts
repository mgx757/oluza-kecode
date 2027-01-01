import { createHmac } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { bySafetyLevel, LEGACY_NAME, type SafetyFinding, type SafetyGap, type SafetyLevel, type SafetyPackage, type SafetySecret } from "@seework/shared";
import { codeFiles } from "./browserSource.js";
import { riskInLine } from "./codeScan.js";
import { git } from "./git.js";
import { redactSecrets, scope as logScope } from "./log.js";
import { askOsv, compareVersions, fixedVersion, PINNED_FILES, privateEcosystems, readPinned, SOURCE_FILES, type PinnedPackage } from "./osvPackages.js";
import { secretsInLine } from "./secretScan.js";
import { isLockFile, npmVulns, readLock, type LockedPackage, type NpmAdvisory } from "./vulnScan.js";

/**
 * فحص المشروع كله، مو تغييرات محادثة: ملفاته الحين (بدون اللي يتجاهلها git)، وتاريخه، وحزمه كلها.
 * نفس أنماط فحص الدمج. قراءة بس، وما ينشغّل شي من المشروع، وقيمة السر ما تطلع من هنا.
 */
const log = logScope("server");

const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_LOCK_BYTES = 30 * 1024 * 1024;
const MAX_LOCKS = 60;
const MAX_CODE_LINE = 160;
/** سطر أطول من كذا (ملف مضغوط) ينفحص مقطّعاً، فالأنماط ما تطوّل عليه */
const PIECE = 8000;
const OVERLAP = 300;
const HISTORY_MS = 3 * 60_000;
const HISTORY_COMMITS = 10_000;
const HISTORY_BYTES = 400 * 1024 * 1024;

const GENERATED = /(?:^|\/)(?:node_modules|vendor|dist|build|out|coverage|target|\.next|\.venv|venv)\//i;
const SAMPLE = /(?:^|\/)(?:tests?|__tests__|specs?|fixtures?|mocks?|__mocks__|examples?|docs?)\/|\.(?:test|spec)\.|\.(?:md|mdx|example|sample|template|dist)$/i;
/** ملفات أسرار بطبيعتها: وجودها في git ملاحظة حتى لو ما عرفنا اللي فيها */
const SECRET_FILE = /(?:^|\/)\.env(?:\.[\w.-]+)?$|\.(?:p12|pfx|jks|keystore|ppk|kdbx)$/i;
const NOT_SECRET_FILE = /\.(?:example|sample|template|dist|defaults?|schema)$|(?:^|\/)debug\.keystore$/i;

const CODE_LEVEL = { command: "high", sql: "high", deserialize: "high", eval: "medium", html: "medium", tls: "medium" } as const;

export interface ScanResult {
  findings: SafetyFinding[];
  files: number;
  packages: number;
  gaps: SafetyGap[];
}

/** المعرّف بمفتاح محلي: بصمة كلمة سر قصيرة بدونه تنكشف بالتجربة */
export const findingId = (salt: string, ...parts: string[]) => createHmac("sha256", salt).update(parts.join("\0")).digest("hex").slice(0, 24);

/** ملف عادي داخل المشروع فعلاً: الروابط ما نتبعها، حتى لو المجلد نفسه رابط */
function realFile(root: string, rel: string, max: number): string | null {
  const full = path.join(root, ...rel.split("/"));
  try {
    const st = lstatSync(full);
    if (!st.isFile() || st.size > max) return null;
    const real = realpathSync.native(full);
    const inside = path.relative(root, real);
    return inside && !inside.startsWith("..") && !path.isAbsolute(inside) ? real : null;
  } catch {
    return null;
  }
}

async function text(file: string): Promise<string | null> {
  try {
    const body = await readFile(file);
    // PowerShell القديم يكتب بـ UTF-16، وفيه أصفار مثل الثنائي
    const utf16 = body[0] === 0xff && body[1] === 0xfe;
    return !utf16 && body.subarray(0, 8000).includes(0) ? null : body.toString(utf16 ? "utf16le" : "utf8");
  } catch {
    return null;
  }
}

function hits(line: string, file: string) {
  if (line.length <= PIECE) return secretsInLine(line, file);
  const out: ReturnType<typeof secretsInLine> = [];
  for (let i = 0; i < line.length; i += PIECE - OVERLAP) for (const h of secretsInLine(line.slice(i, i + PIECE), file)) if (!out.some((x) => x.value === h.value)) out.push(h);
  return out;
}

type Secret = ReturnType<typeof secretsInLine>[number];
function secretFinding(salt: string, h: Secret, file: string, at: { line?: number; commit?: string }): SafetySecret {
  // مفتاح في ملف اختبار غالباً وهمي؛ واللي في التاريخ ممكن انلغى
  const level: SafetyLevel = SAMPLE.test(file) || (at.commit && h.kind === "password") ? "medium" : h.kind === "password" || at.commit ? "high" : "critical";
  return {
    id: findingId(salt, "secret", file, h.value), type: "secret", level, kind: h.kind as Exclude<typeof h.kind, "unscanned">, path: file, ...at,
    ...(h.label ? { label: h.label } : {}),
    ...(h.kind === "private-key" ? {} : { hint: `${h.value.slice(0, h.kind === "password" ? 2 : 6)}…` }),
  };
}

/** أسطر مضافة من git log -p أول بأول، مع الـ commit حقها */
export function patchLines(take: (line: string, file: string, commit: string) => void) {
  let [commit, file, rest] = ["", "", ""];
  let [minus, plus] = [0, 0];
  const line = (l: string) => {
    if (minus > 0 && l[0] === "-") minus--;
    else if (plus > 0 && l[0] === "+") {
      plus--;
      take(l.slice(1), file, commit);
    } else if (l[0] === "\0") commit = l.slice(1).trim();
    else if (l.startsWith("+++ ")) file = l.slice(4).replace(/\t$/, "").replace(/^"(.*)"$/, "$1").replace(/^b\//, "");
    else {
      const m = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(l);
      if (m) [minus, plus] = [Number(m[1] ?? 1), Number(m[2] ?? 1)];
    }
  };
  return (chunk: string) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop()!;
    for (const l of lines) line(l);
  };
}

async function scanHistory(root: string, salt: string, known: ReadonlySet<string>): Promise<{ findings: SafetySecret[]; whole: boolean }> {
  const inside = await git(["rev-parse", "-q", "--verify", "HEAD"], { cwd: root, allowFail: true, offline: true, timeoutMs: 10_000 }).catch(() => null);
  // مو مستودع، أو بدون ولا commit: ما فيه تاريخ
  if (!inside || inside.code !== 0) return { findings: [], whole: true };
  const found = new Map<string, SafetySecret>();
  const feed = patchLines((l, file, commit) => {
    if (SAMPLE.test(file) || GENERATED.test(file)) return;
    for (const h of hits(l, file)) if (!known.has(h.value) && !found.has(h.value)) found.set(h.value, secretFinding(salt, h, file, { commit: commit.slice(0, 12) }));
  });
  const decoder = new StringDecoder("utf8");
  let bytes = 0;
  const own = (prefix: string) => [`--exclude=${prefix}seework/*`, `--exclude=${prefix}${LEGACY_NAME}/*`];
  const refs = ["HEAD", ...own(""), "--branches", ...own("*/"), "--remotes", "--tags"];
  try {
    // فروع SeeWork تنفحص عند دمجها. offline: النسخة الجزئية ما تنزّل كائنات
    await git([
      "-c", "core.quotepath=false", "log", "--no-merges", "--no-show-signature", `--max-count=${HISTORY_COMMITS + 1}`, "--format=%x00%H", "-p", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/",
      ...refs,
      "--", ":/", ...["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "*.min.js", "*.map", "*.svg"].map((f) => `:(exclude,top,glob)**/${f}`), ":(exclude,top,glob)**/node_modules/**",
    ], {
      cwd: root, offline: true, timeoutMs: HISTORY_MS,
      onStdout: (chunk) => {
        if ((bytes += chunk.length) > HISTORY_BYTES) throw new Error("history too large");
        feed(decoder.write(chunk));
      },
    });
    feed("\n");
  } catch (err) {
    log.warn("لم يكتمل فحص تاريخ المشروع", { err });
    return { findings: [...found.values()], whole: false };
  }
  const total = await git(["rev-list", "--count", "--no-merges", `--max-count=${HISTORY_COMMITS + 1}`, ...refs], { cwd: root, allowFail: true, offline: true, timeoutMs: 30_000 });
  return { findings: [...found.values()], whole: Number(total.stdout.toString("utf8")) <= HISTORY_COMMITS };
}

const LEVEL: Record<string, SafetyLevel> = { critical: "critical", high: "high", moderate: "medium" };
const ORDER: SafetyLevel[] = ["critical", "high", "medium"];

/** الجزء من المدى اللي فيه النسخة: upper = أول نسخة برّاه. null = النسخة برّا المدى، undefined = صيغة ما نعرفها */
export function rangeOf(version: string, range: string): { upper?: string } | null | undefined {
  let odd = false;
  for (const part of range.split("||")) {
    const tests = part.replace(/([<>=])\s+/g, "$1").split(/[\s,]+/).filter(Boolean);
    let inside = true;
    let upper: string | undefined;
    for (const t of tests) {
      const m = /^(<=|>=|<|>|=)?v?(\d[\w.+-]*)$/.exec(t);
      if (!m) {
        if (t === "*") continue;
        odd = true;
        inside = false;
        break;
      }
      const d = compareVersions(version, m[2]!);
      if (m[1] === "<") upper = m[2]!;
      if (!(m[1] === "<" ? d < 0 : m[1] === "<=" ? d <= 0 : m[1] === ">" ? d > 0 : m[1] === ">=" ? d >= 0 : d === 0)) inside = false;
    }
    if (inside) return upper ? { upper } : {};
  }
  return odd ? undefined : null;
}

/** ثغرات نسخة وحدة من حزمة npm */
function npmFinding(salt: string, p: LockedPackage, file: string, list: readonly NpmAdvisory[]): SafetyPackage | null {
  const bad = list.flatMap((a) => {
    const level = LEVEL[String(a.severity)];
    const range = rangeOf(p.version, String(a.vulnerable_versions ?? "*"));
    return level && range !== null ? [{ a, level, upper: range?.upper }] : [];
  }).sort((x, y) => ORDER.indexOf(x.level) - ORDER.indexOf(y.level));
  const worst = bad[0];
  if (!worst) return null;
  const url = String(worst.a.url ?? "");
  const fixed = bad.every((b) => b.upper) ? bad.map((b) => b.upper!).sort(compareVersions).at(-1) : undefined;
  return {
    id: findingId(salt, "package", "npm", p.name, p.version), type: "package", ecosystem: "npm", name: p.name, version: p.version, path: file, level: worst.level,
    title: String(worst.a.title ?? "").replace(/\s+/g, " ").slice(0, 200), count: bad.length, vulns: bad.map((b) => /GHSA-[\w-]+/.exec(String(b.a.url ?? ""))?.[0] ?? String(b.a.title ?? "")).sort(),
    ...(/^https:\/\/github\.com\/advisories\/GHSA-[\w-]+$/.test(url) ? { url } : {}), ...(fixed ? { fixed } : {}),
  };
}

/** حزم المشروع كلها من ملفات القفل، وثغراتها. files = قائمة ملفات المشروع لو جاهزة */
export async function scanProjectPackages(dir: string, o: { salt: string; osv: boolean; files?: readonly string[] }): Promise<{ findings: SafetyPackage[]; packages: number; gaps: SafetyGap[] }> {
  const root = realpathSync.native(dir);
  const files = o.files ?? (await codeFiles(root, /./, true));
  const locks = files.filter((f) => !GENERATED.test(f) && (isLockFile(f) || PINNED_FILES.test(f)));
  const gaps = new Set<SafetyGap>();
  if (locks.length > MAX_LOCKS) gaps.add("files");
  const npm = new Map<string, { p: LockedPackage; file: string }>();
  const other = new Map<string, { p: PinnedPackage; file: string }>();
  const dirs = new Set<string>([root]);
  const sources: { file: string; text: string }[] = [];
  for (const file of files.filter((f) => SOURCE_FILES.test(f) && !GENERATED.test(f)).slice(0, 200)) {
    const real = realFile(root, file, 256 * 1024);
    const body = real && (await text(real));
    if (body) sources.push({ file, text: body });
  }
  const own = privateEcosystems(sources);
  const env = { ...process.env, GOPRIVATE: [process.env.GOPRIVATE, own.goPrivate].filter(Boolean).join(",") };
  for (const file of locks.slice(0, MAX_LOCKS)) {
    const real = realFile(root, file, MAX_LOCK_BYTES);
    const body = real && (await text(real));
    if (!body) {
      gaps.add("files");
      continue;
    }
    try {
      if (isLockFile(file)) {
        dirs.add(path.dirname(real!));
        for (const p of readLock(file, body)) if (!npm.has(`${p.name}@${p.version}`)) npm.set(`${p.name}@${p.version}`, { p, file });
      } else {
        const got = readPinned(file, body, env);
        if (got.private) gaps.add("private");
        if (got.unpinned) gaps.add("unpinned");
        if (got.packages.some((p) => own.skip.has(p.ecosystem))) gaps.add("private");
        for (const p of got.packages) if (!own.skip.has(p.ecosystem) && !other.has(`${p.ecosystem}:${p.name}@${p.version}`)) other.set(`${p.ecosystem}:${p.name}@${p.version}`, { p, file });
      }
    } catch (err) {
      gaps.add("files");
      log.warn("تعذّرت قراءة ملف حزم، فلم تُفحص حزمه", { err });
    }
  }
  const findings: SafetyPackage[] = [];
  if (npm.size) {
    const got = await npmVulns([...npm.values()].map((x) => x.p), dirs);
    if (got.failed) gaps.add("npm");
    if (got.skipped) gaps.add("private");
    for (const { p, file } of npm.values()) {
      const list = got.advisories.get(p.name);
      const f = list && npmFinding(o.salt, p, file, list);
      if (f) findings.push(f);
    }
  }
  if (other.size && !o.osv) gaps.add("osv-off");
  else if (other.size) {
    try {
      const got = await askOsv([...other.values()].map((x) => x.p));
      if (got.partial) gaps.add("osv");
      for (const v of got.found) {
        const vulns = v.vulns.filter((x) => x.level !== "low").sort((a, b) => ORDER.indexOf(a.level as SafetyLevel) - ORDER.indexOf(b.level as SafetyLevel));
        const worst = vulns[0];
        if (!worst) continue;
        const fixed = fixedVersion({ pkg: v.pkg, vulns });
        findings.push({
          id: findingId(o.salt, "package", v.pkg.ecosystem, v.pkg.name, v.pkg.version), type: "package", ecosystem: v.pkg.ecosystem, name: v.pkg.name, version: v.pkg.version, path: other.get(`${v.pkg.ecosystem}:${v.pkg.name}@${v.pkg.version}`)!.file,
          level: worst.level as SafetyLevel, title: worst.title, url: `https://osv.dev/vulnerability/${worst.id}`, count: vulns.length, vulns: vulns.map((x) => x.id).sort(), ...(fixed ? { fixed } : {}),
        });
      }
    } catch (err) {
      gaps.add("osv");
      log.warn("تعذّر سؤال OSV عن ثغرات الحزم", { err, data: { packages: other.size } });
    }
  }
  return { findings, packages: npm.size + other.size, gaps: [...gaps] };
}

export async function scanProject(dir: string, o: { salt: string; osv: boolean }): Promise<ScanResult> {
  const root = realpathSync.native(dir);
  const files = (await codeFiles(root, /./, true)).filter((f) => !/(?:^|\/)node_modules\//.test(f));
  const all = await everyFile(root, files);
  const tracked = await trackedFiles(root);
  const findings: SafetyFinding[] = [];
  const gaps = new Set<SafetyGap>();
  const values = new Set<string>();
  let read = 0;
  for (const file of all) {
    const real = realFile(root, file, MAX_TEXT_BYTES);
    const body = real && (await text(real));
    const before = findings.length;
    if (body) {
      read++;
      const seen = new Set<string>();
      body.split(/\r?\n/).forEach((l, i) => {
        const secrets = hits(l, file);
        for (const h of secrets) {
          values.add(h.value);
          if (seen.has(h.value)) continue;
          seen.add(h.value);
          findings.push(secretFinding(o.salt, h, file, { line: i + 1 }));
        }
        const kind = GENERATED.test(file) ? null : riskInLine(l, file);
        const code = l.trim();
        if (!kind || seen.has(code)) return;
        seen.add(code);
        findings.push({ id: findingId(o.salt, "code", file, kind, code), type: "code", level: CODE_LEVEL[kind], kind, path: file, line: i + 1, code: redactSecrets(secrets.reduce((c, h) => c.replaceAll(h.value, "***"), code)).slice(0, MAX_CODE_LINE) });
      });
    }
    if (tracked.has(file) && SECRET_FILE.test(file) && !NOT_SECRET_FILE.test(file) && !SAMPLE.test(file) && findings.length === before) findings.push({ id: findingId(o.salt, "file", file), type: "secret", level: "medium", kind: "file", path: file });
  }
  const [history, packages] = await Promise.all([scanHistory(root, o.salt, values), scanProjectPackages(dir, { ...o, files: all })]);
  if (!history.whole) gaps.add("history");
  for (const g of packages.gaps) gaps.add(g);
  findings.push(...history.findings, ...packages.findings);
  return { findings: findings.sort(bySafetyLevel), files: read, packages: packages.packages, gaps: [...gaps] };
}

const listZ = (b: Buffer) => b.toString("utf8").split("\0").filter(Boolean);
async function trackedFiles(root: string): Promise<Set<string>> {
  const r = await git(["ls-files", "-z", "--cached"], { cwd: root, allowFail: true, offline: true, timeoutMs: 30_000 }).catch(() => null);
  return new Set(r?.code === 0 ? listZ(r.stdout) : []);
}
/** codeFiles يتخطى المجلدات اللي تبدأ بنقطة (مثل ‎.github): الأسرار تنكتب فيها. خارج git نكتفي بقائمته */
async function everyFile(root: string, fallback: string[]): Promise<string[]> {
  const r = await git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, allowFail: true, offline: true, timeoutMs: 30_000 }).catch(() => null);
  return r?.code === 0 ? [...new Set(listZ(r.stdout))].filter((f) => !/(?:^|\/)node_modules\//.test(f)) : fallback;
}
