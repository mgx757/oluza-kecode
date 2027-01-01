import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isSensitivePath } from "@seework/shared";
import { git } from "../git.js";
import { cleanOutput } from "../install.js";
import { clip, getLogger, redactSecrets } from "../log.js";
import { killProcessTree, trackProcess } from "../procs.js";
import { withVars } from "../projectSecrets.js";
import { setupShell, terminalEnv } from "../terminal.js";
import { keepImage, MAX_IMAGE_BYTES, type StoredImage } from "./huomImages.js";
import type { ApprovalRequest, EngineHost, EngineStartOptions, SeeWorkToolSpec } from "./types.js";

/**
 * أدوات البرمجة لمحرّك HUOM: قراءة وبحث وتعديل وأوامر.
 *
 * المحرّك ما يقرر شي عن الصلاحيات: كل تعديل وكل أمر يمر على host.requestApproval قبل ما يصير، والجلسة تطبّق وضع الموافقات
 * وسياسة المشروع ووضع التخطيط مثل أي محرّك ثاني. اللي يشتغل بدون سؤال هنا بس: قراءة ملف عادي داخل مجلد الجلسة أو مرفقاتها.
 */

export interface ToolOutcome {
  text: string;
  isError: boolean;
  images?: StoredImage[];
}
const ok = (text: string): ToolOutcome => ({ text, isError: false });
const fail = (text: string): ToolOutcome => ({ text, isError: true });

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_READ_LINES = 800;
const MAX_LINE = 2000;
const MAX_HITS = 100;
const MAX_FOUND = 200;
const GIT_MS = 30_000;
const COMMAND_SEC = { normal: 120, max: 600 };
const KEEP_OUTPUT = 400_000;

const PATH = "Path relative to the project folder.";
export const READ_TOOLS: readonly SeeWorkToolSpec[] = [
  {
    name: "read_file",
    description: `Read a text file. Each line comes as its number, a tab, then the text. Up to ${MAX_READ_LINES} lines at a time; use from_line for the rest. Read a file before you edit it.`,
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: PATH }, from_line: { type: "integer", description: "First line to show (default 1)." }, lines: { type: "integer", description: "How many lines to show." } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "find_files",
    description: "List project files by name, such as src/**/*.ts or *.json. Ignored files (node_modules, build output) are left out.",
    inputSchema: { type: "object", properties: { pattern: { type: "string", description: "* matches inside one folder, ** across folders. A pattern without / matches the file name anywhere." } }, required: ["pattern"], additionalProperties: false },
  },
  {
    name: "search",
    description: "Find text in the project's files. Returns file:line:text. Use it to find where something is defined or used.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "The text to find, on one line." },
        regex: { type: "boolean", description: "Treat query as an extended regular expression (default: exact text)." },
        ignore_case: { type: "boolean", description: "Ignore upper and lower case." },
        path: { type: "string", description: "Optional: a file or folder to stay inside." },
        files: { type: "string", description: "Optional: only files matching this pattern, such as *.ts." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
];
/** لنموذج يرى الصور بس */
export const VIEW_TOOL: SeeWorkToolSpec = {
  name: "view_image",
  description: "Look at an image file in the project: png, jpeg, gif or webp. Use it for screenshots, designs and pictures.",
  inputSchema: { type: "object", properties: { path: { type: "string", description: PATH } }, required: ["path"], additionalProperties: false },
};
export const WRITE_TOOLS: readonly SeeWorkToolSpec[] = [
  {
    name: "edit_file",
    description: "Replace text in an existing file. old_text must be copied exactly from the file, without the line numbers, and must appear only once: include a few lines around it if needed. Make one call for each separate change.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: PATH },
        old_text: { type: "string", description: "The exact text to replace." },
        new_text: { type: "string", description: "The text to put in its place. Empty deletes it." },
        all: { type: "boolean", description: "Replace every occurrence." },
      },
      required: ["path", "old_text", "new_text"],
      additionalProperties: false,
    },
  },
  {
    name: "write_file",
    description: "Create a file, or replace a whole file. For a change inside an existing file use edit_file.",
    inputSchema: { type: "object", properties: { path: { type: "string", description: PATH }, content: { type: "string", description: "The whole content of the file." } }, required: ["path", "content"], additionalProperties: false },
  },
  {
    name: "run_command",
    description: [
      `Run a command in the project folder with ${process.platform === "win32" ? "PowerShell" : "sh"} and wait for it to end. Each call starts in the project folder again.`,
      "Use it for tests, builds and git, not to read or edit files. It can't answer prompts. For a server or anything that keeps running use proc_start.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "The command." },
        why: { type: "string", description: "A few words for the user about what it does." },
        timeout_sec: { type: "integer", description: `Stop it after this many seconds (default ${COMMAND_SEC.normal}, up to ${COMMAND_SEC.max}).` },
      },
      required: ["command"],
      additionalProperties: false,
    },
  },
];

/** الاسم اللي تعرفه الواجهة لكل أداة (أيقونة السطر ونصه) */
const SHOWN: Record<string, string> = { read_file: "Read", view_image: "Read", find_files: "Glob", search: "Grep", edit_file: "Edit", write_file: "Write", run_command: process.platform === "win32" ? "PowerShell" : "Bash" };
export const isCodingTool = (name: string) => name in SHOWN;

const inside = (root: string, abs: string) => {
  const rel = path.relative(root, abs);
  return !path.isAbsolute(rel) && rel.split(path.sep)[0] !== "..";
};
/** المسار الحقيقي؛ ملف جديد = أقرب مجلد موجود فوقه */
function real(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    const up = path.dirname(p);
    return up === p ? p : path.join(real(up), path.basename(p));
  }
}
const slash = (p: string) => p.replaceAll("\\", "/");
const str = (v: unknown) => (typeof v === "string" ? v : "");
const int = (v: unknown, otherwise: number, min: number, max: number) => {
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : otherwise;
};

const MAX_BRACES = 64;
/** {a,b} ← كل الأشكال، بحد */
function braces(p: string): string[] {
  let out = [p];
  for (;;) {
    const next: string[] = [];
    let found = false;
    for (const x of out) {
      const m = /\{([^{}]*)\}/.exec(x);
      if (!m) next.push(x);
      else {
        found = true;
        for (const o of m[1]!.split(",")) next.push(x.slice(0, m.index) + o + x.slice(m.index + m[0].length));
      }
    }
    // القص بصمت يخفي ملفات مطابقة
    if (next.length > MAX_BRACES) throw new Error(`Too many {a,b} choices in the pattern (the limit is ${MAX_BRACES}). Use a simpler pattern.`);
    out = next;
    if (!found) break;
  }
  return out;
}
/** * و? داخل اسم واحد. رجعة وحدة لآخر نجمة، فالوقت محدود مهما كثرت النجوم */
function segment(p: string, f: string): boolean {
  let i = 0, k = 0, star = -1, mark = 0;
  while (k < f.length) {
    if (i < p.length && (p[i] === "?" || (p[i] === f[k] && p[i] !== "*"))) i++, k++;
    else if (p[i] === "*") (star = i++), (mark = k);
    else if (star >= 0) (i = star + 1), (k = ++mark);
    else return false;
  }
  while (p[i] === "*") i++;
  return i === p.length;
}
/** نمط أسماء ملفات: * داخل المجلد، و** عبر المجلدات، و? و{a,b}. بدون / يطابق اسم الملف في أي مكان */
export function globMatcher(pattern: string): (file: string) => boolean {
  const fold = (x: string) => (process.platform === "linux" ? x : x.toLowerCase());
  const clean = fold(slash(pattern.trim()).replace(/^\.\//, ""));
  const all = braces(clean).map((p) => (p.includes("/") ? p : `**/${p}`).split("/").filter((x, i, a) => !(x === "**" && a[i - 1] === "**")));
  return (file) => {
    const parts = fold(slash(file)).split("/");
    return all.some((p) => {
      // ok[k] = النمط لحد هنا يطابق أول k أجزاء
      let ok = [true, ...parts.map(() => false)];
      for (const seg of p) {
        const next = ok.map(() => false);
        if (seg === "**") for (let k = 0, on = false; k < ok.length; k++) next[k] = on ||= ok[k]!;
        else for (let k = 1; k < ok.length; k++) next[k] = ok[k - 1]! && segment(seg, parts[k - 1]!);
        ok = next;
      }
      return ok[parts.length]!;
    });
  };
}

/** نص ملف UTF-8؛ null = ثنائي أو بترميز ثاني، فما نعرضه ولا نكتب فوقه */
function decode(raw: Buffer): string | null {
  if (raw.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
  } catch {
    return null;
  }
}

/** النماذج تنسخ أرقام الأسطر من read_file، أو تنسى مسافة آخر السطر */
const withoutNumbers = (t: string) => (t.split("\n").every((l) => /^\d+\t/.test(l) || l === "") && /^\d+\t/.test(t) ? t.replace(/^\d+\t/gm, "") : null);

export type Replaced = { text: string } | { error: string };
export function replaceText(text: string, oldText: string, newText: string, all: boolean): Replaced {
  // ملف ويندوز كامل: نطابق بنهايات LF ونرجّعها. نهايات مخلوطة: نطابق كما هي، فما نغيّر أسطر ما طلبها أحد
  const crlf = text.includes("\r\n") && !/(^|[^\r])\n/.test(text);
  const lf = (s: string) => s.replaceAll("\r\n", "\n");
  const src = crlf ? lf(text) : text;
  const mixed = !crlf && text.includes("\r\n");
  const back = (s: string): Replaced => ({ text: crlf ? s.replaceAll("\n", "\r\n") : s });
  const tries: [string, string][] = [[mixed ? oldText : lf(oldText), mixed ? newText : lf(newText)]];
  const bare = withoutNumbers(tries[0]![0]);
  if (bare) tries.push([bare, withoutNumbers(tries[0]![1]) ?? tries[0]![1]]);
  for (const [from, to] of tries) {
    const parts = src.split(from);
    if (parts.length === 1) continue;
    if (parts.length > 2 && !all) return { error: `old_text appears ${parts.length - 1} times (lines ${lineNumbers(parts, from)}). Include more lines around it, or set all to true.` };
    return back(parts.join(to));
  }
  // نفس الأسطر مع فرق مسافات آخر السطر بس
  const lines = src.split("\n"), want = tries.at(-1)![0].replace(/\n$/, "").split("\n").map((l) => l.trimEnd());
  if (want.some(Boolean)) {
    const at: number[] = [];
    for (let i = 0; i + want.length <= lines.length; i++) if (want.every((w, k) => lines[i + k]!.trimEnd() === w)) at.push(i);
    if (at.length === 1) return back([...lines.slice(0, at[0]!), ...tries.at(-1)![1].replace(/\n$/, "").split("\n"), ...lines.slice(at[0]! + want.length)].join("\n"));
  }
  return { error: "old_text is not in the file. Read that part of the file again and copy it exactly, including the spaces at the start of each line." };
}
function lineNumbers(parts: readonly string[], from: string): string {
  const out: number[] = [];
  let line = 1;
  for (const p of parts.slice(0, -1)) {
    line += p.split("\n").length - 1;
    out.push(line);
    line += from.split("\n").length - 1;
  }
  return out.slice(0, 8).join(", ");
}

/** أول المخرجات وآخرها: الخطأ غالباً في واحد منهم */
export function middleOut(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.3), tail = max - head;
  return `${text.slice(0, head)}\n… ${text.length - max} characters left out …\n${text.slice(-tail)}`;
}

export interface CodingContext {
  options: Pick<EngineStartOptions, "cwd" | "uploadsDir" | "askSensitiveReads" | "projectEnv" | "log">;
  host: Pick<EngineHost, "requestApproval" | "onToolUse" | "onToolDone" | "onFileRead">;
}

export class CodingTools {
  /** ملفات شافها الوكيل: كتابة ملف موجود كامل بدون ما يقرأه تمسح شي ما يدري عنه */
  private readonly seen = new Set<string>();

  constructor(private readonly ctx: CodingContext) {}

  private get cwd() {
    return this.ctx.options.cwd;
  }
  /** الوصول الكامل: المستخدم سمح بكل شي، حتى برا المجلد */
  private full() {
    return this.ctx.options.askSensitiveReads?.() === false;
  }
  private rel(abs: string) {
    return inside(this.cwd, abs) ? slash(path.relative(this.cwd, abs)) : abs;
  }

  async call(name: string, args: Record<string, unknown>, callId: string, signal: AbortSignal, maxChars: number): Promise<ToolOutcome> {
    try {
      switch (name) {
        case "read_file": return await this.read(args, callId, signal, maxChars);
        case "view_image": return await this.view(args, signal);
        case "find_files": return await this.find(args);
        case "search": return await this.search(args, maxChars);
        case "edit_file": return await this.edit(args, signal);
        case "write_file": return await this.write(args, signal);
        case "run_command": return await this.command(args, callId, signal, maxChars);
        default: return fail(`There is no tool named "${clip(name, 80)}".`);
      }
    } catch (err) {
      if (signal.aborted) return fail("Stopped by the user.");
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return fail("That file or folder doesn't exist.");
      if (code === "EISDIR") return fail("That is a folder. Use find_files to see what is in it.");
      this.ctx.options.log.warn("فشلت أداة في محرّك HUOM", { err, data: { tool: name } });
      return fail(clip((err as Error).message, 400));
    }
  }

  private show(name: string, summary: string) {
    this.ctx.host.onToolUse(SHOWN[name]!, clip(summary, 300));
  }
  private async allowed(req: ApprovalRequest, what: string): Promise<ToolOutcome | { input: Record<string, unknown> }> {
    const d = await this.ctx.host.requestApproval(req);
    if (d.approved) return { input: d.input };
    return fail(`The user did not allow ${what}${d.reason ? `: ${clip(d.reason, 1000)}` : "."} Don't try to do the same thing another way.`);
  }

  // ------------------------------------------------------------------ القراءة

  /** المسار الحقيقي اللي ينقرأ، أو سبب الرفض. برا المجلد، أو رابط يطلع منه، أو ملف أسرار = بطاقة للمستخدم */
  private async mayRead(abs: string, signal: AbortSignal): Promise<ToolOutcome | string> {
    const roots = [this.cwd, this.ctx.options.uploadsDir];
    // نص المسار أول: مسار شبكة (\\server) ما نلمسه قبل الموافقة، فحتى السؤال عنه يتصل بالخادم
    const home = roots.find((r) => inside(r, abs));
    let target = abs;
    if (home) {
      target = real(abs);
      const secret = isSensitivePath(abs) || isSensitivePath(target);
      if (inside(real(home), target) && (!secret || home !== this.cwd)) return target;
    }
    if (this.full()) return target;
    const d = await this.allowed({ kind: "tool", tool: "Read", input: { file_path: target }, signal }, "reading this file");
    // نقرأ نفس المسار اللي وافق عليه: رابط يتغيّر بعد البطاقة ما ينتبع
    return "input" in d ? target : d;
  }

  private async read(a: Record<string, unknown>, callId: string, signal: AbortSignal, maxChars: number): Promise<ToolOutcome> {
    if (!str(a.path)) return fail("path is required.");
    const abs = path.resolve(this.cwd, str(a.path));
    this.show("read_file", this.rel(abs));
    const file = await this.mayRead(abs, signal);
    if (typeof file !== "string") return file;
    const info = statSync(file);
    if (info.isDirectory()) return fail("That is a folder. Use find_files to see what is in it.");
    // أنبوب أو جهاز: قراءته تعلّق الخادم كله
    if (!info.isFile()) return fail("That is not a regular file.");
    if (info.size > MAX_FILE_BYTES) return fail(`The file is too large to read (${Math.round(info.size / 1024)} KB). Use search to find the part you need.`);
    const body = decode(readFileSync(file));
    if (body === null) return fail("This is not a UTF-8 text file. If it is an image and you have view_image, use that.");
    this.seen.add(abs);
    if (!body) return ok("(the file is empty)");
    const rows = body.replaceAll("\r\n", "\n").replace(/^\uFEFF/, "").split("\n");
    if (rows.at(-1) === "") rows.pop();
    const from = int(a.from_line, 1, 1, Number.MAX_SAFE_INTEGER);
    if (from > rows.length) return fail(`The file has ${rows.length} line(s).`);
    const count = int(a.lines, MAX_READ_LINES, 1, MAX_READ_LINES);
    let out = "";
    let line = from;
    for (; line <= rows.length && line < from + count; line++) {
      const next = `${line}\t${clip(rows[line - 1]!, MAX_LINE)}\n`;
      if (out && out.length + next.length > maxChars) break;
      out += next;
    }
    if (from === 1 && line > rows.length) this.ctx.host.onFileRead?.(callId, abs);
    this.ctx.host.onToolDone(callId);
    return ok(line <= rows.length ? `${out}… ${rows.length - line + 1} more line(s). Read on with from_line ${line}.` : out);
  }

  private async view(a: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutcome> {
    if (!str(a.path)) return fail("path is required.");
    const abs = path.resolve(this.cwd, str(a.path));
    this.show("view_image", this.rel(abs));
    const file = await this.mayRead(abs, signal);
    if (typeof file !== "string") return file;
    const info = statSync(file);
    if (!info.isFile()) return fail("That is not a regular file.");
    if (info.size > MAX_IMAGE_BYTES) return fail("The image is too large (the limit is 10 MB).");
    const image = keepImage(this.ctx.options.uploadsDir, readFileSync(file));
    return image ? { ...ok("The image is attached below."), images: [image] } : fail("This is not a png, jpeg, gif or webp image.");
  }

  // ------------------------------------------------------------------ البحث

  private async files(): Promise<string[]> {
    const r = await git(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "."], { cwd: this.cwd, allowFail: true, timeoutMs: GIT_MS });
    // مجلد بدون git (محادثة سريعة): نفس القواعد على كل الملفات
    const out = r.code === 0 && r.stdout.length ? r : await git(["grep", "--no-index", "--exclude-standard", "-z", "-l", "-e", "", "--", "."], { cwd: this.cwd, allowFail: true, timeoutMs: GIT_MS });
    return [...new Set(out.stdout.toString("utf8").split("\0").filter(Boolean))].sort();
  }

  private async find(a: Record<string, unknown>): Promise<ToolOutcome> {
    const pattern = str(a.pattern).trim();
    if (!pattern || pattern.length > 300) return fail("pattern is required.");
    this.show("find_files", pattern);
    const match = globMatcher(pattern);
    const hits = (await this.files()).filter(match);
    if (!hits.length) return ok("No files match.");
    return ok([...hits.slice(0, MAX_FOUND), ...(hits.length > MAX_FOUND ? [`… ${hits.length - MAX_FOUND} more. Use a narrower pattern.`] : [])].join("\n"));
  }

  private async search(a: Record<string, unknown>, maxChars: number): Promise<ToolOutcome> {
    const query = str(a.query);
    if (!query || query.length > 500 || /[\r\n\0]/.test(query)) return fail("query must be one line of text, up to 500 characters.");
    this.show("search", query);
    const abs = path.resolve(this.cwd, str(a.path) || ".");
    if (!inside(this.cwd, abs) || !inside(real(this.cwd), real(abs))) return fail("search works inside the project folder only.");
    const sub = slash(path.relative(this.cwd, abs)) || ".";
    const only = str(a.files) ? globMatcher(str(a.files).slice(0, 300)) : null;
    // literal-pathspecs: اسم مجلد يبدأ بـ «:(» ما ينقرأ كأمر من git. و-z يعطي الأسماء العربية كما هي
    const args = (repo: boolean) => ["--literal-pathspecs", "grep", ...(repo ? ["--untracked"] : ["--no-index", "--exclude-standard"]), "-z", "-n", "-I", "--no-color", a.regex === true ? "-E" : "-F", ...(a.ignore_case === true ? ["-i"] : []), "-e", query, "--", sub];
    let r = await git(args(true), { cwd: this.cwd, allowFail: true, timeoutMs: GIT_MS });
    if (r.code > 1) r = await git(args(false), { cwd: this.cwd, allowFail: true, timeoutMs: GIT_MS });
    if (r.code > 1) return fail(a.regex === true ? "The search failed. Check that query is a valid regular expression." : "The search failed.");
    let hidden = 0;
    const hits = r.stdout.toString("utf8").split("\n").flatMap((h) => {
      const [file, line, ...rest] = h.split("\0");
      if (!file || !line || (only && !only(file))) return [];
      // ملف أسرار: اسمه بس، ومحتواه بطلب قراءة يوافق عليه المستخدم
      if (isSensitivePath(file)) return hidden++, [];
      return [`${file}:${line}:${clip(rest.join("").trimEnd(), 300)}`];
    });
    const note = hidden ? [`(${hidden} match(es) in files that may hold secrets are not shown.)`] : [];
    if (!hits.length) return ok(["No matches.", ...note].join("\n"));
    return ok([middleOut(hits.slice(0, MAX_HITS).join("\n"), maxChars), ...(hits.length > MAX_HITS ? [`… ${hits.length - MAX_HITS} more match(es). Narrow the search with path or files.`] : []), ...note].join("\n"));
  }

  // ------------------------------------------------------------------ التعديل

  /** المسار للكتابة، أو سبب الرفض. الوصول الكامل يكتب برا المجلد بعد ما تمر الجلسة على الطلب */
  private target(file: string): string | ToolOutcome {
    if (!file) return fail("path is required.");
    const abs = path.resolve(this.cwd, file);
    if (this.full()) return abs;
    if (abs === this.cwd || !inside(this.cwd, abs)) return fail("You can change files inside the project folder only.");
    if (!inside(real(this.cwd), real(abs))) return fail("This path is a link to a place outside the project folder, so it can't be changed.");
    return abs;
  }
  private before(abs: string): Buffer | null {
    try {
      const info = statSync(abs);
      if (!info.isFile() && !info.isDirectory()) throw new Error("That is not a regular file.");
      return readFileSync(abs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  /** يعرض التغيير، ويكتب نفس اللي انعرض بالضبط. الملف تغيّر والبطاقة مفتوحة = ما ينكتب فوقه */
  private async save(abs: string, before: Buffer | null, after: string, signal: AbortSignal): Promise<ToolOutcome> {
    const d = await this.allowed({ kind: "edit", files: [{ filePath: abs, change: "content", after }], signal }, "this change");
    if (!("input" in d)) return d;
    if (signal.aborted) return fail("Stopped by the user.");
    const again = this.target(abs);
    if (typeof again !== "string") return again;
    const now = this.before(abs);
    if (before === null ? now !== null : !now?.equals(before)) return fail("The file changed while the user was deciding. Read it again, then redo your change.");
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, after);
    this.seen.add(abs);
    return ok("");
  }

  private async edit(a: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutcome> {
    const abs = this.target(str(a.path));
    if (typeof abs !== "string") return abs;
    this.show("edit_file", this.rel(abs));
    if (!str(a.old_text)) return fail("old_text is required. To create a file use write_file.");
    if (typeof a.new_text !== "string") return fail("new_text is required.");
    const raw = this.before(abs);
    if (!raw) return fail("That file doesn't exist. To create it use write_file.");
    const text = raw.length <= MAX_FILE_BYTES ? decode(raw) : null;
    if (text === null) return fail("This file is not UTF-8 text, or it is too large to edit.");
    const r = replaceText(text, str(a.old_text), a.new_text, a.all === true);
    if ("error" in r) return fail(r.error);
    if (r.text === text) return fail("The new text is the same as the old text, so nothing changed.");
    const done = await this.save(abs, raw, r.text, signal);
    return done.isError ? done : ok(`Changed ${this.rel(abs)}.`);
  }

  private async write(a: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutcome> {
    const abs = this.target(str(a.path));
    if (typeof abs !== "string") return abs;
    this.show("write_file", this.rel(abs));
    if (typeof a.content !== "string") return fail("content is required.");
    const raw = this.before(abs);
    if (raw?.length && !this.seen.has(abs)) return fail("This file already exists. Read it first, then change it with edit_file, or write it again if you still want to replace all of it.");
    const done = await this.save(abs, raw, a.content, signal);
    return done.isError ? done : ok(`${raw ? "Replaced" : "Created"} ${this.rel(abs)}.`);
  }

  // ------------------------------------------------------------------ الأوامر

  private async command(a: Record<string, unknown>, callId: string, signal: AbortSignal, maxChars: number): Promise<ToolOutcome> {
    const command = str(a.command).trim();
    if (!command) return fail("command is required.");
    const tool = SHOWN.run_command!;
    this.show("run_command", command);
    const d = await this.allowed({ kind: "tool", tool, input: { command, ...(str(a.why) ? { description: clip(str(a.why), 300) } : {}) }, callId, signal }, "this command");
    if (!("input" in d)) {
      this.ctx.host.onToolDone(callId, { failed: true });
      return d;
    }
    const sec = int(a.timeout_sec, COMMAND_SEC.normal, 1, COMMAND_SEC.max);
    const r = await this.spawn(str(d.input.command) || command, sec, signal);
    this.ctx.host.onToolDone(callId, { ...(r.code === null ? {} : { exitCode: r.code }), ...(r.code === 0 ? {} : { failed: true, output: r.out.slice(-8000) }) });
    const out = middleOut(redactSecrets(r.out), maxChars) || "(no output)";
    if (r.why === "stopped") return fail("Stopped by the user.");
    if (r.why === "timeout") return fail(`Stopped after ${sec} seconds.\n${out}`);
    return r.code === 0 ? ok(out) : fail(`Exit code ${r.code ?? "unknown"}.\n${out}`);
  }

  private spawn(command: string, sec: number, signal: AbortSignal): Promise<{ code: number | null; out: string; why?: "timeout" | "stopped" }> {
    if (signal.aborted) return Promise.resolve({ code: null, out: "", why: "stopped" });
    // ويندوز: ‎-Command يرجع 1 لأي فشل، فنمرّر كود آخر برنامج (نفس agentProcs.ts)
    const shell = setupShell(process.platform === "win32" ? `${command}\nif (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }` : command);
    const child = spawn(shell.file, shell.args, {
      cwd: this.cwd,
      env: { ...withVars(terminalEnv(process.env, getLogger().secretValues()), this.ctx.options.projectEnv?.() ?? {}), TERM: "dumb", NO_COLOR: "1", FORCE_COLOR: "0", CI: "1", GIT_TERMINAL_PROMPT: "0" },
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    trackProcess(child, shell.file);
    return new Promise((resolve) => {
      let out = "";
      let why: "timeout" | "stopped" | undefined;
      let settled = false;
      const append = (d: Buffer) => {
        out += d.toString("utf8");
        if (out.length > KEEP_OUTPUT * 2) out = `${out.slice(0, KEEP_OUTPUT / 4)}\n…\n${out.slice(-KEEP_OUTPUT)}`;
      };
      const finish = (code: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        resolve({ code, out: cleanOutput(out).trim(), ...(why ? { why } : {}) });
      };
      const kill = (reason: "timeout" | "stopped") => {
        why ??= reason;
        const pid = child.pid;
        void (pid ? killProcessTree(pid) : Promise.resolve()).catch(() => {}).then(() => setTimeout(() => finish(null), 2000).unref());
      };
      const onAbort = () => kill("stopped");
      const timer = setTimeout(() => kill("timeout"), sec * 1000);
      signal.addEventListener("abort", onAbort, { once: true });
      child.stdout?.on("data", append);
      child.stderr?.on("data", append);
      child.on("error", (err) => {
        out += `\n${err.message}`;
        finish(null);
      });
      child.on("close", (code) => finish(code));
      // الأمر خلص وابن له ماسك الأنبوب (خدمة تركها شغّالة): ما ننتظره
      child.on("exit", (code) => setTimeout(() => finish(code), 1500).unref());
    });
  }
}
