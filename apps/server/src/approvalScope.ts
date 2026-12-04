import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { autoApprove, requestPath, SHELL_TOOLS, type ApprovalMode, type AutoApprovalRequest } from "@kecode/shared";

function localPath(root: string, relative: string): boolean {
  let current = root;
  for (const part of relative.split(path.sep).filter(Boolean)) {
    // Links, alternate streams, and protected paths require a manual decision.
    if (/^(?:\.\.|\.git|\.env(?:\..*)?)$/i.test(part) || /[:*?"<>|]/.test(part)) return false;
    if (process.platform === "win32" && /[ .]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) return false;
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

/** The shared rules classify the operation. The server checks its local paths before granting it. */
export function canAutoApprove(mode: ApprovalMode, request: AutoApprovalRequest, cwd: string): boolean {
  if (!autoApprove(mode, request, cwd)) return false;
  if (request.kind === "tool") {
    // An engine can retain a previous shell directory. Without a reported cwd,
    // only commands that report the location itself qualify.
    const cwdIsKnown = typeof request.input.cwd === "string" && path.isAbsolute(request.input.cwd);
    if ((SHELL_TOOLS as readonly string[]).includes(request.tool) && !cwdIsKnown &&
        !/^(?:pwd|get-location)$/i.test(String(request.input.command).trim())) return false;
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
