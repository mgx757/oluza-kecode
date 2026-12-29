import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { autoApprove, EDIT_TOOLS, requestPath, SHELL_TOOLS, type ApprovalMode, type AutoApprovalRequest } from "@seework/shared";
import { isGuardedFile } from "./guardedFiles.js";

function localPath(root: string, relative: string): boolean {
  let current = root;
  for (const part of relative.split(path.sep).filter(Boolean)) {
    // Links, alternate streams, and protected paths require a manual decision.
    if (/^(?:\.\.|\.git|\.env(?:\..*)?)$/i.test(part) || /[:*?"<>|]/.test(part)) return false;
    if (process.platform === "win32" && /[ .]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) return false;
    // الاسم المختصر على ويندوز (GIT~1 = .git، PACKAG~1.JSO = package.json) يخفي الاسم الحقيقي عن الفحص
    if (process.platform === "win32" && /~\d/.test(part)) return false;
    current = path.join(current, part);
    try {
      const entry = lstatSync(current);
      if (!entry.isDirectory() && (!entry.isFile() || entry.nlink !== 1)) return false;
    } catch (error) {
      // A new path may be created under a checked directory.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
    }
  }
  return true;
}

const isEdit = (r: AutoApprovalRequest) => r.kind === "edit" || (EDIT_TOOLS as readonly string[]).includes(r.tool);

/**
 * The shared rules classify the operation. The server checks its local paths before granting it.
 * ownFolder = المجلد حق المحادثة نفسها (نسختها أو مجلدها المؤقت). في مجلد المشروع نفسه كل تعديل يسأل في الوصول الجزئي
 */
export function canAutoApprove(mode: ApprovalMode, request: AutoApprovalRequest, cwd: string, ownFolder: boolean): boolean {
  if (!autoApprove(mode, request, cwd)) return false;
  if (mode !== "full" && !ownFolder && isEdit(request)) return false;
  // الوصول الكامل ما يقيّد المسارات (اختيار المستخدم الصريح)
  return mode === "full" || (!editsGuardedFile(request, cwd) && insideProject(request, cwd));
}

/** تعديل على ملف يقرر وش ينشغّل لاحقاً (package.json، hooks، إعدادات الوكلاء…): يسأل في الوصول الجزئي */
function editsGuardedFile(request: AutoApprovalRequest, cwd: string): boolean {
  const targets = request.kind === "edit" ? request.files.map((f) => f.filePath) : (EDIT_TOOLS as readonly string[]).includes(request.tool) ? [requestPath(request)] : [];
  return targets.some((t) => !!t && isGuardedFile(path.relative(cwd, path.resolve(cwd, t))));
}

/** كل مسارات الطلب ومجلد التنفيذ داخل المشروع، بدون روابط أو ملفات محمية */
export function insideProject(request: AutoApprovalRequest, cwd: string): boolean {
  if (request.kind === "tool") {
    // Claude ما يرسل مجلد التنفيذ، ويرجع الطرفية لمجلد المشروع لو طلعت منه.
    // مجلد صريح لازم يكون مطلقاً (التحقق من أنه داخل المجلد تحت).
    const reportedCwd = request.input.cwd;
    if ((SHELL_TOOLS as readonly string[]).includes(request.tool) && reportedCwd !== undefined &&
        !(typeof reportedCwd === "string" && path.isAbsolute(reportedCwd))) return false;
    // Search patterns must stay relative to the tool's checked search directory.
    const patterns = [request.tool === "Glob" ? request.input.pattern : undefined, request.input.glob];
    if (patterns.some((pattern) => typeof pattern === "string" && /(^[~/\\]|[\\:\u0000]|\.\.)/.test(pattern))) return false;
  }
  const targets = request.kind === "edit" ? request.files.map((file) => file.filePath) : [
    requestPath(request),
    typeof request.input.cwd === "string" ? request.input.cwd : null,
  ];
  try {
    const root = realpathSync.native(cwd);
    return targets.every((target) => {
      if (target === null) return true;
      const relative = path.relative(cwd, path.resolve(cwd, target));
      return !path.isAbsolute(relative) && localPath(root, relative);
    });
  } catch {
    return false;
  }
}
