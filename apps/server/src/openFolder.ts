import { spawn as nodeSpawn } from "node:child_process";
import { existsSync } from "node:fs";

export type OpenSpawn = (cmd: string, args: string[]) => { on(ev: "error", cb: (err: Error) => void): unknown; on(ev: "spawn", cb: () => void): unknown; unref(): void };

const spawnOpen: OpenSpawn = (cmd, args) => nodeSpawn(cmd, args, { detached: true, stdio: "ignore" });

/**
 * يفتح المجلد في مستكشف الملفات. المسار من بيانات الجلسة عند الخادم (مو من الواجهة) ويدخل كمعامل مستقل بدون shell.
 * explorer يرجع رمز خروج 1 حتى لو فتح، فننتظر بداية العملية بس.
 */
export function openFolder(dir: string, spawn: OpenSpawn = spawnOpen, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (!existsSync(dir)) return Promise.reject(new Error("المجلد غير موجود."));
  const cmd = platform === "win32" ? "explorer.exe" : platform === "darwin" ? "open" : "xdg-open";
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, [dir]);
    child.on("error", () => reject(new Error("تعذّر فتح المجلد.")));
    child.on("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
