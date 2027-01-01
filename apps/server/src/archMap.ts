import path from "node:path";
import type { ArchFile, ArchMap, ArchRoute, ArchSymbol } from "@seework/shared";
import { codeFiles, readInside } from "./browserSource.js";
import { redactSecrets } from "./log.js";

/**
 * الخريطة المعمارية: نقرأ ملفات الكود ونطلّع منها اللي مكتوب فيها صراحة: وش تستورد، ووش تصدّر، ومسارات API وجداول البيانات.
 * أنماط نصية مو محلل لغة: تكفي للرسم، وتفوّت الاستيراد اللي ينبني وقت التشغيل. JavaScript وTypeScript وVue وSvelte وPython
 * وGo وJava وKotlin وRust وPHP وRuby، وCSS وSQL وPrisma. قراءة بس، وما ينشغّل شي من المشروع.
 */

const KINDS = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|go|java|kt|rs|php|rb|css|scss|less|sql|prisma)$/i;
const JS = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i;
const STYLE = /\.(?:css|scss|less)$/i;
export const MAX_ARCH_FILES = 3000;
const MAX_SYMBOLS = 60;
const MAX_EACH = 80;

/** يبدّل التعليقات بمسافات ويبقي النصوص والأسطر: مثال في تعليق مو استيراد */
export function blankComments(src: string, hash = false): string {
  let out = "";
  for (let i = 0; i < src.length;) {
    const ch = src[i]!;
    const two = src.slice(i, i + 2);
    let end = i;
    if (hash ? ch === "#" : two === "//" && src[i - 1] !== ":") {
      end = src.indexOf("\n", i);
      if (end < 0) end = src.length;
    } else if (!hash && two === "/*") {
      end = src.indexOf("*/", i + 2);
      end = end < 0 ? src.length : end + 2;
    }
    if (end > i) {
      out += src.slice(i, end).replace(/[^\n]/g, " ");
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      let j = i + 1;
      // نص عادي ما يعدّي السطر: علامة لحالها (don't في JSX) ما تبلع الباقي
      while (j < src.length && src[j] !== ch && (ch === "`" || src[j] !== "\n")) j += src[j] === "\\" ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** رقم السطر لكل موقع، بدون عد من البداية كل مرة */
function liner(text: string) {
  const starts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return (at: number) => {
    let [lo, hi] = [0, starts.length - 1];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= at) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

// ------------------------------------------------------------------ الاستيراد

const JS_EXT = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".vue", ".svelte", ".astro", ".css", ".scss", ".less", "/index.ts", "/index.tsx", "/index.js", "/index.jsx", "/index.mjs"];

export interface Resolver {
  known: ReadonlySet<string>;
  /** اسم حزمة في المستودع ← مجلدها */
  packages: ReadonlyMap<string, string>;
  /** اختصارات tsconfig: بادئة ← مجلدات، ومجلد tsconfig نفسه */
  aliases: readonly { dir: string; prefix: string; star: boolean; targets: string[] }[];
  goModules: readonly { dir: string; name: string }[];
}

const join = (...p: string[]) => path.posix.normalize(path.posix.join(...p)).replace(/^\.\//, "");

const TS_OF: Record<string, string[]> = { ".js": [".ts", ".tsx"], ".jsx": [".tsx", ".ts"], ".mjs": [".mts"], ".cjs": [".cts"] };
function jsFile(r: Resolver, base: string): string | null {
  if (base.startsWith("..")) return null;
  for (const ext of JS_EXT) if (r.known.has(base + ext)) return base + ext;
  // ‎"./x.js"‎ في TypeScript يعني x.ts، و‎"./x.mjs"‎ يعني x.mts
  const ext = /\.(?:[cm]?js|jsx)$/.exec(base)?.[0];
  if (ext) for (const to of TS_OF[ext]!) if (r.known.has(base.slice(0, -ext.length) + to)) return base.slice(0, -ext.length) + to;
  return null;
}

/** ملف في المشروع، أو اسم الحزمة الخارجية */
export function resolveJs(r: Resolver, from: string, spec: string): { file?: string; pkg?: string } {
  const clean = spec.replace(/[?#].*$/, "");
  if (clean.startsWith(".")) {
    const file = jsFile(r, join(path.posix.dirname(from), clean));
    return file ? { file } : {};
  }
  for (const a of r.aliases) {
    if (a.dir && !from.startsWith(`${a.dir}/`)) continue;
    if (a.star ? !clean.startsWith(a.prefix) : clean !== a.prefix) continue;
    for (const t of a.targets) {
      const file = jsFile(r, join(a.dir, a.star ? t.replace("*", clean.slice(a.prefix.length)) : t));
      if (file) return { file };
    }
  }
  if (clean.startsWith("/")) {
    // من جذر خادم التطوير (/src/main.ts)
    const file = jsFile(r, clean.slice(1));
    return file ? { file } : {};
  }
  const parts = clean.split("/");
  const pkg = clean.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
  const dir = r.packages.get(pkg);
  if (dir !== undefined) {
    const sub = clean.slice(pkg.length + 1);
    for (const at of sub ? [sub, `src/${sub}`] : ["src/index", "index", "src/main", "lib/index"]) {
      const file = jsFile(r, join(dir, at));
      if (file) return { file };
    }
    return {};
  }
  return clean.startsWith("node:") || !/^[@\w]/.test(pkg) ? {} : { pkg };
}

const all = (re: RegExp, text: string, n = 1) => [...text.matchAll(re)].map((m) => ({ value: m[n]!, at: m.index }));

/** type: كل اللي في السطر أنواع: ‎import type { A }‎ أو ‎import { type A, type B } */
function jsImports(code: string): { spec: string; type?: true }[] {
  const typed = (head: string) => /^\s*(?:import|export)\s+type\b(?!\s*(?:,|from\b))/.test(head) || /^\s*(?:import|export)\s*\{(?:\s*type\s+[\w$]+(?:\s+as\s+[\w$]+)?\s*,?)+\s*\}/.test(head);
  return [
    ...[...code.matchAll(/^[ \t]*(?:import|export)\b[^"'`;()]*?\bfrom\s*["']([^"'\n]+)["']/gm)].map((m) => ({ spec: m[1]!, ...(typed(m[0]) ? { type: true as const } : {}) })),
    ...[...all(/^[ \t]*import\s*["']([^"'\n]+)["']/gm, code), ...all(/\b(?:import|require)\(\s*["']([^"'\n]+)["']\s*\)/g, code)].map((x) => ({ spec: x.value })),
  ];
}

function pyFiles(r: Resolver, from: string, code: string): { files: string[]; pkgs: string[] } {
  const files: string[] = [];
  const pkgs: string[] = [];
  const dir = path.posix.dirname(from) === "." ? "" : path.posix.dirname(from);
  const find = (base: string) => [`${base}.py`, `${base}/__init__.py`].find((f) => r.known.has(f));
  const roots = [...new Set(["", "src", ...dir.split("/").map((_, i, a) => a.slice(0, i + 1).join("/"))])];
  const absolute = (mod: string) => {
    for (const root of roots) {
      const f = find(join(root, mod.replace(/\./g, "/")));
      if (f) return f;
    }
    return undefined;
  };
  for (const m of code.matchAll(/^[ \t]*from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n]+)/gm)) {
    const names = m[3]!.replace(/[()]/g, "").split(",").map((n) => n.trim().split(/\s+/)[0]!).filter((n) => /^\w+$/.test(n));
    const base = m[1] ? join(dir || ".", "../".repeat(m[1].length - 1), m[2]!.replace(/\./g, "/")) : null;
    // «from pkg import module»: الوحدة نفسها أدق من ‎__init__‎
    const subs = names.map((n) => (base !== null ? find(join(base, n)) : absolute(`${m[2]}.${n}`))).filter((f): f is string => !!f);
    const own = base !== null ? find(base) : absolute(m[2]!);
    if (subs.length || own) files.push(...(subs.length ? subs : [own!]));
    else if (base === null && m[2]) pkgs.push(m[2].split(".")[0]!);
  }
  for (const m of code.matchAll(/^[ \t]*import[ \t]+([\w., \t]+)/gm)) for (const mod of m[1]!.split(",").map((x) => x.trim().split(/\s+/)[0]!).filter(Boolean)) {
    const f = absolute(mod);
    if (f) files.push(f);
    else pkgs.push(mod.split(".")[0]!);
  }
  return { files, pkgs };
}

/** لغات اسم الاستيراد فيها ينتهي بمسار الملف: com.shop.Cart ← ‎…/com/shop/Cart.java */
function bySuffix(r: Resolver, tails: readonly string[]): string[] {
  const out: string[] = [];
  for (const t of tails) {
    if (r.known.has(t)) out.push(t);
    else for (const f of r.known) if (f.endsWith(`/${t}`)) {
      out.push(f);
      break;
    }
  }
  return out;
}

function otherFiles(r: Resolver, from: string, code: string): string[] {
  const dir = path.posix.dirname(from);
  if (from.endsWith(".go")) {
    const specs = [...all(/^[ \t]*import[ \t]+(?:[\w.]+[ \t]+)?"([^"]+)"/gm, code), ...[...code.matchAll(/^import[ \t]*\(([\s\S]*?)\)/gm)].flatMap((m) => all(/"([^"]+)"/g, m[1]!))].map((x) => x.value);
    return specs.flatMap((s) => r.goModules.flatMap((m) => {
      if (s !== m.name && !s.startsWith(`${m.name}/`)) return [];
      // الحزمة مجلد: أول ملف فيه يمثّلها
      const at = join(m.dir, s.slice(m.name.length + 1));
      const file = [...r.known].filter((f) => f.endsWith(".go") && path.posix.dirname(f) === (at || ".")).sort()[0];
      return file ? [file] : [];
    }));
  }
  if (/\.(?:java|kt)$/.test(from)) return bySuffix(r, all(/^[ \t]*import[ \t]+(?:static[ \t]+)?([\w.]+)/gm, code).flatMap((x) => [`${x.value.replace(/\./g, "/")}.java`, `${x.value.replace(/\./g, "/")}.kt`]));
  if (from.endsWith(".php")) return [
    ...bySuffix(r, all(/^[ \t]*use[ \t]+(?:function[ \t]+)?\\?([\w\\]+)/gm, code).map((x) => `${x.value.split("\\").slice(1).join("/")}.php`).filter((x) => x !== ".php")),
    ...all(/\b(?:require|include)(?:_once)?[ \t(]+(?:__DIR__[ \t]*\.[ \t]*)?["']([^"']+)["']/g, code).map((x) => join(dir, x.value.replace(/^\//, ""))).filter((f) => r.known.has(f)),
  ];
  if (from.endsWith(".rb")) return all(/^[ \t]*require_relative[ \t(]+["']([^"']+)["']/gm, code).map((x) => `${join(dir, x.value.replace(/\.rb$/, ""))}.rb`).filter((f) => r.known.has(f));
  if (from.endsWith(".rs")) {
    const crate = from.includes("/src/") ? from.slice(0, from.indexOf("/src/") + 4) : "src";
    const own = /(?:^|\/)(?:mod|lib|main)\.rs$/.test(from) ? dir : from.slice(0, -3);
    const find = (base: string) => [`${base}.rs`, `${base}/mod.rs`].find((f) => r.known.has(f));
    return [
      ...all(/^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?mod[ \t]+(\w+)[ \t]*;/gm, code).map((x) => find(join(own, x.value))),
      ...all(/\bcrate::([\w:]+)/g, code).map((x) => {
        const parts = x.value.split("::").filter(Boolean);
        for (let n = parts.length; n; n--) {
          const f = find(join(crate, ...parts.slice(0, n)));
          if (f) return f;
        }
        return undefined;
      }),
    ].filter((f): f is string => !!f);
  }
  if (STYLE.test(from)) return all(/@(?:import|use|forward)\s+(?:url\()?["']([^"']+)["']/g, code).flatMap((x) => {
    const base = join(dir, x.value);
    const partial = join(path.posix.dirname(base), `_${path.posix.basename(base)}`);
    const f = [base, ...[".css", ".scss", ".less"].flatMap((e) => [base + e, partial + e])].find((c) => r.known.has(c));
    return f ? [f] : [];
  });
  return [];
}

// ------------------------------------------------------------------ المحتوى

function symbols(file: string, code: string, line: (at: number) => number): ArchSymbol[] {
  const re = JS.test(file) ? [/^export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm]
    : file.endsWith(".py") ? [/^(?:async[ \t]+)?(?:def|class)[ \t]+([A-Za-z]\w*)/gm]
    : file.endsWith(".go") ? [/^func[ \t]+(?:\([^)]*\)[ \t]*)?([A-Z]\w*)/gm, /^type[ \t]+([A-Z]\w*)/gm]
    : file.endsWith(".rs") ? [/^pub(?:\([^)]*\))?[ \t]+(?:async[ \t]+)?(?:fn|struct|enum|trait|type|const)[ \t]+(\w+)/gm]
    : /\.(?:java|kt|php|rb)$/.test(file) ? [/^[ \t]*(?:public[ \t]+|final[ \t]+|abstract[ \t]+|data[ \t]+|open[ \t]+)*(?:class|interface|enum|object|trait|module)[ \t]+(\w+)/gm]
    : [];
  return re.flatMap((x) => all(x, code)).map((x) => ({ name: x.value, line: line(x.at) })).sort((a, b) => a.line - b.line).slice(0, MAX_SYMBOLS);
}

const METHOD = "get|post|put|patch|delete";
/** مسارات يعرّفها الملف */
function routes(file: string, code: string, line: (at: number) => number): ArchRoute[] {
  const out: ArchRoute[] = [];
  const add = (method: string, p: string, at: number) => out.push({ method: /^(?:all|route|any|use)$/i.test(method) ? "ANY" : method.toUpperCase(), path: p, line: line(at) });
  if (JS.test(file)) {
    // Express وFastify وHono وKoa: ‎app.get("/x", …)‎. لازم يجي بعد المسار شي، وإلا هو طلب
    for (const m of code.matchAll(new RegExp(String.raw`\b(?:\w*(?:app|router|server|fastify|hono|routes?))\.(${METHOD}|all)\(\s*["'\x60](\/[^"'\x60\n]*)["'\x60]\s*,`, "gi"))) add(m[1]!, m[2]!, m.index);
    // Next: المسار من المجلد
    const next = /(?:^|\/)app\/(.*\/)?route\.[jt]sx?$/.exec(file);
    if (next) for (const m of code.matchAll(/^export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/gm)) add(m[1]!, `/${(next[1] ?? "").split("/").filter((x) => x && !/^\(.*\)$/.test(x)).join("/")}`, m.index);
    const pages = /(?:^|\/)pages\/(api\/.*)\.[jt]sx?$/.exec(file);
    if (pages) add("all", `/${pages[1]!.replace(/\/index$/, "")}`, 0);
  }
  if (file.endsWith(".py")) for (const m of code.matchAll(new RegExp(String.raw`@\w+\.(${METHOD}|route)\(\s*["'](\/[^"'\n]*)["']`, "g"))) add(m[1]!, m[2]!, m.index);
  if (file.endsWith(".go")) for (const m of code.matchAll(/\.(GET|POST|PUT|PATCH|DELETE|Get|Post|Put|Patch|Delete|HandleFunc|Handle)\(\s*"(?:(GET|POST|PUT|PATCH|DELETE) )?(\/[^"\n]*)"/g)) add(m[2] ?? (m[1]!.startsWith("Handle") ? "all" : m[1]!), m[3]!, m.index);
  if (/\.(?:java|kt)$/.test(file)) for (const m of code.matchAll(/@(Get|Post|Put|Patch|Delete|Request)Mapping\(\s*(?:value\s*=\s*)?"(\/[^"\n]*)"/g)) add(m[1] === "Request" ? "all" : m[1]!, m[2]!, m.index);
  if (file.endsWith(".php")) for (const m of code.matchAll(new RegExp(String.raw`\bRoute::(${METHOD}|any)\(\s*["'](\/?[^"'\n]*)["']`, "g"))) add(m[1]!, `/${m[2]!.replace(/^\//, "")}`, m.index);
  return out.slice(0, MAX_EACH);
}

/** مسارات يستدعيها الملف. مكان بمتغير قبل المسار (‎`${API}/users`‎) ينشال */
function calls(file: string, code: string, line: (at: number) => number): ArchRoute[] {
  if (!JS.test(file)) return [];
  const out: ArchRoute[] = [];
  const add = (method: string, raw: string, at: number) => {
    const p = raw.replace(/^\$\{[^}]*\}/, "").replace(/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?/, "");
    if (p === "/" || /^\/[\w$:{[]/.test(p)) out.push({ method, path: p.slice(0, 200), line: line(at) });
  };
  for (const m of code.matchAll(/\bfetch\(\s*(["'`])((?:(?!\1)[^\n])*)\1((?:(?!\bfetch\()[^;]){0,200})/g)) add(/\bmethod\s*:\s*["'](\w+)["']/.exec(m[3]!)?.[1]?.toUpperCase() ?? "GET", m[2]!, m.index);
  for (const m of code.matchAll(new RegExp(String.raw`\b(?:axios|http|api|client|\$http|ky|request)\.(${METHOD})(?:<[^>\n]*>)?\(\s*(["'\x60])((?:(?!\2)[^\n])*)\2`, "g"))) add(m[1]!.toUpperCase(), m[3]!, m.index);
  return out.slice(0, MAX_EACH);
}

function definedTables(file: string, code: string): { name: string; at: number }[] {
  if (file.endsWith(".prisma")) return all(/^model[ \t]+(\w+)/gm, code).map((x) => ({ name: x.value, at: x.at }));
  return [
    ...all(/\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:["'`[]?\w+["'`\]]?\.)?["'`[]?(\w+)/gi, code),
    ...(JS.test(file) ? all(/\b(?:pg|mysql|sqlite)Table\(\s*["'](\w+)["']/g, code) : []),
    ...(file.endsWith(".py") ? all(/^\s*__tablename__\s*=\s*["'](\w+)["']/gm, code) : []),
    ...(file.endsWith(".php") ? all(/\bSchema::create\(\s*["'](\w+)["']/g, code) : []),
  ].map((x) => ({ name: x.value, at: x.at }));
}

// ------------------------------------------------------------------ البناء

const parseJson = (text: string): Record<string, any> | null => {
  try {
    const v = JSON.parse(blankComments(text).replace(/,(\s*[}\]])/g, "$1")) as unknown;
    return v && typeof v === "object" ? (v as Record<string, any>) : null;
  } catch {
    return null;
  }
};

async function resolver(root: string, files: readonly string[]): Promise<Resolver> {
  const setup = await codeFiles(root, /(?:^|\/)(?:package\.json|[jt]sconfig(?:\.[\w-]+)?\.json|go\.mod)$/i, true);
  const packages = new Map<string, string>();
  const aliases: Resolver["aliases"][number][] = [];
  const goModules: Resolver["goModules"][number][] = [];
  for (const f of setup.slice(0, 300)) {
    const text = await readInside(root, f);
    if (text === null) continue;
    const dir = path.posix.dirname(f) === "." ? "" : path.posix.dirname(f);
    if (f.endsWith("go.mod")) {
      const name = /^module\s+(\S+)/m.exec(text)?.[1];
      if (name) goModules.push({ dir, name });
      continue;
    }
    const json = parseJson(text);
    if (!json) continue;
    if (f.endsWith("package.json")) {
      if (typeof json.name === "string") packages.set(json.name, dir);
      continue;
    }
    const o = json.compilerOptions as { baseUrl?: unknown; paths?: Record<string, unknown> } | undefined;
    const base = typeof o?.baseUrl === "string" ? o.baseUrl : ".";
    for (const [k, v] of Object.entries(o?.paths ?? {})) if (Array.isArray(v)) aliases.push({ dir, prefix: k.replace(/\*$/, ""), star: k.endsWith("*"), targets: v.filter((x): x is string => typeof x === "string").map((x) => join(base, x)) });
    if (typeof o?.baseUrl === "string") aliases.push({ dir, prefix: "", star: true, targets: [join(base, "*")] });
  }
  // «@/» بدون tsconfig (Vite وVue): غالباً src
  if (!aliases.some((a) => a.prefix === "@/")) aliases.push({ dir: "", prefix: "@/", star: true, targets: ["src/*"] });
  // الأقرب للملف أول، والمحدد قبل العام
  aliases.sort((a, b) => b.dir.length - a.dir.length || b.prefix.length - a.prefix.length);
  return { known: new Set(files), packages, aliases, goModules };
}

const uniq = <T,>(list: readonly T[]) => [...new Set(list)];

export function describeFile(r: Resolver, file: string, text: string): ArchFile & { sql: string } {
  const hash = /\.(?:py|rb)$/i.test(file);
  // تعليق SQL يبدأ بـ ‎--‎: نفرّغه بطوله، فأرقام الأسطر ما تتغيّر
  const code = blankComments(/\.sql$/i.test(file) ? text.replace(/'(?:[^'\n]|'')*'|--[^\n]*/g, (m) => (m.startsWith("--") ? " ".repeat(m.length) : m)) : text, hash);
  const line = liner(code);
  let uses: string[] = [];
  let pkgs: string[] = [];
  const real = new Set<string>();
  if (JS.test(file)) for (const { spec, type } of jsImports(code)) {
    const got = resolveJs(r, file, spec);
    if (got.file) uses.push(got.file);
    if (got.file && !type) real.add(got.file);
    if (got.pkg) pkgs.push(got.pkg);
  } else if (file.endsWith(".py")) ({ files: uses, pkgs } = pyFiles(r, file, code));
  else uses = otherFiles(r, file, code);
  const exported = symbols(file, code, line);
  const types = JS.test(file) ? uniq(uses).filter((u) => u !== file && !real.has(u)) : [];
  const component = /\.(?:vue|svelte|astro)$/i.test(file) || (/\.[jt]sx$/i.test(file) && exported.some((s) => /^[A-Z]/.test(s.name)));
  return {
    path: file,
    lines: text.split("\n").length,
    kind: STYLE.test(file) ? "style" : /\.(?:sql|prisma)$/i.test(file) ? "data" : component ? "component" : "code",
    symbols: exported,
    uses: uniq(uses).filter((u) => u !== file),
    ...(types.length ? { types } : {}),
    packages: uniq(pkgs).slice(0, MAX_EACH),
    routes: routes(file, code, line).map((x) => ({ ...x, path: redactSecrets(x.path) })),
    calls: calls(file, code, line).map((x) => ({ ...x, path: redactSecrets(x.path) })),
    tables: definedTables(file, code).slice(0, MAX_EACH).map((t) => ({ name: t.name, line: line(t.at), defines: true as const })),
    sql: code,
  };
}

/** استعلامات عن جداول معرّفة في المشروع: كلمة FROM في كلام عادي ما تنحسب */
function useTables(files: (ArchFile & { sql: string })[]) {
  const names = new Map(files.flatMap((f) => f.tables.map((t) => [t.name.toLowerCase(), t.name] as const)));
  if (!names.size) return;
  for (const f of files) {
    const seen = new Set(f.tables.map((t) => t.name.toLowerCase()));
    const line = liner(f.sql);
    const hits = [...all(/\b(?:FROM|JOIN|INTO|UPDATE)\s+(?:["'`[]?\w+["'`\]]?\.)?["'`[]?(\w+)/gi, f.sql), ...all(/\bprisma\.(\w+)\./g, f.sql)];
    for (const h of hits) {
      const key = h.value.toLowerCase();
      if (!names.has(key) || seen.has(key) || f.tables.length >= MAX_EACH) continue;
      seen.add(key);
      f.tables.push({ name: names.get(key)!, line: line(h.at) });
    }
  }
}

export async function buildArchMap(root: string): Promise<ArchMap> {
  const listed = await codeFiles(root, KINDS);
  const files = listed.slice(0, MAX_ARCH_FILES);
  const r = await resolver(root, files);
  const out: (ArchFile & { sql: string })[] = [];
  for (let i = 0; i < files.length; i += 40) {
    const texts = await Promise.all(files.slice(i, i + 40).map((f) => readInside(root, f)));
    texts.forEach((t, k) => t !== null && out.push(describeFile(r, files[i + k]!, t)));
    // الخادم يخدم باقي المحادثات بين الدفعات
    await new Promise((res) => setImmediate(res));
  }
  useTables(out);
  return { files: out.map(({ sql: _, ...f }) => f), at: Date.now(), ...(listed.length > files.length ? { skipped: listed.length - files.length } : {}) };
}

/** خريطة وحدة لكل مشروع في نفس الوقت: نافذتان تطلبانها مع بعض تاخذان نفس القراءة */
const building = new Map<string, Promise<ArchMap>>();
export function archMap(scope: string, dir: string): Promise<ArchMap> {
  const now = building.get(scope) ?? buildArchMap(dir).finally(() => building.delete(scope));
  building.set(scope, now);
  return now;
}
