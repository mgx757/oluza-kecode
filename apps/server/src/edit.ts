import { readFile } from "node:fs/promises";
import path from "node:path";
import type { PendingEdit } from "@kecode/shared";

/**
 * نحسب الملف قبل وبعد التعديل حتى تعرضه الواجهة كـ diff.
 * منطق مشترك بين كل المحرّكات: يرفض أي مسار خارج مجلد المشروع.
 */
export async function buildEdit(
  cwd: string,
  id: string,
  tool: PendingEdit["tool"],
  input: Record<string, unknown>,
): Promise<PendingEdit> {
  const filePath = path.resolve(cwd, String(input.file_path ?? ""));
  const rel = path.relative(cwd, filePath);
  // نمنع عرض أو تعديل ملفات خارج مجلد المشروع
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("المسار خارج مجلد المشروع");
  const before = await readFile(filePath, "utf8").catch(() => "");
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
