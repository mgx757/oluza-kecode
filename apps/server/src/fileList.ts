import { readdir } from "node:fs/promises";
import path from "node:path";
import { isSensitivePath, MAX_SESSION_FILES } from "@seework/shared";
import { projectFiles } from "./projectMap.js";
import { locateRepo } from "./snapshot.js";

const SKIP = /^(?:\.git|node_modules|\.venv|venv|__pycache__|dist|build|\.next|target)$/i;
const MAX_DEPTH = 8;

/**
 * ملفات مجلد المحادثة لصفحة «الملفات»: من git (بدون المتجاهلة)، ولو مو مستودع نمر على المجلدات نفسها.
 * أسماء بس، وبدون ملفات الأسرار. المحتوى ينقرأ من sessionMedia.ts بفحوصه.
 */
export async function sessionFiles(cwd: string): Promise<{ files: string[]; more: boolean }> {
  const all = (await locateRepo(cwd).catch(() => null)) ? await projectFiles(cwd) : await walk(cwd);
  const files = all.filter((f) => !isSensitivePath(f));
  return { files: files.slice(0, MAX_SESSION_FILES), more: files.length > MAX_SESSION_FILES };
}

async function walk(root: string): Promise<string[]> {
  const out: string[] = [];
  // المجلد نفسه ما ينقرا: خطأ يوصل للمستخدم بدل «فاضي»
  await readdir(root);
  const queue = [{ dir: "", depth: 0 }];
  for (let at = 0; at < queue.length && out.length <= MAX_SESSION_FILES; at++) {
    const { dir, depth } = queue[at]!;
    // الروابط ما تنتبع (isDirectory وisFile يرجعون false لها)، فما نطلع برا المجلد
    for (const e of await readdir(path.join(root, dir), { withFileTypes: true }).catch(() => [])) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory() && depth < MAX_DEPTH && !SKIP.test(e.name)) queue.push({ dir: rel, depth: depth + 1 });
      else if (e.isFile() && !isSensitivePath(rel)) out.push(rel);
    }
  }
  return out.sort();
}
