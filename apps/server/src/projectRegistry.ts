import { mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { atomicWriteFileSync } from "./atomic.js";
import { projectKey } from "./brain.js";
import { userDataDir } from "./datadir.js";
import { scope } from "./log.js";

/**
 * سجل المشاريع: ملف لكل مشروع بنفس مفتاح عقل المشروع:
 *   <مجلد البيانات>/registry/<مفتاح المشروع>.json   { v, dir, name, addedAt, hidden? }
 * مجلدات الجلسات تتسجّل تلقائياً. «إزالة من القائمة» تعلّم المشروع hidden (ما تمسح ملفات أبداً)
 * عشان التسجيل التلقائي ما يرجّعه؛ الإضافة الصريحة تعيده.
 */

const log = scope("registry");

export interface RegisteredProject {
  key: string;
  dir: string;
  name: string;
  addedAt: number;
  hidden?: boolean;
}

export const registryDir = () => path.join(userDataDir(), "registry");
const fileFor = (key: string) => path.join(registryDir(), `${key}.json`);
const nameOf = (dir: string) => path.basename(path.resolve(dir)) || dir;

function write(p: RegisteredProject) {
  mkdirSync(registryDir(), { recursive: true });
  atomicWriteFileSync(fileFor(p.key), JSON.stringify({ v: 1, dir: p.dir, name: p.name, addedAt: p.addedAt, ...(p.hidden ? { hidden: true } : {}) }, null, 2));
}

/** كل المشاريع المسجّلة (بدون المخفية) */
export function listRegistry(opts: { includeHidden?: boolean } = {}): RegisteredProject[] {
  let names: string[] = [];
  try {
    names = readdirSync(registryDir());
  } catch {
    return [];
  }
  const out: RegisteredProject[] = [];
  for (const n of names) {
    const m = /^([0-9a-f]{32})\.json$/.exec(n);
    if (!m) continue;
    try {
      const raw = JSON.parse(readFileSync(path.join(registryDir(), n), "utf8")) as Partial<RegisteredProject>;
      if (typeof raw.dir !== "string" || !raw.dir) continue;
      if (raw.hidden && !opts.includeHidden) continue;
      out.push({ key: m[1], dir: raw.dir, name: typeof raw.name === "string" && raw.name ? raw.name : nameOf(raw.dir), addedAt: typeof raw.addedAt === "number" ? raw.addedAt : 0, ...(raw.hidden ? { hidden: true } : {}) });
    } catch (err) {
      log.warn("ملف سجل مشروع تالف؛ تجاهلته", { data: { file: n, reason: (err as Error).message } });
    }
  }
  return out.sort((a, b) => b.addedAt - a.addedAt || a.name.localeCompare(b.name));
}

/** يضيف مشروعاً صراحةً (يعيد المخفي). نفس المشروع مرتين = سجل واحد */
export function addProject(dir: string): RegisteredProject {
  const resolved = path.resolve(dir);
  const key = projectKey(resolved);
  const existing = listRegistry({ includeHidden: true }).find((p) => p.key === key);
  if (existing && !existing.hidden) return existing;
  const p: RegisteredProject = { key, dir: existing?.dir ?? resolved, name: existing?.name ?? nameOf(resolved), addedAt: Date.now() };
  write(p);
  log.info("أُضيف مشروع للسجل", { data: { key } });
  return p;
}

/** تسجيل تلقائي لمجلدات الجلسات؛ المخفي ما يرجع. يرجّع true لو تغيّر السجل */
export function autoRegister(dirs: string[]): boolean {
  const known = new Set(listRegistry({ includeHidden: true }).map((p) => p.key));
  let changed = false;
  for (const d of dirs) {
    const resolved = path.resolve(d);
    const key = projectKey(resolved);
    if (known.has(key)) continue;
    known.add(key);
    write({ key, dir: resolved, name: nameOf(resolved), addedAt: Date.now() });
    changed = true;
  }
  return changed;
}

/** يشيل مشروعاً من القائمة (يعلّمه مخفياً)؛ ما يلمس ملفات المجلد. يرجّع false لو غير مسجّل */
export function removeProject(dir: string): boolean {
  const key = projectKey(path.resolve(dir));
  const p = listRegistry().find((x) => x.key === key);
  if (!p) return false;
  write({ ...p, hidden: true });
  log.info("أُزيل مشروع من القائمة", { data: { key } });
  return true;
}

/** للاختبارات: يمسح السجل */
export function clearRegistryForTests() {
  rmSync(registryDir(), { recursive: true, force: true });
}

/**
 * نقل مشروع لمجلد جديد بنفس المفتاح (نقل النسخة المُدارة لمجلد المستخدم): العقل والمهام مربوطة بالمفتاح فتبقى.
 * يرجّع false لو المفتاح غير مسجّل.
 */
export function relocateProject(key: string, newDir: string): boolean {
  const p = listRegistry({ includeHidden: true }).find((x) => x.key === key);
  if (!p) return false;
  write({ ...p, dir: path.resolve(newDir), hidden: false });
  log.info("انتقل مشروع لمجلد جديد", { data: { key } });
  return true;
}
