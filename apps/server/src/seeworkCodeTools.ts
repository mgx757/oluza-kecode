import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { recordAudit } from "./auditLog.js";
import { confirmCheckFiles } from "./checkGuard.js";
import path from "node:path";
import type { SeeWorkToolResult, SeeWorkToolSchema, SeeWorkToolSpec } from "./engines/types.js";
import { git } from "./git.js";
import { INSTALL_TIMEOUT_MS, runProcess, type ProcResult } from "./install.js";
import { redactSecrets } from "./log.js";
import type { Session } from "./session.js";

/**
 * أداتين للوكيل أسرع من فحوص المشروع الكاملة (مشاريع JavaScript وTypeScript):
 * - diagnostics: أخطاء الأنواع وESLint لملفات محددة. TypeScript ما يفحص ملف لحاله، فيفحص مشروعه
 *   الأقرب (tsconfig) ونفصل أخطاء الملفات المطلوبة عن غيرها.
 * - affected_tests: الاختبارات اللي تستورد الملفات المتغيرة بس (vitest related وjest --findRelatedTests)،
 *   في حزمة الملف والحزم اللي تعتمد عليها.
 * الاثنين يشغّلون كود من المشروع: مباشرة لو المستخدم معتمد فحص من نفس النوع، وإلا ببطاقة أمر.
 */

type Reply = SeeWorkToolResult;
type Ask = (command: string, description: string, signal: AbortSignal) => Promise<{ approved: boolean; reason?: string }>;
const ok = (text: string): Reply => ({ text: redactSecrets(text), isError: false });
const fail = (text: string): Reply => ({ text, isError: true });

export const MAX_TOOL_FILES = 50;
/** أقصى حزم تنفحص أو تنختبر في طلب واحد */
const MAX_PACKAGES = 8;
const MAX_ERRORS = 30;
const MAX_OTHER_ERRORS = 10;
const OUTPUT_CHARS = 3000;
/** أداة سريعة: ملف يعتمد عليه المشروع كله يشغّل أغلب الاختبارات، والفحوص الكاملة أنسب له. قابل للتبديل في الاختبارات */
export const affectedLimit = { ms: 2 * 60_000 };
/** مخرجات tsc فيها قائمة ملفات المشروع كلها، فما نقصها قبل ما نقرأها */
const TSC_OUTPUT_CHARS = 4 * 1024 * 1024;
const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const CONFIG = /(?:^|\/)(?:package\.json|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|tsconfig[^/]*\.json|(?:vite|vitest|jest)\.config\.[^/]+)$/i;
/** node ممكن يكون ملف .cmd على ويندوز فيمر على cmd.exe: ما نسمح برموزه (& | < > ^ % " !) */
const PATH_ARG = /^[\p{L}\p{M}\p{N} _.@+,=:/\\\-[\]()~#$]+$/u;

const FILES_SCHEMA: SeeWorkToolSchema["properties"][string] = {
  type: "array",
  items: { type: "string", description: "A file path." },
  description: `Paths relative to the session folder (up to ${MAX_TOOL_FILES}). Leave out to use every file with uncommitted changes.`,
};

/** مشروع فيه package.json في مجلد الجلسة أو مستوى تحته */
export function hasPackage(cwd: string): boolean {
  if (existsSync(path.join(cwd, "package.json"))) return true;
  try {
    return readdirSync(cwd, { withFileTypes: true }).some((d) => d.isDirectory() && d.name !== "node_modules" && !d.name.startsWith(".") && existsSync(path.join(cwd, d.name, "package.json")));
  } catch {
    return false;
  }
}

export function codeToolSpecs(): SeeWorkToolSpec[] {
  return [
    {
      name: "diagnostics",
      description: [
        "Get the TypeScript and ESLint errors for specific files. Much faster than run_checks, so use it right after you edit.",
        "TypeScript checks the nearest tsconfig, so errors your change caused in other files are listed too.",
        "It does not run tests: use affected_tests, and run_checks before you say the work is done.",
      ].join(" "),
      inputSchema: { type: "object", properties: { files: FILES_SCHEMA }, additionalProperties: false },
    },
    {
      name: "affected_tests",
      description: [
        "Run only the tests that import the changed files, directly or through other modules (Vitest and Jest).",
        "Covers the file's own package and the workspace packages that depend on it.",
        "Tests that reach the code another way, such as by starting it as a separate process, are not found: use run_checks before you say the work is done.",
      ].join(" "),
      inputSchema: { type: "object", properties: { files: FILES_SCHEMA }, additionalProperties: false },
    },
  ];
}

export const CODE_TOOL_NAMES = new Set(codeToolSpecs().map((t) => t.name));

export async function callCodeTool(s: Session, name: string, args: Record<string, unknown>, ask: Ask, signal: AbortSignal): Promise<Reply> {
  const files = await wantedFiles(s, args.files);
  if ("isError" in files) return files;
  return name === "diagnostics" ? diagnostics(s, files.list, ask, signal) : affectedTests(s, files.list, ask, signal);
}

// ------------------------------------------------------------------ الملفات

const slash = (p: string) => p.replaceAll("\\", "/");

async function wantedFiles(s: Session, raw: unknown): Promise<{ list: string[] } | Reply> {
  let list: string[];
  if (raw === undefined) {
    list = await changedFiles(s.cwd);
    if (!list.length) return fail("There are no files with uncommitted changes. Pass the files you want in `files`.");
  } else {
    if (!Array.isArray(raw) || !raw.length || !raw.every((x): x is string => typeof x === "string")) return fail("files must be a non-empty list of paths.");
    list = [];
    for (const f of raw) {
      // الوكيل أحياناً يعطي مساراً كاملاً داخل مجلد الجلسة
      const rel = path.relative(s.cwd, path.resolve(s.cwd, f));
      if (!rel || path.isAbsolute(rel) || rel.split(path.sep)[0] === "..") return fail(`${f} is outside the session folder.`);
      if (!isFile(path.join(s.cwd, rel))) return fail(`${f} does not exist.`);
      list.push(slash(rel));
    }
  }
  list = [...new Set(list)];
  if (list.length > MAX_TOOL_FILES) return fail(`${list.length} files is too many (the limit is ${MAX_TOOL_FILES}). Pass fewer files, or use run_checks.`);
  const odd = list.find((f) => !PATH_ARG.test(f));
  if (odd) return fail(`${odd} has a character in its path that this tool can't pass safely. Use run_checks instead.`);
  return { list };
}

const isFile = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

async function changedFiles(cwd: string): Promise<string[]> {
  const run = (args: string[]) => git(args, { cwd, allowFail: true, timeoutMs: 30_000 });
  const [tracked, added] = await Promise.all([run(["diff", "--name-only", "-z", "--relative", "HEAD"]), run(["ls-files", "-z", "--others", "--exclude-standard"])]);
  return [tracked, added]
    .flatMap((r) => (r.code === 0 ? r.stdout.toString("utf8").split("\0") : []))
    .filter((f) => f && isFile(path.join(cwd, f)));
}

/** المجلدات من مجلد الملف لين مجلد الجلسة، الأقرب أول */
function upFrom(cwd: string, rel: string): string[] {
  const out: string[] = [];
  let dir = slash(path.dirname(rel));
  for (;;) {
    out.push(dir === "." ? "" : dir);
    if (dir === "." || dir === "") return out;
    dir = slash(path.dirname(dir));
  }
}

const nearest = (cwd: string, rel: string, has: (abs: string) => boolean) => upFrom(cwd, rel).find((d) => has(path.join(cwd, d)));

/** ملف تشغيل أداة من node_modules داخل مجلد الجلسة، بمسار نسبي من مجلد التشغيل */
function binFrom(cwd: string, dir: string, candidates: string[]): string | null {
  for (const d of upFrom(cwd, dir ? `${dir}/x` : "x"))
    for (const c of candidates) {
      const abs = path.join(cwd, d, "node_modules", c);
      if (isFile(abs)) return slash(path.relative(path.join(cwd, dir), abs));
    }
  return null;
}

// ------------------------------------------------------------------ التشغيل

/** المستخدم معتمد فحصاً من نفس النوع؟ (الأوامر المقترحة ما تكفي: ما شافها) */
function covered(s: Session, kind: RegExp): boolean {
  const c = s.checksConfig();
  return c.configured && c.commands.some((x) => kind.test(x));
}
const TYPES = /\b(?:vue-)?tsc\b|type-?check|\btypes\b|:check\b|\bcheck\b/i;
const LINT = /lint|\bcheck\b/i;
const TESTS = /\btests?\b|vitest|jest/i;

interface Job {
  dir: string;
  args: string[];
}
const commandText = (j: Job) => `${j.dir ? `(${j.dir}) ` : ""}node ${j.args.join(" ")}`;

async function approve(s: Session, jobs: Job[], kind: RegExp, what: string, ask: Ask, signal: AbortSignal): Promise<Reply | null> {
  if (!jobs.length) return null;
  const commands = jobs.map(commandText).join("\n");
  if (covered(s, kind)) {
    // فحص الأنواع ما يشغّل كود المشروع؛ الاختبارات وESLint يقرون إعداداتهم ككود
    const c = kind === TYPES ? { asked: false } : await confirmCheckFiles(s, (why) => ask(commands, `${what}. ${why}`, signal), kind === TESTS ? "tests" : "lint");
    if (c.refused) return fail(`The user did not approve this${c.refused.reason ? `: ${c.refused.reason}` : "."}`);
    if (!c.asked) recordAudit(s, { tool: kind === TESTS ? "affected_tests" : "diagnostics", what: commands, why: "check" });
    return null;
  }
  const d = await ask(commands, what, signal);
  return d.approved ? null : fail(`The user did not approve this${d.reason ? `: ${d.reason}` : "."}`);
}

async function run(s: Session, job: Job, signal: AbortSignal, opts: { maxOutput?: number; timeoutMs?: number } = {}): Promise<ProcResult> {
  if (signal.aborted || s.closed) return { kind: "stopped", output: "" };
  const proc = runProcess("node", job.args, path.join(s.cwd, job.dir), opts.timeoutMs ?? INSTALL_TIMEOUT_MS, PATH_ARG, opts.maxOutput);
  const stop = () => proc.stop();
  s.toolProcs.add(proc);
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await proc.done;
  } finally {
    signal.removeEventListener("abort", stop);
    s.toolProcs.delete(proc);
  }
}

const problem = (r: ProcResult) =>
  r.kind === "timeout" ? "stopped after 10 minutes" : r.kind === "stopped" ? "stopped" : r.kind === "not-found" ? "could not start: Node.js was not found" : "could not start";
const tail = (t: string) => (t.length > OUTPUT_CHARS ? `…${t.slice(t.length - OUTPUT_CHARS)}` : t);
const label = (dir: string) => dir || "project root";

// ------------------------------------------------------------------ diagnostics

/** مشروع Vite وأمثاله: tsconfig.json بدون ملفات، ويشير لمشاريع ثانية */
export function tsProjects(abs: string): string[] {
  let text: string;
  try {
    text = readFileSync(path.join(abs, "tsconfig.json"), "utf8");
  } catch {
    return [];
  }
  if (!/"files"\s*:\s*\[\s*\]/.test(text)) return ["tsconfig.json"];
  const refs = /"references"\s*:\s*\[([^\]]*)\]/.exec(text)?.[1] ?? "";
  const paths = [...refs.matchAll(/"path"\s*:\s*"([^"]+)"/g)].map((m) => slash(path.normalize(m[1]!)));
  return paths.filter((p) => PATH_ARG.test(p) && existsSync(path.join(abs, p))).slice(0, 5);
}

interface TsError {
  file: string;
  text: string;
}

/** مخرجات tsc --listFiles: الأخطاء (وتكملتها المزاحة)، وملفات المشروع بمسار كامل */
export function parseTsc(output: string): { errors: TsError[]; general: string[]; listed: Set<string> } {
  const errors: TsError[] = [];
  const general: string[] = [];
  const listed = new Set<string>();
  let last: TsError | null = null;
  for (const line of output.split("\n")) {
    const m = /^(.+?)\((\d+),(\d+)\): (error TS\d+: .*)$/.exec(line);
    if (m) errors.push((last = { file: slash(m[1]!), text: `${slash(m[1]!)}:${m[2]}:${m[3]} ${m[4]}` }));
    else if (/^error TS\d+/.test(line)) general.push(line);
    else if (/^\s+\S/.test(line) && last) last.text += `\n${line}`;
    else if (path.isAbsolute(line.trim())) listed.add(key(line.trim()));
  }
  return { errors, general, listed };
}

const key = (abs: string) => (process.platform === "win32" ? slash(abs).toLowerCase() : abs);

const ESLINT_CONFIGS = ["eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts", "eslint.config.mts", ".eslintrc", ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.json", ".eslintrc.yml", ".eslintrc.yaml"];

async function diagnostics(s: Session, all: string[], ask: Ask, signal: AbortSignal): Promise<Reply> {
  const files = all.filter((f) => CODE.test(f));
  if (!files.length) return fail("None of these are JavaScript or TypeScript files. Use run_checks instead.");
  const group = (has: (abs: string) => boolean) => {
    const by = new Map<string, string[]>();
    for (const f of files) {
      const d = nearest(s.cwd, f, has);
      if (d !== undefined) by.set(d, [...(by.get(d) ?? []), f]);
    }
    return by;
  };
  const notes: string[] = [];
  const tsJobs: (Job & { files: string[] })[] = [];
  for (const [dir, own] of group((abs) => isFile(path.join(abs, "tsconfig.json")))) {
    const bin = binFrom(s.cwd, dir, ["typescript/bin/tsc"]);
    if (!bin) notes.push(`Types (${label(dir)}): TypeScript is not installed in node_modules, so types were not checked.`);
    else for (const p of tsProjects(path.join(s.cwd, dir))) tsJobs.push({ dir, files: own, args: [bin, "--noEmit", "--pretty", "false", "--listFiles", "-p", p] });
  }
  const lintJobs: (Job & { files: string[] })[] = [];
  for (const [dir, own] of group((abs) => ESLINT_CONFIGS.some((c) => isFile(path.join(abs, c))))) {
    const bin = binFrom(s.cwd, dir, ["eslint/bin/eslint.js"]);
    if (!bin) notes.push(`ESLint (${label(dir)}): not installed in node_modules, so it was not run.`);
    // «./» قبل المسار: اسم يبدأ بشرطة ما ينقرأ كخيار
    else lintJobs.push({ dir, files: own, args: [bin, ...own.map((f) => `./${slash(path.relative(dir || ".", f))}`)] });
  }
  if (!tsJobs.length && !lintJobs.length) return fail([...notes, "Nothing to run for these files: no tsconfig.json or ESLint setup that is ready to use. Use run_checks instead."].join("\n"));
  if (tsJobs.length + lintJobs.length > MAX_PACKAGES) return fail(`These files are in too many packages (${tsJobs.length + lintJobs.length} runs). Pass fewer files, or use run_checks.`);
  const denied = (await approve(s, tsJobs, TYPES, "Type check for the files the agent changed", ask, signal)) ?? (await approve(s, lintJobs, LINT, "ESLint for the files the agent changed", ask, signal));
  if (denied) return denied;

  const out: string[] = [];
  let bad = false;
  // ملف في أكثر من مشروع (app وnode): يكفي يكون في واحد منها
  const seen = new Set<string>();
  const missing = new Set<string>();
  for (const job of tsJobs) {
    const r = await run(s, job, signal, { maxOutput: TSC_OUTPUT_CHARS });
    const name = `Types (${label(job.dir)}${job.args.at(-1) === "tsconfig.json" ? "" : `, ${job.args.at(-1)}`})`;
    if (r.kind !== "done") {
      bad = true;
      out.push(`${name}: ${problem(r)}.`);
      continue;
    }
    const t = parseTsc(r.output);
    const inFile = new Set(job.files.map((f) => key(path.join(s.cwd, f))));
    for (const f of job.files) (t.listed.has(key(path.join(s.cwd, f))) ? seen : missing).add(f);
    // المسارات في الأخطاء نسبية من مجلد المشروع؛ نرجعها من مجلد الجلسة مثل ما كتبها الوكيل
    const from = (e: TsError) => ({ abs: key(path.resolve(s.cwd, job.dir, e.file)), text: slash(path.join(job.dir, e.file)) + e.text.slice(e.file.length) });
    const errors = t.errors.map(from);
    const mine = errors.filter((e) => inFile.has(e.abs));
    const others = errors.filter((e) => !inFile.has(e.abs));
    if (errors.length || t.general.length || r.code !== 0) bad = true;
    if (!errors.length && !t.general.length && r.code !== 0) out.push(`${name}: failed (exit ${r.code}).\n${tail(r.output)}`);
    else out.push(`${name}: ${mine.length} error(s) in these files, ${others.length} in other files.`);
    out.push(...t.general, ...mine.slice(0, MAX_ERRORS).map((e) => e.text));
    if (mine.length > MAX_ERRORS) out.push(`… and ${mine.length - MAX_ERRORS} more in these files.`);
    if (others.length) out.push("In other files:", ...others.slice(0, MAX_OTHER_ERRORS).map((e) => e.text));
    if (others.length > MAX_OTHER_ERRORS) out.push(`… and ${others.length - MAX_OTHER_ERRORS} more in other files.`);
  }
  const skipped = [...missing].filter((f) => !seen.has(f));
  if (skipped.length) notes.push(`Not included by their tsconfig, so their types were not checked: ${skipped.join(", ")}`);
  for (const job of lintJobs) {
    const r = await run(s, job, signal);
    const name = `ESLint (${label(job.dir)})`;
    if (r.kind !== "done") out.push(`${name}: ${problem(r)}.`);
    else if (r.code === 0) out.push(`${name}: no errors.${r.output.trim() ? `\n${tail(r.output.trim())}` : ""}`);
    else out.push(`${name}: ${r.code === 1 ? "found problems" : `could not run (exit ${r.code})`}.\n${tail(r.output.trim())}`);
    if (r.kind !== "done" || r.code !== 0) bad = true;
  }
  return ok([bad ? "Problems found." : "No errors.", ...out, ...notes].join("\n"));
}

// ------------------------------------------------------------------ affected_tests

interface Pkg {
  dir: string;
  name?: string;
  deps: Set<string>;
  runner: "vitest" | "jest" | null;
}

function readPkg(cwd: string, dir: string): Pkg | null {
  try {
    const j = JSON.parse(readFileSync(path.join(cwd, dir, "package.json"), "utf8")) as Record<string, unknown>;
    const names = (k: string) => Object.keys((j[k] ?? {}) as object);
    const deps = new Set(["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].flatMap(names));
    const scripts = Object.values((j.scripts ?? {}) as Record<string, unknown>).join("\n");
    const uses = (tool: string) => deps.has(tool) || new RegExp(`\\b${tool}\\b`).test(scripts);
    return { dir, ...(typeof j.name === "string" ? { name: j.name } : {}), deps, runner: uses("vitest") ? "vitest" : uses("jest") ? "jest" : null };
  } catch {
    return null;
  }
}

async function packages(cwd: string): Promise<Pkg[]> {
  const r = await git(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "package.json", "*/package.json"], { cwd, allowFail: true, timeoutMs: 30_000 });
  const found = r.code === 0 ? r.stdout.toString("utf8").split("\0").filter(Boolean) : ["package.json"];
  return found.slice(0, 500).flatMap((f) => readPkg(cwd, slash(path.dirname(f)).replace(/^\.$/, "")) ?? []);
}

/** حزم الملفات، وكل حزمة تعتمد عليها مباشرة أو عن طريق غيرها */
export function affectedPackages(all: readonly Pkg[], own: readonly Pkg[]): Pkg[] {
  const out = [...own];
  for (let i = 0; i < out.length; i++) {
    const name = out[i]!.name;
    if (name) out.push(...all.filter((p) => p.deps.has(name) && !out.some((o) => o.dir === p.dir)));
  }
  return out;
}

async function affectedTests(s: Session, all: string[], ask: Ask, signal: AbortSignal): Promise<Reply> {
  const files = all.filter((f) => CODE.test(f) && !CONFIG.test(f));
  const notes: string[] = [];
  const configs = all.filter((f) => CONFIG.test(f));
  if (configs.length) notes.push(`These can affect every test, so use run_checks for them: ${configs.join(", ")}`);
  if (!files.length) return fail([...notes, "None of these are JavaScript or TypeScript source files. Use run_checks instead."].join("\n"));
  const known = await packages(s.cwd);
  const pkgAt = (dir: string) => known.find((p) => p.dir === dir) ?? readPkg(s.cwd, dir);
  const own = new Map<string, Pkg>();
  for (const f of files) {
    const p = upFrom(s.cwd, f).map(pkgAt).find((x) => x);
    if (p) own.set(p.dir, p);
  }
  const jobs = new Map<string, Job>();
  for (const p of affectedPackages(known, [...own.values()])) {
    // حزمة بدون أداة اختبار: ممكن اختباراتها تنشغل من الحزمة الأعلى
    const runner = upFrom(s.cwd, p.dir ? `${p.dir}/x` : "x").map(pkgAt).find((x) => x?.runner);
    if (!runner?.runner || jobs.has(runner.dir)) continue;
    const bin = binFrom(s.cwd, runner.dir, runner.runner === "vitest" ? ["vitest/vitest.mjs"] : ["jest/bin/jest.js"]);
    if (!bin) {
      notes.push(`Tests (${label(runner.dir)}): ${runner.runner} is not installed in node_modules, so they were not run.`);
      continue;
    }
    const rel = files.map((f) => slash(path.relative(runner.dir || ".", f))).map((f) => (f.startsWith("../") ? f : `./${f}`));
    jobs.set(runner.dir, { dir: runner.dir, args: runner.runner === "vitest" ? [bin, "related", "--run", "--passWithNoTests", ...rel] : [bin, "--passWithNoTests", "--findRelatedTests", ...rel] });
  }
  if (!jobs.size) return fail([...notes, "No Vitest or Jest setup that is ready to use covers these files. Use run_checks instead."].join("\n"));
  if (jobs.size > MAX_PACKAGES) return fail(`These files affect ${jobs.size} packages. Use run_checks instead.`);
  const denied = await approve(s, [...jobs.values()], TESTS, "Tests for the files the agent changed", ask, signal);
  if (denied) return denied;

  const out: string[] = [];
  let failed = false;
  let late = false;
  let ran = false;
  const deadline = Date.now() + affectedLimit.ms;
  for (const job of jobs.values()) {
    const left = deadline - Date.now();
    const r: ProcResult = left > 0 ? await run(s, job, signal, { timeoutMs: left }) : { kind: "timeout", output: "" };
    const name = `Tests (${label(job.dir)})`;
    if (r.kind === "timeout") {
      late = true;
      out.push(`${name}: not finished within the ${Math.round(affectedLimit.ms / 60_000)}-minute limit.`);
      continue;
    }
    if (r.kind !== "done") {
      failed = true;
      out.push(`${name}: ${problem(r)}.`);
      continue;
    }
    if (r.code === 0 && /No test files found|No tests found/i.test(r.output)) {
      out.push(`${name}: no tests import these files.`);
      continue;
    }
    ran = true;
    const summary = [...r.output.matchAll(/^\s*(Tests:?\s+.*\d+ .*)$/gm)].at(-1)?.[1]?.replace(/\s+/g, " ");
    out.push(`${name}: ${r.code === 0 ? "pass" : `FAIL (exit ${r.code})`}${summary ? `. ${summary}` : ""}`);
    if (r.code !== 0) {
      failed = true;
      out.push(tail(r.output.trim()));
    }
  }
  if (late) notes.push("Too many tests depend on these files for a quick run. Use run_checks instead.");
  return ok([failed ? "Affected tests failed." : late ? "Affected tests did not finish." : ran ? "Affected tests passed." : "No affected tests found.", ...out, ...notes].join("\n"));
}
