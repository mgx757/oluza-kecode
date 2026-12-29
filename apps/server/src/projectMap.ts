import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { git } from "./git.js";
import { clipText } from "./handoff.js";
import { redactSecrets } from "./log.js";

/**
 * خريطة المشروع للوكيل: وش مبني عليه، وأوامره، ومن وين يبدأ، ووش يتغيّر فيه كثير، وبعدها المجلدات بعدد ملفاتها.
 * تنقرأ من git وملفات المشروع وقت الطلب، فما تقدم. ياخذها الوكيل من أداة repo_map، والوكيل الفرعي مع مهمته (delegation.ts).
 */

const GIT_MS = 30_000;
/** أقصى أسطر شجرة المجلدات */
const MAX_TREE_LINES = 300;
const MAX_JSON = 512 * 1024;
const MAX_PACKAGES = 20;
const MAX_COMMANDS = 20;
const MAX_ENTRIES = 10;
const MAX_HOT = 8;

/** ملفات git يشوفها (بدون المتجاهلة)، نسبةً لـ cwd */
export async function projectFiles(cwd: string, sub = ""): Promise<string[]> {
  const r = await git(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", sub || "."], { cwd, timeoutMs: GIT_MS });
  return [...new Set(r.stdout.toString("utf8").split("\0").filter(Boolean))].sort();
}

/** المجلدات بعدد ملفاتها حتى depth، والملفات القريبة من البداية */
export function projectTree(files: readonly string[], sub: string, depth: number, maxLines = MAX_TREE_LINES): string {
  const base = sub ? `${sub}/` : "";
  const rel = files.map((f) => (f.startsWith(base) ? f.slice(base.length) : f));
  const dirCount = new Map<string, number>();
  const shownFiles = new Map<string, string[]>();
  for (const f of rel) {
    const parts = f.split("/");
    for (let d = 1; d < parts.length && d <= depth; d++) {
      const dir = parts.slice(0, d).join("/");
      dirCount.set(dir, (dirCount.get(dir) ?? 0) + 1);
    }
    if (parts.length - 1 > depth) continue;
    const parent = parts.slice(0, -1).join("/");
    const list = shownFiles.get(parent);
    if (list) list.push(parts.at(-1)!);
    else shownFiles.set(parent, [parts.at(-1)!]);
  }
  const lines: string[] = [`${sub || "."} (${files.length} files)`];
  const walk = (dir: string, level: number) => {
    const indent = "  ".repeat(level);
    const children = [...dirCount.keys()].filter((d) => d.split("/").length === level + 1 && (dir === "" || d.startsWith(`${dir}/`))).sort();
    for (const d of children) {
      lines.push(`${indent}${d.split("/").at(-1)}/ (${dirCount.get(d)})`);
      if (level + 1 < depth) walk(d, level + 1);
    }
    const own = shownFiles.get(dir) ?? [];
    const cap = level === 0 ? 40 : 12;
    for (const f of own.slice(0, cap)) lines.push(`${indent}${f}`);
    if (own.length > cap) lines.push(`${indent}… ${own.length - cap} more files`);
  };
  walk("", 0);
  return (lines.length > maxLines ? [...lines.slice(0, maxLines), `… (${lines.length - maxLines} more lines; use path or a smaller depth)`] : lines).join("\n");
}

/** نص ملف من المشروع نفسه: الروابط ما تنقرأ عشان ما تطلع برا المجلد */
function readText(cwd: string, file: string): string | null {
  try {
    const full = path.join(cwd, file);
    const st = lstatSync(full);
    return st.isFile() && st.size <= MAX_JSON ? readFileSync(full, "utf8").replace(/^\uFEFF/, "") : null;
  } catch {
    return null;
  }
}

interface Package { name?: unknown; main?: unknown; bin?: unknown; scripts?: unknown }
function readPackage(cwd: string, file: string): Package | null {
  try {
    const p = JSON.parse(readText(cwd, file) ?? "") as unknown;
    return p && typeof p === "object" && !Array.isArray(p) ? (p as Package) : null;
  } catch {
    return null;
  }
}

/** ملفات تدل على اللغة أو الأداة، بأي مجلد قريب */
const STACK: readonly [RegExp, string][] = [
  [/^tsconfig[^/]*\.json$/, "TypeScript"], [/^package\.json$/, "Node.js"], [/^pnpm-workspace\.yaml$/, "pnpm workspace"], [/^vite\.config\./, "Vite"], [/^next\.config\./, "Next.js"],
  [/^(?:pyproject\.toml|requirements\.txt|setup\.py)$/, "Python"], [/^go\.mod$/, "Go"], [/^Cargo\.toml$/, "Rust"], [/^(?:pom\.xml|build\.gradle(?:\.kts)?)$/, "Java/Kotlin"],
  [/^composer\.json$/, "PHP"], [/^Gemfile$/, "Ruby"], [/\.(?:csproj|sln)$/, ".NET"], [/^pubspec\.yaml$/, "Flutter/Dart"], [/^Package\.swift$/, "Swift"], [/^(?:Dockerfile|docker-compose\.ya?ml|compose\.ya?ml)$/, "Docker"],
];
const ENTRY = /^(?:.*\/)?(?:src\/(?:main|index|app|server|cli)\.(?:[cm]?[jt]sx?|py|rs)|(?:main|manage|app)\.py|main\.go|(?:server|index)\.[cm]?[jt]s|app\/page\.[jt]sx|Program\.cs|lib\/main\.dart)$/;
const depthOf = (f: string) => f.split("/").length;
const near = (files: readonly string[]) => [...files].sort((a, b) => depthOf(a) - depthOf(b) || a.localeCompare(b));

/** الملفات اللي تغيّرت أكثر في آخر 90 يوم: غالباً هي قلب الشغل الحالي */
async function hotFiles(cwd: string, files: ReadonlySet<string>): Promise<string[]> {
  const r = await git(["log", "--since=90.days", "-n", "300", "--no-merges", "--name-only", "--relative", "-z", "--format=", "--", "."], { cwd, allowFail: true, timeoutMs: GIT_MS });
  const count = new Map<string, number>();
  for (const raw of r.stdout.toString("utf8").split("\0")) {
    const f = raw.trim();
    if (files.has(f) && !/(?:^|\/)(?:CHANGELOG\.md|[^/]*lock[^/]*)$/i.test(f)) count.set(f, (count.get(f) ?? 0) + 1);
  }
  return [...count].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, MAX_HOT).map(([f, n]) => `${f} (${n})`);
}

/** وش المشروع: سطور قصيرة، أو فاضي لو ما عرفنا عنه شي */
export async function projectFacts(cwd: string, files: readonly string[]): Promise<string> {
  const lines: string[] = [];
  const shallow = files.filter((f) => depthOf(f) <= 3);
  const names = shallow.map((f) => f.split("/").at(-1)!);
  const stack = STACK.filter(([re]) => names.some((n) => re.test(n))).map(([, label]) => label);
  if (stack.length) lines.push(`Stack: ${stack.join(", ")}`);

  const packages = near(shallow.filter((f) => f === "package.json" || f.endsWith("/package.json"))).slice(0, MAX_PACKAGES).map((f) => ({ dir: path.posix.dirname(f), json: readPackage(cwd, f) }));
  const root = packages.find((p) => p.dir === ".")?.json;
  const inner = packages.filter((p) => p.dir !== ".");
  if (inner.length) lines.push("Packages:", ...inner.map((p) => `- ${p.dir}${typeof p.json?.name === "string" ? ` (${clipText(p.json.name, 80)})` : ""}`));

  const scripts = Object.entries(root?.scripts && typeof root.scripts === "object" ? root.scripts : {}).filter((e): e is [string, string] => typeof e[1] === "string");
  if (scripts.length) lines.push("Commands (package.json scripts):", ...scripts.slice(0, MAX_COMMANDS).map(([k, v]) => `- ${clipText(k, 60)}: ${clipText(v.replace(/\s+/g, " "), 120)}`), ...(scripts.length > MAX_COMMANDS ? [`- … ${scripts.length - MAX_COMMANDS} more`] : []));

  const known = new Set(files);
  const declared = packages.flatMap(({ dir, json }) => [json?.main, ...(json?.bin && typeof json.bin === "object" ? Object.values(json.bin) : [json?.bin])].filter((x): x is string => typeof x === "string").map((x) => path.posix.normalize(path.posix.join(dir, x)))).filter((f) => known.has(f));
  const entries = [...new Set([...declared, ...near(files.filter((f) => ENTRY.test(f) && depthOf(f) <= 5 && !/(?:^|\/)(?:tests?|examples?|fixtures?|vendor)\//.test(f)))])].slice(0, MAX_ENTRIES);
  if (entries.length) lines.push("Likely entry points:", ...entries.map((f) => `- ${f}`));

  const guides = files.filter((f) => /^(?:CLAUDE|AGENTS|CONTRIBUTING|ARCHITECTURE)\.md$/i.test(f));
  if (guides.length) lines.push(`Project instructions: ${guides.join(", ")}`);
  const hot = await hotFiles(cwd, known);
  if (hot.length) lines.push("Changed most in the last 90 days (commits):", ...hot.map((f) => `- ${f}`));
  return redactSecrets(lines.join("\n"));
}

/** خريطة مختصرة تنرسل للوكيل الفرعي مع مهمته، أو null (مو مستودع، أو فاضي). ما تأخّر التفويض ولا توقفه */
export async function briefMap(cwd: string, maxChars = 5000): Promise<string | null> {
  try {
    const files = await projectFiles(cwd);
    if (!files.length) return null;
    return clipText([await projectFacts(cwd, files), projectTree(files, "", 2, 60)].filter(Boolean).join("\n\n"), maxChars);
  } catch {
    return null;
  }
}
