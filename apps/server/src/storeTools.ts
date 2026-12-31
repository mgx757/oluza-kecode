import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { scope } from "./log.js";

/**
 * نسخة المتجر: ويندوز يخفي اللي ينكتب في AppData عن باقي البرامج ويحذفه مع التطبيق، وnpm يثبّت الأدوات العامة هناك افتراضياً.
 * فالوكلاء اللي يثبّتهم المستخدم من SeeWork يروحون لمجلد حقيقي جنب بيانات التطبيق. اللي مغيّر مكان npm بنفسه ما نلمس إعداده.
 */
const log = scope("check");

const inside = (dir: string, parent: string) => {
  const rel = path.win32.relative(parent, dir);
  return rel === "" || (!rel.startsWith("..") && !path.win32.isAbsolute(rel));
};

/** المجلد البديل، أو null لو مكان npm الحالي برّا AppData (أو ما نعرفه) */
export function storeNpmDir(prefix: string, env: NodeJS.ProcessEnv): string | null {
  const data = env.SEEWORK_DATA_DIR;
  const p = prefix.trim();
  if (!data || !path.win32.isAbsolute(p)) return null;
  const hidden = [env.APPDATA, env.LOCALAPPDATA].filter((d): d is string => !!d);
  return hidden.some((d) => inside(p, d)) ? path.win32.join(path.win32.dirname(data), "npm") : null;
}

const npmPrefix = () =>
  new Promise<string>((resolve) => {
    execFile("cmd.exe", ["/d", "/s", "/c", "npm config get prefix"], { windowsHide: true, timeout: 15_000 }, (err, stdout) => resolve(err ? "" : stdout));
  });

let applied = false;

/** ينعاد مع كل فحص لين يلقى npm: ممكن المستخدم يثبّت Node.js وSeeWork مفتوح */
export async function useStoreNpm(env: NodeJS.ProcessEnv = process.env, read: () => Promise<string> = npmPrefix): Promise<void> {
  if (applied || env.SEEWORK_STORE !== "1") return;
  const prefix = await read();
  if (applied || !prefix.trim()) return;
  applied = true;
  const dir = storeNpmDir(prefix, env);
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  env.npm_config_prefix = dir;
  env.PATH = [dir, env.PATH].filter(Boolean).join(";");
  log.info("تُثبَّت أدوات npm العامة في مجلد SeeWork (نسخة المتجر)");
}
