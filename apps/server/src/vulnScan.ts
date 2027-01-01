import { createHash } from "node:crypto";
import { lstatSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PackageFinding } from "@seework/shared";
import { git, splitZ } from "./git.js";
import { scope } from "./log.js";
import { askAdvisories, type Advisory } from "./npmAdvisories.js";
import { excludeSpec } from "./mergeGuard.js";

/**
 * ثغرات معروفة في الحزم اللي أضافتها الجلسة أو غيّرت نسختها: نقارن ملف القفل بأصله، ونسأل سجل npm عن الجديد بس.
 * - يطلع لـ registry.npmjs.org اسم الحزمة ونسختها، نفس اللي يرسله npm install. حزم السجلات الخاصة ما تنرسل أسماءها.
 * - العالية والحرجة بس توقف الدمج، والمستخدم يقرر.
 */
const log = scope("server");
const LOCKS = new Set(["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock"]);
export const isLockFile = (file: string) => LOCKS.has(path.posix.basename(file));
const MAX_LOCK_BYTES = 30 * 1024 * 1024;
const MAX_LOCKS = 20;
const CHUNK = 500;
const NAME = /^(?:@[a-z0-9~][\w.~-]*\/)?[a-z0-9~][\w.~-]*$/i;
const VERSION = /^\d+\.\d+\.\d+[\w.+-]*$/;
const PUBLIC = /^https:\/\/registry\.(?:npmjs\.org|yarnpkg\.com)\//;

/** resolved = رابط التنزيل لو مكتوب في القفل؛ بدونه السجل من .npmrc */
export interface LockedPackage {
  name: string;
  version: string;
  resolved?: string;
}

function fromNpm(text: string): LockedPackage[] {
  const v = JSON.parse(text) as { packages?: Record<string, { name?: string; version?: string; resolved?: string; link?: boolean }>; dependencies?: Record<string, unknown> };
  if (v.packages) {
    return Object.entries(v.packages).flatMap(([key, p]) => {
      const at = key.lastIndexOf("node_modules/");
      if (at < 0 || p.link || !p.version) return [];
      return [{ name: p.name ?? key.slice(at + "node_modules/".length), version: p.version, ...(p.resolved ? { resolved: p.resolved } : {}) }];
    });
  }
  // lockfileVersion 1
  const out: LockedPackage[] = [];
  const walk = (deps: Record<string, unknown> | undefined) => {
    for (const [name, raw] of Object.entries(deps ?? {})) {
      const d = raw as { version?: string; resolved?: string; dependencies?: Record<string, unknown> };
      if (typeof d.version === "string") out.push({ name, version: d.version, ...(d.resolved ? { resolved: d.resolved } : {}) });
      walk(d.dependencies);
    }
  };
  walk(v.dependencies);
  return out;
}

function fromPnpm(text: string): LockedPackage[] {
  const out: LockedPackage[] = [];
  let on = false;
  let cur: LockedPackage | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) on = line.startsWith("packages:");
    if (!on) continue;
    if (/^ {2}\S/.test(line)) cur = null;
    // ‎'@a/b@1.0.0': أو /a@1.0.0(peer@2.0.0): أو /a/1.0.0: (الأقدم)
    const m = /^ {2}['"]?\/?((?:@[^/\s'"]+\/)?[^@/\s'"()]+)[@/](\d[^'"():\s_]*)/.exec(line);
    if (m) out.push((cur = { name: m[1]!, version: m[2]! }));
    const tarball = /^ {4}resolution:.*\btarball: ([^,}\s]+)/.exec(line);
    if (tarball && cur) cur.resolved = tarball[1]!;
  }
  return out;
}

function fromYarn(text: string): LockedPackage[] {
  return text.split(/\r?\n(?=\S)/).flatMap((block) => {
    const version = /^ {2}version:? "?([^"\s]+)"?\s*$/m.exec(block)?.[1];
    if (!version) return [];
    // Berry: resolution: "a@npm:1.0.0"؛ الكلاسيكي: الاسم من رابط التنزيل (يعرف الأسماء البديلة)
    const berry = /^ {2}resolution: "((?:@[^/"]+\/)?[^@"]+)@npm:[^"]*"/m.exec(block);
    if (berry) return [{ name: berry[1]!, version }];
    const resolved = /^ {2}resolved "([^"]+)"/m.exec(block)?.[1];
    const name = resolved && /^https:\/\/[^/]+\/((?:@[^/]+\/)?[^/]+)\/-\//.exec(decodeURIComponent(resolved))?.[1];
    return name ? [{ name, version, resolved: resolved! }] : [];
  });
}

function fromBun(text: string): LockedPackage[] {
  return [...text.matchAll(/^\s+"[^"]+": \["((?:@[^/"]+\/)?[^@"]+)@(\d[^"]*)", "([^"]*)"/gm)].map((m) => ({ name: m[1]!, version: m[2]!, ...(m[3] ? { resolved: m[3] } : {}) }));
}

export function readLock(file: string, text: string): LockedPackage[] {
  const name = path.posix.basename(file);
  if (name === "pnpm-lock.yaml") return fromPnpm(text);
  if (name === "yarn.lock") return fromYarn(text);
  if (name === "bun.lock") return fromBun(text);
  return fromNpm(text);
}

/**
 * السجلات الخاصة من إعدادات مدير الحزم؛ نقرا سطور registry بس (الملف ممكن فيه رموز دخول).
 * ‎.npmrc يحدد السجل لكل نطاق؛ في الباقي أي سجل غير العام يكفي عشان ما نرسل ولا اسم.
 */
export function privateScopes(texts: readonly string[], others: readonly string[] = []): { all: boolean; scopes: Set<string> } {
  const scopes = new Set<string>();
  let all = false;
  for (const text of texts) {
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*(?:(@[^:\s]+):)?registry\s*=\s*["']?([^"'\s]+)/.exec(line);
      if (!m || PUBLIC.test(`${m[2]!.replace(/\/$/, "")}/`)) continue;
      if (m[1]) scopes.add(m[1].toLowerCase());
      else all = true;
    }
  }
  for (const line of others.join("\n").split(/\r?\n/)) {
    for (const [url] of line.matchAll(/https?:\/\/[^\s"',}]+/g)) if (!PUBLIC.test(`${url.replace(/\/$/, "")}/`)) all = true;
  }
  return { all, scopes };
}

function readSmall(file: string, max: number): string | null {
  try {
    const st = lstatSync(file);
    return st.isFile() && st.size <= max ? readFileSync(file, "utf8") : null;
  } catch {
    return null;
  }
}

/** ملف إعداد؛ ممكن يكون رابطاً رمزياً (dotfiles) */
function readConfig(file: string): string {
  try {
    const st = statSync(file);
    return st.isFile() && st.size <= 256 * 1024 ? readFileSync(file, "utf8") : "";
  } catch {
    return "";
  }
}

const RANK: Record<string, number> = { critical: 2, high: 1 };

export interface PackageScan {
  findings: PackageFinding[];
  /** فيه حزم جديدة وما قدرنا نفحصها كلها */
  failed: boolean;
  /** بصمة اللي لقيناه، فاضية لو ما فيه شي */
  digest: string;
}

/**
 * bases = أصول المقارنة: الحزمة جديدة لو ما كانت في ولا واحد منها
 * (فرع الجلسة المرفوع أصل ثاني: اللي انرفع قبل راجعه المستخدم).
 * ما يرمي: تعذّر الفحص (بدون نت مثلاً) ما يوقف الدمج، بس ينذكر للمستخدم
 */
export async function scanPackages(worktree: string, bases: string | readonly string[], excludes: readonly string[] = []): Promise<PackageScan> {
  try {
    const { findings, failed } = await scan(worktree, typeof bases === "string" ? [bases] : bases, excludes);
    const digest = findings.length ? createHash("sha256").update(JSON.stringify(findings)).digest("hex").slice(0, 32) : "";
    return { findings, failed, digest };
  } catch (err) {
    log.warn("تعذّر فحص ثغرات الحزم", { err });
    return { findings: [], failed: true, digest: "" };
  }
}

async function scan(worktree: string, given: readonly string[], excludes: readonly string[]): Promise<{ findings: PackageFinding[]; failed: boolean }> {
  const added = new Map<string, LockedPackage>();
  let failed = false;
  const specs = [":/", ...excludes.map(excludeSpec)];
  const opts = { cwd: worktree, timeoutMs: 60_000 };
  // دمج معلّق من الفرع الأصلي: حزمه مو من شغل الجلسة
  const merging = await git(["rev-parse", "-q", "--verify", "MERGE_HEAD"], { ...opts, allowFail: true });
  const bases = merging.code === 0 ? [...given, merging.stdout.toString("utf8").trim()] : given;
  const changed = splitZ((await git(["diff", "--name-only", "-z", "--no-renames", "--diff-filter=d", bases[0]!, "--", ...specs], opts)).stdout);
  const fresh = splitZ((await git(["ls-files", "-z", "--others", "--exclude-standard", "--full-name", "--", ...specs], opts)).stdout);
  const locks = [...new Set([...changed, ...fresh])].filter((f) => LOCKS.has(path.posix.basename(f)));
  if (locks.length > MAX_LOCKS) failed = true;
  const dirs = new Set([worktree]);
  for (const file of locks.slice(0, MAX_LOCKS)) {
    const abs = path.join(worktree, ...file.split("/"));
    const now = readSmall(abs, MAX_LOCK_BYTES);
    if (now === null) {
      failed = true;
      continue;
    }
    try {
      const old = new Set<string>();
      for (const base of bases) {
        const before = await git(["show", `${base}:${file}`], { ...opts, allowFail: true });
        if (before.code === 0) for (const p of readLock(file, before.stdout.toString("utf8"))) old.add(`${p.name}@${p.version}`);
      }
      for (const p of readLock(file, now)) if (!old.has(`${p.name}@${p.version}`)) added.set(`${p.name}@${p.version}`, p);
    } catch (err) {
      failed = true;
      log.warn("تعذّرت قراءة ملف القفل، فلم تُفحص حزمه", { err });
    }
    dirs.add(path.dirname(abs));
  }
  if (!added.size) return { findings: [], failed };

  const got = await npmVulns([...added.values()], dirs);
  const findings: PackageFinding[] = [];
  for (const [name, list] of got.advisories) {
    const bad = list.filter((a) => typeof a.severity === "string" && RANK[a.severity]).sort((a, b) => RANK[b.severity as string]! - RANK[a.severity as string]!);
    const worst = bad[0];
    if (!worst) continue;
    findings.push({
      name, versions: got.asked.get(name) ?? [], severity: worst.severity as "high" | "critical", title: String(worst.title ?? "").slice(0, 200), count: bad.length,
      ...(typeof worst.url === "string" && /^https:\/\/github\.com\/advisories\/GHSA-[\w-]+$/.test(worst.url) ? { url: worst.url } : {}),
    });
  }
  findings.sort((a, b) => RANK[b.severity]! - RANK[a.severity]! || a.name.localeCompare(b.name));
  return { findings, failed: failed || got.failed || got.skipped };
}

export type NpmAdvisory = Advisory;

/**
 * ثغرات حزم npm من سجلها. dirs = مجلدات ملفات القفل، لإعدادات السجل فيها.
 * asked = النسخ اللي سألنا عنها، وanswered = أسماء وصل ردها. skipped = حزم من سجل خاص ما انرسلت أسماؤها، failed = السجل ما رد
 */
export async function npmVulns(packages: readonly LockedPackage[], folders: Iterable<string>): Promise<{ advisories: Map<string, Advisory[]>; asked: Map<string, string[]>; answered: Set<string>; failed: boolean; skipped: boolean }> {
  const dirs = new Set([...folders, os.homedir()]);
  let [failed, skipped] = [false, false];
  const config = (names: string[]) => [...dirs].flatMap((d) => names.map((n) => readConfig(path.join(d, n))));
  const registryLines = config([".yarnrc", ".yarnrc.yml", "bunfig.toml", ".bunfig.toml", "pnpm-workspace.yaml"]).flatMap((t) => (/regist/i.test(t) ? [t] : []));
  const env = process.env.npm_config_registry ?? process.env.NPM_CONFIG_REGISTRY;
  const own = privateScopes([...config([".npmrc"]), env ? `registry=${env}` : ""], registryLines);
  const body = new Map<string, string[]>();
  for (const p of packages) {
    if (!NAME.test(p.name) || !VERSION.test(p.version)) continue;
    const scopeName = p.name.startsWith("@") ? p.name.split("/")[0]!.toLowerCase() : "";
    // رابط عام مكتوب في القفل يكفي، وإلا لازم ما يكون للحزمة سجل خاص
    if (p.resolved ? !PUBLIC.test(p.resolved) : own.all || own.scopes.has(scopeName)) {
      skipped = true;
      continue;
    }
    body.set(p.name, [...(body.get(p.name) ?? []), p.version]);
  }

  const names = [...body.keys()];
  const advisories = new Map<string, Advisory[]>();
  const answered = new Set<string>();
  for (let i = 0; i < names.length; i += CHUNK) {
    const part = Object.fromEntries(names.slice(i, i + CHUNK).map((n) => [n, body.get(n)!]));
    try {
      const got = await askAdvisories(part);
      if (!got || typeof got !== "object" || Array.isArray(got) || Object.values(got).some((l) => !Array.isArray(l))) throw new Error("unexpected npm reply");
      for (const [name, list] of Object.entries(got)) {
        if (body.has(name) && Array.isArray(list)) advisories.set(name, list);
      }
      for (const n of Object.keys(part)) answered.add(n);
    } catch (err) {
      failed = true;
      log.warn("تعذّر سؤال سجل npm عن ثغرات الحزم", { err, data: { packages: names.length } });
      break;
    }
  }
  return { advisories, asked: body, answered, failed, skipped };
}
