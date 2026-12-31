import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { userDataDir } from "./datadir.js";
import { scope } from "./log.js";

/**
 * محادثات الأمر `seework run`: تنحفظ في مجلد خاص بالتشغيل وهو شغّال، والتطبيق يضمّها لما تخلص.
 * كذا ما تكتب عمليتين (الأمر والتطبيق) على نفس المحادثة مع بعض.
 */
const log = scope("server");

export const cliRunsDir = () => path.join(userDataDir(), "cli");
/** اسم المجلد يبدأ برقم العملية: لو انقتلت قبل ما تخلص نعرف إنها ما تكتب */
const RUN_DIR = /^(\d+)-[0-9a-f-]{36}$/;
const DONE = "done";

export function createRunDir(): string {
  const dir = path.join(cliRunsDir(), `${process.pid}-${randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export const finishRunDir = (dir: string) => writeFileSync(path.join(dir, DONE), "");

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM = موجودة بس مو لنا
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** ينقل المحادثات الخالصة لمجلد محادثات التطبيق. يرجّع معرّفاتها */
export function adoptCliRuns(sessionsDir: string, isAlive = alive): string[] {
  let names: string[];
  try {
    names = readdirSync(cliRunsDir());
  } catch {
    return [];
  }
  const ids: string[] = [];
  for (const name of names) {
    const pid = Number(RUN_DIR.exec(name)?.[1]);
    const dir = path.join(cliRunsDir(), name);
    if (!pid || (!existsSync(path.join(dir, DONE)) && isAlive(pid))) continue;
    try {
      mkdirSync(sessionsDir, { recursive: true });
      // الملف الوصفي آخر واحد: وجوده يعني إن السجل وصل
      const files = readdirSync(dir).filter((f) => f !== DONE).sort((a, b) => Number(a.endsWith(".json")) - Number(b.endsWith(".json")));
      for (const f of files) {
        renameSync(path.join(dir, f), path.join(sessionsDir, f));
        if (f.endsWith(".json")) ids.push(f.slice(0, -5));
      }
      rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      log.warn("تعذّر ضمّ محادثة من سطر الأوامر", { err });
    }
  }
  return ids;
}
