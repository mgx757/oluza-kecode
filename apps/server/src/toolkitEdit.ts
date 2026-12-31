import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { INSTRUCTION_FILES, type InstructionFile } from "@seework/shared";
import type { ToolkitDraft, ToolkitEditable, ToolkitFile, ToolkitScope } from "@seework/shared";
import { atomicWriteFileSync } from "./atomic.js";
import { sharedClaudeDir } from "./claudeConfig.js";
import { codexDir, listToolkit, readHead } from "./toolkit.js";

/**
 * إنشاء وتعديل المهارات والوكلاء والأوامر من صفحة التخصيص (من الكمبيوتر بس).
 * - الإنشاء ما يكتب فوق ملف موجود.
 * - التعديل لملف طلع في القائمة بس، ويرفض لو تغيّر بعد ما انقرا (hash).
 * - حق المشروع يبقى داخل مجلده، حتى لو فيه روابط لبرا.
 */
const MAX_BYTES = 512 * 1024;
const MAX_DESCRIPTION = 1024;
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/;
const EDITABLE = new Set<string>(["skill", "agent", "command"]);

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");

/** رأس الملف وباقيه؛ lines = null لو ما له رأس */
function split(text: string): { lines: string[] | null; body: string; nl: string } {
  const plain = text.replace(/^\uFEFF/, "");
  const nl = plain.includes("\r\n") ? "\r\n" : "\n";
  const all = plain.split(/\r?\n/);
  if (all[0]?.trim() !== "---") return { lines: null, body: plain, nl };
  const end = all.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l));
  if (end < 0) throw new Error("رأس الملف ناقص، فعدّله من محرّر نصوص.");
  return { lines: all.slice(1, end), body: all.slice(end + 1).join(nl), nl };
}

/** يغيّر المفاتيح المعطاة بس (نص فاضي = يشيل المفتاح)، والباقي يبقى مثل ما هو */
export function setHead(text: string, keys: Record<string, string>, body: string): string {
  const { lines, nl } = split(text);
  const head = [...(lines ?? [])];
  for (const [key, value] of Object.entries(keys)) {
    const line = value ? `${key}: ${/^[A-Za-z][\w.-]*$/.test(value) ? value : JSON.stringify(value)}` : null;
    const at = head.findIndex((l) => new RegExp(`^${key}\\s*:`).test(l));
    if (at < 0) {
      if (line) head.push(line);
      continue;
    }
    // القيمة ممكن تكمل على أسطر مزاحة بعدها
    let end = at + 1;
    while (end < head.length && /^\s+\S/.test(head[end]!)) end++;
    head.splice(at, end - at, ...(line ? [line] : []));
  }
  const rest = body.replace(/\r?\n/g, nl);
  return head.length ? ["---", ...head, "---", rest].join(nl) : rest;
}

function projectRoot(dir: string | undefined): string {
  if (!dir || !path.isAbsolute(dir) || !existsSync(dir) || !statSync(dir).isDirectory()) throw new Error("اختر مشروعاً أولاً.");
  return path.resolve(dir);
}

/** المكان الفعلي (بعد الروابط) داخل المشروع */
function assertInside(root: string, file: string) {
  let p = file;
  while (!existsSync(p)) p = path.dirname(p);
  const rel = path.relative(realpathSync(root), realpathSync(p));
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error("الملف خارج مجلد المشروع، فلا يمكن فتحه من هنا.");
}

function newFile(d: ToolkitDraft): string {
  const claude = d.engine === "claude-code";
  if (!claude && (d.kind === "agent" || (d.kind === "command" && d.scope === "project"))) throw new Error("Codex لا يدعم هذا النوع هنا.");
  let base: string;
  if (d.scope === "project") base = path.join(projectRoot(d.dir), claude ? ".claude" : ".agents");
  else base = claude ? sharedClaudeDir() : codexDir();
  if (d.kind === "skill") return path.join(base, "skills", d.name, "SKILL.md");
  if (d.kind === "agent") return path.join(base, "agents", `${d.name}.md`);
  return path.join(base, claude ? "commands" : "prompts", `${d.name}.md`);
}

/** الملف لازم يكون من القائمة نفسها، فما ينفتح مسار من برا */
function listed(file: string, dir?: string): { kind: ToolkitEditable; scope: ToolkitScope; text: string } {
  const root = dir === undefined ? undefined : projectRoot(dir);
  const item = listToolkit(root).find((i) => i.file === file && EDITABLE.has(i.kind));
  if (!item) throw new Error("الملف لم يعد موجوداً في القائمة.");
  if (item.scope === "project") assertInside(root!, file);
  if (statSync(file).size > MAX_BYTES) throw new Error("الملف كبير، فعدّله من محرّر نصوص.");
  return { kind: item.kind as ToolkitEditable, scope: item.scope, text: readFileSync(file, "utf8") };
}

export function readToolkitFile(file: string, dir?: string): ToolkitFile {
  const { text } = listed(file, dir);
  const h = readHead(text);
  return { file, description: h.description ?? "", model: h.model ?? "", body: split(text).body.replace(/\r\n/g, "\n"), hash: hashOf(text) };
}

export function saveToolkitFile(d: ToolkitDraft): string {
  if (!EDITABLE.has(d.kind)) throw new Error("لا يمكن حفظ هذا النوع من هنا.");
  const description = String(d.description ?? "").replace(/\s+/g, " ").trim();
  const model = String(d.model ?? "").trim();
  const body = String(d.body ?? "");
  if (description.length > MAX_DESCRIPTION) throw new Error("الوصف طويل، اجعله أقل من 1024 حرفاً.");
  if (d.kind !== "command" && !description) throw new Error("اكتب الوصف، لأن المحرّك يعرف منه متى يستخدمه.");
  if (!body.trim()) throw new Error("اكتب التعليمات.");
  if (model && !/^[\w.:/[\]-]{1,100}$/.test(model)) throw new Error("اسم النموذج غير صالح.");
  if (Buffer.byteLength(body) > MAX_BYTES - 8192) throw new Error("التعليمات طويلة جداً.");

  if (d.file !== undefined) {
    const { text } = listed(d.file, d.dir);
    if (hashOf(text) !== d.hash) throw new Error("تغيّر الملف من الخارج بعد أن فتحته. أغلق النافذة وافتحه من جديد.");
    const old = readHead(text);
    const keys: Record<string, string> = {};
    if (description !== (old.description ?? "").replace(/\s+/g, " ").trim()) keys.description = description;
    if (model !== (old.model ?? "")) keys.model = model;
    // الملف الفعلي، عشان لو كان رابط يبقى رابط
    atomicWriteFileSync(realpathSync(d.file), setHead(text, keys, body));
    return d.file;
  }

  if (!NAME.test(d.name) || RESERVED.test(d.name)) throw new Error("يتكون الاسم من حروف إنجليزية صغيرة وأرقام وشرطات فقط، مثل code-reviewer.");
  const file = newFile(d);
  if (d.scope === "project") assertInside(projectRoot(d.dir), file);
  if (existsSync(file) || (d.kind === "skill" && existsSync(path.dirname(file)))) throw new Error("يوجد عنصر بالاسم نفسه. اختر اسماً آخر أو عدّل الموجود.");
  mkdirSync(path.dirname(file), { recursive: true });
  const keys = { ...(d.kind === "command" ? {} : { name: d.name }), description, ...(d.engine === "claude-code" ? { model } : {}) };
  atomicWriteFileSync(file, setHead("", keys, `\n${body.trim()}\n`));
  return file;
}

/** تعليمات المشروع من جذره بس */
export function readInstructions(dir: string): InstructionFile[] {
  const root = projectRoot(dir);
  return INSTRUCTION_FILES.map((name) => {
    const file = path.join(root, name);
    if (!existsSync(file)) return { name, text: "" };
    assertInside(root, file);
    if (!statSync(file).isFile() || statSync(file).size > MAX_BYTES) throw new Error("الملف كبير، فعدّله من محرّر نصوص.");
    const text = readFileSync(file, "utf8");
    return { name, text: text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"), hash: hashOf(text) };
  });
}

/** يرفض لو الملف تغيّر أو انولد بعد ما انقرا، ويحافظ على نهايات أسطره */
export function saveInstructions(dir: string, name: unknown, text: unknown, hash: unknown): void {
  const root = projectRoot(dir);
  if (!(INSTRUCTION_FILES as readonly unknown[]).includes(name)) throw new Error("لا يمكن حفظ هذا النوع من هنا.");
  if (typeof text !== "string" || !text.trim()) throw new Error("اكتب التعليمات.");
  const file = path.join(root, name as string);
  assertInside(root, file);
  const old = existsSync(file) ? readFileSync(file, "utf8") : undefined;
  if ((old === undefined ? undefined : hashOf(old)) !== hash) throw new Error("تغيّر الملف من الخارج بعد أن فتحته. أغلق النافذة وافتحه من جديد.");
  const lf = `${text.replace(/\r\n/g, "\n").trimEnd()}\n`;
  const body = old?.includes("\r\n") ? lf.replace(/\n/g, "\r\n") : lf;
  // الحد على اللي ينكتب فعلاً، وإلا ينحفظ وما ينفتح مرة ثانية
  if (Buffer.byteLength(body) > MAX_BYTES) throw new Error("التعليمات طويلة جداً.");
  atomicWriteFileSync(old === undefined ? file : realpathSync(file), body);
}
