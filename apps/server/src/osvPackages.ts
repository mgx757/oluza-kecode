import { readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SafetyLevel } from "@seework/shared";

/**
 * حزم غير npm من ملفات القفل، وثغراتها من OSV (api.osv.dev). ما نقرأ إلا اللي إصداره مثبّت، وما نرسل إلا اسم الحزمة وإصدارها،
 * وبس اللي مصدرها السجل العام: حزمة من سجل خاص أو من git ما يطلع اسمها.
 */

export interface PinnedPackage {
  ecosystem: "PyPI" | "Go" | "crates.io" | "Packagist" | "RubyGems" | "Maven" | "NuGet";
  name: string;
  version: string;
}
export interface PinnedList {
  packages: PinnedPackage[];
  /** حزم من مصدر خاص ما انرسلت */
  private: boolean;
  /** حزم بدون إصدار محدد، فما نعرف هل هي مصابة */
  unpinned: boolean;
}

/** ملفات ننظر فيها */
export const PINNED_FILES = /(?:^|\/)(?:requirements[\w.-]*\.txt|poetry\.lock|uv\.lock|pdm\.lock|Pipfile\.lock|go\.mod|Cargo\.lock|composer\.lock|Gemfile\.lock|pom\.xml|gradle\.lockfile|packages\.lock\.json)$/i;

const VERSION = /^v?\d[\w.+!-]{0,60}$/;
const NAME = /^[\w@][\w.\-/:]{0,200}$/;

const empty = (): PinnedList => ({ packages: [], private: false, unpinned: false });

/** ملفات في المشروع تذكر من وين تنزل الحزم */
export const SOURCE_FILES = /(?:^|\/)(?:(?:build|settings)\.gradle(?:\.kts)?|nuget\.config|pip\.(?:conf|ini)|settings\.xml)$/i;

const PUBLIC_SOURCE = /^https:\/\/(?:repo1?\.maven(?:\.apache)?\.org|repo\.maven\.apache\.org|maven\.google\.com|dl\.google\.com|plugins\.gradle\.org|api\.nuget\.org|www\.nuget\.org|pypi\.org|files\.pythonhosted\.org)(?:\/|$)/i;
const urls = (text: string) => [...text.matchAll(/https?:\/\/[^\s"'<>)]+/g)].map((m) => m[0]);

/**
 * أنظمة حزمها ممكن تكون من مصدر خاص، حسب إعدادات أدواتها على الجهاز وفي المشروع: ملفات القفل حقتها ما تذكر المصدر،
 * فما نرسل ولا اسم منها. نقرأ الروابط وأسماء المتغيرات بس (الملفات ممكن فيها رموز دخول)
 */
export function privateEcosystems(projectFiles: readonly { file: string; text: string }[], env: NodeJS.ProcessEnv = process.env, home = os.homedir()): { skip: Set<PinnedPackage["ecosystem"]>; goPrivate: string } {
  const read = (...parts: (string | undefined)[]) => {
    if (parts.some((p) => !p)) return "";
    const file = path.join(...(parts as string[]));
    try {
      return statSync(file).size <= 256 * 1024 ? readFileSync(file, "utf8") : "";
    } catch {
      return "";
    }
  };
  const inProject = (re: RegExp) => projectFiles.filter((f) => re.test(f.file)).map((f) => f.text);
  const own = (texts: readonly string[]) => texts.some((t) => urls(t).some((u) => !PUBLIC_SOURCE.test(u)));
  const skip = new Set<PinnedPackage["ecosystem"]>();
  const pip = [...inProject(/pip\.(?:conf|ini)$/i), read(env.APPDATA, "pip", "pip.ini"), read(home, "pip", "pip.ini"), read(home, ".pip", "pip.conf"), read(home, ".config", "pip", "pip.conf"), read(env.PIP_CONFIG_FILE)]
    .map((t) => t.split(/\r?\n/).filter((l) => !/^\s*(?:[#;]|proxy|trusted-host)/i.test(l)).join("\n"));
  if (own([...pip, env.PIP_INDEX_URL ?? "", env.PIP_EXTRA_INDEX_URL ?? "", env.UV_INDEX_URL ?? "", env.UV_DEFAULT_INDEX ?? "", env.UV_INDEX ?? ""])) skip.add("PyPI");
  // مصادر packageSources بس؛ مساحة أسماء XML مو مصدر. المصدر ممكن يكون مجلداً أو ‎\\\\server\\share
  const feeds = [...inProject(/nuget\.config$/i), read(env.APPDATA, "NuGet", "NuGet.Config"), read(home, ".nuget", "NuGet", "NuGet.Config")].map((t) => /<packageSources>([\s\S]*?)<\/packageSources>/i.exec(t)?.[1] ?? "");
  if (feeds.some((t) => [...t.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<add\b[^>]*?\bvalue\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].some((m) => !PUBLIC_SOURCE.test((m[1] ?? m[2])!.trim())))) skip.add("NuGet");
  const maven = [...inProject(/settings\.xml$/i), read(home, ".m2", "settings.xml")].flatMap((t) => [...t.matchAll(/<url>\s*([^<\s]+)/gi)].map((m) => m[1]!));
  // في Gradle ننظر في كتل المستودعات: ‎maven { url … }‎ أو maven("…")
  const gradle = inProject(/\.gradle(?:\.kts)?$/i).flatMap((t) => [...t.matchAll(/\b(?:maven|ivy)\s*(?:\{[^}]*\}|\([^)]*\))/g)].map((m) => m[0]));
  if (own([...maven, ...gradle]) || gradle.some((g) => !urls(g).length)) skip.add("Maven");
  const goEnv = [read(env.APPDATA, "go", "env"), read(home, ".config", "go", "env"), read(env.GOENV)].join("\n");
  return { skip, goPrivate: [...goEnv.matchAll(/^(?:GOPRIVATE|GONOPROXY|GONOSUMDB)=(.+)$/gm)].map((m) => m[1]!.trim()).join(",") };
}

/** جداول TOML من نوع [[package]] */
function tomlPackages(text: string): string[] {
  return text.split(/^\[\[package\]\]\s*$/m).slice(1);
}
const field = (block: string, key: string) => new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, "m").exec(block)?.[1];

function requirements(text: string): PinnedList {
  const out = empty();
  // فهرس خاص في الملف: ما نعرف أي حزمة منه، فما نرسل شي
  if (/^\s*(?:-i|--index-url|--extra-index-url|--find-links|-f)(?![\s=]*https:\/\/pypi\.org\/simple)/m.test(text)) return { ...out, private: true };
  for (const raw of text.replace(/\\\r?\n/g, " ").split(/\r?\n/)) {
    const line = raw.replace(/(?:^|\s)#.*$/, "").trim();
    if (!line || line.startsWith("-")) continue;
    const m = /^([A-Za-z0-9][\w.-]*)\s*(?:\[[^\]]*\])?\s*(?:===?\s*([^\s;,]+)(?!\s*,))?/.exec(line);
    if (!m || /@\s*(?:git\+|https?:|file:)/.test(line)) out.private = true;
    else if (m[2] && !m[2].includes("*")) out.packages.push({ ecosystem: "PyPI", name: m[1]!, version: m[2] });
    else out.unpinned = true;
  }
  return out;
}

function pythonLock(file: string, text: string): PinnedList {
  const out = empty();
  if (/Pipfile\.lock$/i.test(file)) {
    const json = JSON.parse(text) as { _meta?: { sources?: { url?: string }[] } } & Record<string, unknown>;
    if (json._meta?.sources?.some((s) => !/^https:\/\/pypi\.org\/simple/.test(s.url ?? ""))) return { ...out, private: true };
    for (const part of ["default", "develop"]) for (const [name, v] of Object.entries((json[part] ?? {}) as Record<string, { version?: string }>)) {
      if (v?.version?.startsWith("==")) out.packages.push({ ecosystem: "PyPI", name, version: v.version.slice(2) });
      else out.private = true;
    }
    return out;
  }
  for (const b of tomlPackages(text)) {
    const [name, version] = [field(b, "name"), field(b, "version")];
    if (!name || !version) continue;
    // uv: source = { registry = … }‎؛ poetry: ‎[package.source] لغير PyPI بس
    const uv = /^source\s*=\s*\{([^}]*)\}/m.exec(b)?.[1];
    const own = uv !== undefined ? !/registry\s*=\s*"https:\/\/pypi\.org\/simple/.test(uv) : /^\[package\.source\]/m.test(b);
    if (!own) out.packages.push({ ecosystem: "PyPI", name, version });
    // المشروع نفسه في uv.lock (virtual وeditable) مو حزمة خاصة
    else if (!uv || !/(?:virtual|editable|directory)\s*=/.test(uv)) out.private = true;
  }
  return out;
}

const globs = (list: string | undefined) => (list ?? "").split(",").map((g) => g.trim()).filter(Boolean);
/** قاعدة GOPRIVATE: نمط يطابق بداية المسار */
const goPrivate = (name: string, patterns: readonly string[]) => patterns.some((p) => {
  const [n, want] = [name.split("/"), p.split("/")];
  return n.length >= want.length && want.every((w, i) => new RegExp(`^${w.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`).test(n[i]!));
});

function goMod(text: string, env: NodeJS.ProcessEnv): PinnedList {
  const out = empty();
  const own = [...globs(env.GOPRIVATE), ...globs(env.GONOPROXY), ...globs(env.GONOSUMDB)];
  const replaced = new Set([...text.matchAll(/^\s*(?:replace\s+)?(\S+)(?:\s+v\S+)?\s+=>/gm)].map((m) => m[1]!));
  for (const m of text.matchAll(/^\s*(?:require\s+)?([\w.-]+\.[\w.-]+\/\S+)\s+(v\d\S*)/gm)) {
    if (replaced.has(m[1]!) || goPrivate(m[1]!, own)) out.private = true;
    else out.packages.push({ ecosystem: "Go", name: m[1]!, version: m[2]!.replace(/^v/, "").replace(/\+incompatible$/, "") });
  }
  return out;
}

function cargo(text: string): PinnedList {
  const out = empty();
  for (const b of tomlPackages(text)) {
    const [name, version, source] = [field(b, "name"), field(b, "version"), field(b, "source")];
    // بدون source: حزمة في المشروع نفسه
    if (!name || !version || !source) continue;
    if (/^(?:registry\+https:\/\/github\.com\/rust-lang\/crates\.io-index|sparse\+https:\/\/index\.crates\.io\/)$/.test(source)) out.packages.push({ ecosystem: "crates.io", name, version });
    else out.private = true;
  }
  return out;
}

function composer(text: string): PinnedList {
  const out = empty();
  const json = JSON.parse(text) as Record<string, { name?: string; version?: string; "notification-url"?: string }[] | undefined>;
  for (const p of [...(json.packages ?? []), ...(json["packages-dev"] ?? [])]) {
    if (!p.name || !p.version) continue;
    if (/^https:\/\/packagist\.org\//.test(p["notification-url"] ?? "")) out.packages.push({ ecosystem: "Packagist", name: p.name, version: p.version });
    else out.private = true;
  }
  return out;
}

function gems(text: string): PinnedList {
  const out = empty();
  for (const part of text.split(/^(?=[A-Z][A-Z ]+$)/m)) {
    if (/^GEM\s/.test(part)) {
      const remotes = [...part.matchAll(/^ {2}remote: (\S+)/gm)].map((m) => m[1]!);
      if (remotes.some((r) => !/^https:\/\/rubygems\.org\/?$/.test(r))) out.private = true;
      else for (const m of part.matchAll(/^ {4}([\w.-]+) \((\d[\w.]*)(?:-[\w-]+)?\)$/gm)) out.packages.push({ ecosystem: "RubyGems", name: m[1]!, version: m[2]! });
    } else if (/^GIT\s/.test(part)) out.private = true;
  }
  return out;
}

function maven(file: string, text: string): PinnedList {
  const out = empty();
  if (/gradle\.lockfile$/i.test(file)) {
    for (const m of text.matchAll(/^([\w.-]+):([\w.-]+):([^=\s]+)=/gm)) out.packages.push({ ecosystem: "Maven", name: `${m[1]}:${m[2]}`, version: m[3]! });
    return out;
  }
  // مستودع ثاني في pom: ما نعرف أي حزمة منه
  if (/<repository>/.test(text.replace(/<distributionManagement>[\s\S]*?<\/distributionManagement>/g, ""))) return { ...out, private: true };
  const own = /<groupId>([^<]+)<\/groupId>/.exec(text.replace(/<(?:parent|dependencies|dependencyManagement|build)>[\s\S]*?<\/(?:parent|dependencies|dependencyManagement|build)>/g, ""))?.[1]?.trim();
  const props = new Map([...(/<properties>([\s\S]*?)<\/properties>/.exec(text)?.[1] ?? "").matchAll(/<([\w.-]+)>([^<]*)<\/\1>/g)].map((m) => [m[1]!, m[2]!.trim()]));
  for (const m of text.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
    const get = (k: string) => new RegExp(`<${k}>\\s*([^<\\s]+)\\s*</${k}>`).exec(m[1]!)?.[1];
    const [group, artifact] = [get("groupId"), get("artifactId")];
    const version = get("version")?.replace(/^\$\{([^}]+)\}$/, (_, k: string) => props.get(k) ?? "");
    if (!group || !artifact || group === own || group.includes("${")) continue;
    if (version && VERSION.test(version)) out.packages.push({ ecosystem: "Maven", name: `${group}:${artifact}`, version });
    else out.unpinned = true;
  }
  return out;
}

function nuget(text: string): PinnedList {
  const out = empty();
  const json = JSON.parse(text) as { dependencies?: Record<string, Record<string, { type?: string; resolved?: string }>> };
  for (const target of Object.values(json.dependencies ?? {})) for (const [name, d] of Object.entries(target)) if (d.type !== "Project" && d.resolved) out.packages.push({ ecosystem: "NuGet", name, version: d.resolved });
  return out;
}

/** يرمي لو الملف مو بصيغته */
export function readPinned(file: string, text: string, env: NodeJS.ProcessEnv = process.env): PinnedList {
  const name = path.posix.basename(file).toLowerCase();
  const got = name.endsWith(".txt") ? requirements(text)
    : /^(?:poetry|uv|pdm|pipfile)\.lock$/.test(name) ? pythonLock(file, text)
    : name === "go.mod" ? goMod(text, env)
    : name === "cargo.lock" ? cargo(text)
    : name === "composer.lock" ? composer(text)
    : name === "gemfile.lock" ? gems(text)
    : name === "packages.lock.json" ? nuget(text)
    : maven(file, text);
  return { ...got, packages: got.packages.filter((p) => NAME.test(p.name) && VERSION.test(p.version)) };
}

// ------------------------------------------------------------------ OSV

const API = "https://api.osv.dev/v1";
const TIMEOUT_MS = 20_000;
const BATCH = 1000;
/** سجلات الثغرات اللي نجيب تفاصيلها في الفحص الواحد */
const MAX_DETAILS = 600;
const PARALLEL = 10;

let doFetch: typeof fetch = (...a) => fetch(...a);
/** للاختبارات: ما تطلع للشبكة */
export function setOsvFetch(fn: typeof fetch) {
  doFetch = fn;
  cache.clear();
}

async function call(url: string, body?: object): Promise<any> {
  const res = await doFetch(url, { ...(body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}), redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export interface Vulnerability {
  id: string;
  aliases: string[];
  title: string;
  level: SafetyLevel | "low";
  /** إصدارات الإصلاح لكل حزمة: «النظام:الاسم» */
  fixed: Map<string, string[]>;
  /** الإصدارات المصابة لكل حزمة: مدى (to = أول سليم، last = آخر مصاب) أو قائمة صريحة */
  affected: Map<string, { ranges: { from: string; to?: string; last?: string }[]; versions: string[] }>;
}

/** درجة CVSS 3 الأساسية من نصها؛ null = صيغة ثانية */
export function cvss3(vector: string): number | null {
  const m = new Map(vector.split("/").map((p) => p.split(":") as [string, string]));
  if (!/^CVSS:3/.test(vector)) return null;
  const pick = (k: string, table: Record<string, number>) => table[m.get(k) ?? ""];
  const changed = m.get("S") === "C";
  const [av, ac, ui] = [pick("AV", { N: 0.85, A: 0.62, L: 0.55, P: 0.2 }), pick("AC", { L: 0.77, H: 0.44 }), pick("UI", { N: 0.85, R: 0.62 })];
  const pr = pick("PR", changed ? { N: 0.85, L: 0.68, H: 0.5 } : { N: 0.85, L: 0.62, H: 0.27 });
  const cia = ["C", "I", "A"].map((k) => pick(k, { H: 0.56, L: 0.22, N: 0 }));
  if ([av, ac, ui, pr, ...cia].some((x) => x === undefined)) return null;
  const iss = 1 - (1 - cia[0]!) * (1 - cia[1]!) * (1 - cia[2]!);
  const impact = changed ? 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15 : 6.42 * iss;
  if (impact <= 0) return 0;
  const raw = (impact + 8.22 * av! * ac! * pr! * ui!) * (changed ? 1.08 : 1);
  // تقريب المواصفة: لأعلى لخانة وحدة، بدون خطأ الكسور
  return Math.ceil(Math.round(Math.min(raw, 10) * 100_000) / 10_000) / 10;
}

const LEVELS: Record<string, Vulnerability["level"]> = { CRITICAL: "critical", HIGH: "high", MODERATE: "medium", MEDIUM: "medium", LOW: "low" };

function parse(raw: any): Vulnerability | null {
  if (typeof raw?.id !== "string" || raw.withdrawn) return null;
  const scores = (Array.isArray(raw.severity) ? raw.severity : []).map((s: { score?: unknown }) => cvss3(String(s?.score ?? ""))).filter((n: number | null): n is number => n !== null);
  const score = scores.length ? Math.max(...scores) : null;
  const fixed = new Map<string, string[]>();
  const affected: Vulnerability["affected"] = new Map();
  for (const a of Array.isArray(raw.affected) ? raw.affected : []) {
    const key = `${a?.package?.ecosystem}:${String(a?.package?.name).toLowerCase()}`;
    for (const r of Array.isArray(a?.ranges) ? a.ranges : []) if (r?.type !== "GIT") for (const e of r.events ?? []) if (typeof e?.fixed === "string" && VERSION.test(e.fixed)) fixed.set(key, [...(fixed.get(key) ?? []), e.fixed]);
    const was = affected.get(key) ?? { ranges: [], versions: [] };
    affected.set(key, was);
    if (Array.isArray(a?.versions)) was.versions.push(...a.versions.filter((v: unknown): v is string => typeof v === "string"));
    for (const r of Array.isArray(a?.ranges) ? a.ranges : []) if (r?.type !== "GIT") {
      let from: string | undefined;
      for (const e of r.events ?? []) {
        if (typeof e?.introduced === "string") from = e.introduced;
        else if (from !== undefined && typeof e?.fixed === "string") was.ranges.push({ from, to: e.fixed }), (from = undefined);
        else if (from !== undefined && typeof e?.last_affected === "string") was.ranges.push({ from, last: e.last_affected }), (from = undefined);
      }
      if (from !== undefined) was.ranges.push({ from });
    }
  }
  return {
    id: raw.id,
    aliases: Array.isArray(raw.aliases) ? raw.aliases.filter((x: unknown): x is string => typeof x === "string") : [],
    title: String(raw.summary || raw.details || raw.id).replace(/\s+/g, " ").trim().slice(0, 200),
    // بدون درجة معروفة: متوسطة، فتبان بدون ما تصير إنذاراً
    level: LEVELS[String(raw.database_specific?.severity).toUpperCase()] ?? (score === null ? "medium" : score >= 9 ? "critical" : score >= 7 ? "high" : score >= 4 ? "medium" : "low"),
    fixed,
    affected,
  };
}

/** السجل ما يتغيّر غالباً، وفحص مشروع ثاني يحتاج نفس الثغرات */
const cache = new Map<string, Vulnerability | null>();

export interface PackageVulns {
  pkg: PinnedPackage;
  vulns: Vulnerability[];
}

/** ثغرات كل حزمة. partial = ما وصلت كل التفاصيل */
export async function askOsv(packages: readonly PinnedPackage[]): Promise<{ found: PackageVulns[]; partial: boolean }> {
  const ids = packages.map(() => [] as string[]);
  let partial = false;
  for (let i = 0; i < packages.length; i += BATCH) {
    let todo = packages.slice(i, i + BATCH).map((p, k) => ({ at: i + k, query: { package: { ecosystem: p.ecosystem, name: p.name }, version: p.version }, token: undefined as string | undefined }));
    // حزمة ثغراتها أكثر من صفحة: نكمل لها بس
    for (let page = 0; todo.length && page < 5; page++) {
      const res = await call(`${API}/querybatch`, { queries: todo.map((t) => ({ ...t.query, ...(t.token ? { page_token: t.token } : {}) })) });
      if (!Array.isArray(res?.results) || res.results.length !== todo.length || res.results.some((r: any) => !r || typeof r !== "object" || (r.vulns !== undefined && !Array.isArray(r.vulns)))) throw new Error("unexpected OSV reply");
      const next: typeof todo = [];
      todo.forEach((t, k) => {
        const r = res.results[k];
        for (const v of Array.isArray(r?.vulns) ? r.vulns : []) if (typeof v?.id === "string" && /^[\w-]{3,60}$/.test(v.id)) ids[t.at]!.push(v.id);
        if (typeof r?.next_page_token === "string" && r.next_page_token) next.push({ ...t, token: r.next_page_token });
      });
      todo = next;
    }
    if (todo.length) partial = true;
  }
  // سجل GitHub فيه الخطورة، وغيره غالباً نفس الثغرة باسم ثاني
  const wanted = [...new Set(ids.flat())].filter((id) => !cache.has(id)).sort((a, b) => Number(!a.startsWith("GHSA-")) - Number(!b.startsWith("GHSA-")));
  if (wanted.length > MAX_DETAILS) partial = true;
  const queue = wanted.slice(0, MAX_DETAILS);
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      try {
        cache.set(id, parse(await call(`${API}/vulns/${id}`)));
      } catch {
        partial = true;
      }
    }
  }));
  const found = packages.flatMap((pkg, i) => {
    const seen = new Set<string>();
    const vulns = ids[i]!.map((id) => cache.get(id)).filter((v): v is Vulnerability => !!v).sort((a, b) => Number(!a.id.startsWith("GHSA-")) - Number(!b.id.startsWith("GHSA-"))).filter((v) => {
      if ([v.id, ...v.aliases].some((x) => seen.has(x))) return false;
      for (const x of [v.id, ...v.aliases]) seen.add(x);
      return true;
    });
    return vulns.length ? [{ pkg, vulns }] : [];
  });
  return { found, partial };
}

/** [الأرقام، لاحقة ما قبل الإصدار]. اللي بعد ‎+‎ معلومات بناء ما تدخل في المقارنة */
function parts(v: string): [number[], string[]] {
  const [main, ...pre] = v.replace(/^v/, "").replace(/\+.*$/, "").split("-");
  return [main!.split(".").map((x) => (/^\d+$/.test(x) ? Number(x) : -1)), pre.length ? pre.join(".").split(".") : []];
}
export function compareVersions(a: string, b: string): number {
  const [[x, p], [y, q]] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d;
  }
  // ‎1.0.0-1 وكل ما فيه لاحقة قبل 1.0.0 نفسه
  if (!p.length || !q.length) return q.length - p.length;
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    const [m, n] = [p[i], q[i]];
    if (m === undefined || n === undefined) return m === undefined ? -1 : 1;
    if (m === n) continue;
    const [j, k] = [/^\d+$/.test(m), /^\d+$/.test(n)];
    return j && k ? Number(m) - Number(n) : j !== k ? (j ? -1 : 1) : m < n ? -1 : 1;
  }
  return 0;
}

const affects = (v: Vulnerability, key: string, version: string) => {
  const a = v.affected.get(key);
  return !!a && (a.versions.includes(version) || a.ranges.some((r) => compareVersions(version, r.from) >= 0 && (r.to !== undefined ? compareVersions(version, r.to) < 0 : r.last === undefined || compareVersions(version, r.last) <= 0)));
};

/** أقرب إصدار يصلح كل الثغرات: لكل ثغرة أقل إصلاح فوق النسخة الحالية، ثم أعلاها، ونعيد لو وقع في مدى مصاب ثاني. واحدة بدون إصلاح = undefined */
export function fixedVersion({ pkg, vulns }: PackageVulns): string | undefined {
  const key = `${pkg.ecosystem}:${pkg.name.toLowerCase()}`;
  let at = pkg.version;
  let open = [...vulns];
  // كل جولة ترفع الإصدار، فالعدد محدود بعدد الإصلاحات
  while (open.length) {
    const from = at;
    for (const v of open) {
      const next = (v.fixed.get(key) ?? []).filter((f) => compareVersions(f, from) > 0).sort(compareVersions)[0];
      if (!next) return undefined;
      if (compareVersions(next, at) > 0) at = next;
    }
    open = vulns.filter((v) => affects(v, key, at));
  }
  return vulns.length ? at : undefined;
}
