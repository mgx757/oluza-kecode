import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { scope } from "./log.js";

/**
 * برنامج انثبّت وSeeWork مفتوح يضيف مجلده لـ PATH في سجل ويندوز، بس عملية SeeWork تبقى على PATH القديم فما تلقاه.
 * نقرأ القيمة الحالية قبل كل فحص ونضيف الناقص لآخر PATH حقنا (الموجود يبقى مكانه وأولويته).
 */
const log = scope("check");

const KEYS = ["HKCU\\Environment", "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment"];

const readKey = (key: string) =>
  new Promise<string>((resolve) => {
    const reg = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");
    execFile(reg, ["query", key, "/v", "Path"], { windowsHide: true, timeout: 5000 }, (err, stdout) => resolve(err ? "" : (stdout.match(/^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im)?.[1]?.trim() ?? "")));
  });

const expand = (s: string, env: NodeJS.ProcessEnv) => s.replace(/%([^%]+)%/g, (all, name: string) => env[name] ?? all);

/** المجلدات الناقصة من PATH الحالي. مثبّت Antigravity ما يضيف مجلده للـ PATH دايماً، فنضيفه نحن */
export function missingDirs(current: string, registry: string[], env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = existsSync): string[] {
  const norm = (p: string) => path.win32.normalize(p).replace(/\\+$/, "").toLowerCase();
  const seen = new Set(current.split(";").filter(Boolean).map(norm));
  const known = env.LOCALAPPDATA ? [path.win32.join(env.LOCALAPPDATA, "agy", "bin")] : [];
  const out: string[] = [];
  for (const raw of [...registry.flatMap((r) => r.split(";")), ...known]) {
    const dir = expand(raw.trim().replace(/^"|"$/g, ""), env);
    if (!dir || !path.win32.isAbsolute(dir) || seen.has(norm(dir)) || !exists(dir)) continue;
    seen.add(norm(dir));
    out.push(dir);
  }
  return out;
}

export async function refreshSearchPath(platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform !== "win32") return;
  const added = missingDirs(process.env.PATH ?? "", await Promise.all(KEYS.map(readKey)));
  if (!added.length) return;
  process.env.PATH = [process.env.PATH, ...added].filter(Boolean).join(";");
  log.info("أُضيفت مجلدات جديدة إلى PATH", { data: { count: added.length } });
}
