import { readFile } from "node:fs/promises";
import path from "node:path";
import type { PendingEdit } from "@kecode/shared";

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
  tool: PendingEdit["tool"],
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

/** نفس الشي لمحرّكات تعطي محتوى الملف الناتج مباشرة؛ المحتوى الحالي نقرأه بأنفسنا لا من المحرّك */
export async function buildEditFromContent(cwd: string, id: string, file: string, after: string): Promise<PendingEdit> {
  const { abs, rel } = resolveInProject(cwd, file);
  const before = await readFile(abs, "utf8").catch(() => null);
  return { id, tool: before === null ? "Write" : "Edit", filePath: rel, before: before ?? "", after };
}
