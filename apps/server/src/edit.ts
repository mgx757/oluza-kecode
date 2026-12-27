import { readFile } from "node:fs/promises";
import path from "node:path";
import { applyPatch, parsePatch } from "diff";
import type { EDIT_TOOLS, EditFile, PendingEdit } from "@seework/shared";
import type { EditProposal } from "./engines/types.js";

/**
 * يحوّل المسار إلى مسار نسبي داخل مجلد المشروع، ويرفض أي مسار خارجه.
 * منطق مشترك بين كل المحرّكات.
 */
export function resolveInProject(cwd: string, file: string): { abs: string; rel: string } {
  const abs = path.resolve(cwd, file);
  const rel = path.relative(cwd, abs);
  // نمنع عرض أو تعديل ملفات خارج مجلد المشروع
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("المسار خارج مجلد المشروع");
  return { abs, rel };
}

/** نحسب الملف قبل وبعد التعديل حتى تعرضه الواجهة كـ diff (أدوات التعديل بصيغة Claude) */
export async function buildEdit(
  cwd: string,
  id: string,
  tool: (typeof EDIT_TOOLS)[number],
  input: Record<string, unknown>,
): Promise<PendingEdit> {
  const { abs, rel } = resolveInProject(cwd, String(input.file_path ?? ""));
  const before = await readFile(abs, "utf8").catch(() => "");
  let after = before;

  if (tool === "Write") {
    after = String(input.content ?? "");
  } else {
    const edits =
      tool === "MultiEdit"
        ? (input.edits as Array<Record<string, unknown>>)
        : [input];
    for (const e of edits) {
      const oldStr = String(e.old_string ?? "");
      const newStr = String(e.new_string ?? "");
      if (oldStr && !after.includes(oldStr)) throw new Error("النص المراد استبداله غير موجود في الملف");
      // نفس قاعدة الأداة: بدون replace_all لازم يكون النص فريداً، وإلا الـ diff يختلف عن التعديل الفعلي
      if (oldStr && !e.replace_all && after.split(oldStr).length > 2) throw new Error("النص المراد استبداله يتكرر أكثر من مرة");
      after = e.replace_all ? after.split(oldStr).join(newStr) : after.replace(oldStr, () => newStr);
    }
  }
  return { id, tool, filePath: rel, before, after };
}

/**
 * يطبّق unified diff على المحتوى الحالي بدون أي تساهل (fuzz)، ويرجع null لو ما انطبق:
 * الأفضل نعرض التغيير خاماً من إننا نعرض نتيجة تقريبية تختلف عن اللي بيصير فعلاً.
 * لو الملف بنهايات CRLF والـ diff بنهايات LF (أو العكس) نوحّدها ثم نرجّع نهايات الملف الأصلية.
 */
export function applyUnifiedDiff(before: string, diff: string): string | null {
  const attempt = (src: string, patch: string): string | null => {
    try {
      // نص بدون أي hunk يُقرأ كـ patch فاضي ويرجّع الملف كما هو؛ نعتبره ما انطبق حتى ما نعرض "بدون تغيير" لتغيير ما فهمناه
      const parsed = parsePatch(patch);
      if (parsed.length !== 1 || !parsed[0].hunks.length) return null;
      const out = applyPatch(src, parsed[0]);
      return out === false ? null : out;
    } catch {
      // diff تالف أو عدد الأسطر في الـ hunk ما يطابق
      return null;
    }
  };
  const direct = attempt(before, diff);
  if (direct !== null) return direct;
  const crlf = before.includes("\r\n");
  const lf = (t: string) => t.replace(/\r\n/g, "\n");
  const out = attempt(lf(before), lf(diff));
  if (out === null) return null;
  return crlf ? out.replace(/\r?\n/g, "\r\n") : out;
}

/** يبني ملفاً واحداً من تغيير مقترح؛ المحتوى الحالي نقرأه بأنفسنا لا من المحرّك، ويرمي إذا المسار (أو مسار النقل) خارج المشروع */
async function buildEditFile(cwd: string, p: EditProposal): Promise<EditFile> {
  const { abs, rel } = resolveInProject(cwd, p.filePath);
  const movePath = p.movePath ? resolveInProject(cwd, p.movePath).rel : undefined;
  const current = await readFile(abs, "utf8").catch(() => null);
  const before = current ?? "";
  const extra = movePath && movePath !== rel ? { movePath } : {};
  if (p.change === "delete") return { tool: "Delete", filePath: rel, before, after: "", ...extra };
  if (p.change === "content") return { tool: current === null ? "Write" : "Edit", filePath: rel, before, after: p.after, ...extra };
  const after = current === null ? null : applyUnifiedDiff(before, p.diff);
  // ما انطبق: نعرضه خاماً ونترك القرار للمستخدم
  if (after === null) return { tool: "Edit", filePath: rel, before: "", after: "", raw: p.diff, ...extra };
  return { tool: "Edit", filePath: rel, before, after, ...extra };
}

/**
 * طلب تعديل بملف أو أكثر (Codex يطلبها كوحدة): الملف الأول هو الأساس والباقي في more.
 * أي ملف خارج مجلد المشروع يرمي، فيُرفض الطلب كاملاً.
 */
export async function buildEditFromProposals(cwd: string, id: string, proposals: EditProposal[]): Promise<PendingEdit> {
  if (!proposals.length) throw new Error("طلب تعديل بدون ملفات");
  const files = await Promise.all(proposals.map((p) => buildEditFile(cwd, p)));
  const [first, ...more] = files;
  return { id, ...first, ...(more.length ? { more } : {}) };
}
