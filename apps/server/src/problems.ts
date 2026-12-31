import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import path from "node:path";
import { PLAN_READ_ONLY, type FileHolder, type SessionProblem } from "@seework/shared";
import { PROBLEM_OUTPUT_CHARS } from "./engines/outputText.js";
import { detectInstall, detectRebuild } from "./install.js";
import { hasLinkedPackages } from "./packages.js";
import { collectTree, inspectProcesses, killProcessTree, listProcesses } from "./procs.js";
import { trustRoot } from "./projectTrust.js";
import type { Session } from "./session.js";

/**
 * أخطاء معروفة في مخرجات أمر فشل (من الوكيل أو الفحوص أو التثبيت)، نشرحها ببطاقة وزر بدل نص تقني:
 *   native = مكتبة مبنية لإصدار Node ثاني ← «أعد بناء المكتبات»
 *   locked = ملف ماسكه برنامج ثاني (ويندوز) ← نقول أي برنامج، ونوقفه بس لو SeeWork اللي شغّله
 * النص من مخرجات أوامر، يعني ما نثق فيه: ما يدخل في أي أمر، والمسار ينقرأ كمتغير بيئة، وما نقبل مسار شبكة.
 */

/** إصدار Node من رقم NODE_MODULE_VERSION؛ رقم ما نعرفه نعرضه كما هو */
const ABI: Record<string, string> = { "108": "18", "115": "20", "127": "22", "131": "23", "137": "24" };

export type Found = { kind: "native"; built?: string; running?: string } | { kind: "locked"; path: string };

const LOCKED = [
  // ERR_ من Node (وnpm يطبعها كما هي). EPERM لحاله ممكن يكون صلاحيات، فنقبله مع الحذف وإعادة التسمية بس
  /\bEBUSY: resource busy or locked, \w+ '([^'\r\n]{3,400})'/,
  /\bEPERM: operation not permitted, (?:unlink|rename|rmdir|rm) '([^'\r\n]{3,400})'/,
  /process cannot access the file '([^'\r\n]{3,400})' because it is being used by another process/i,
];

/** يدوّر على خطأ معروف في المخرجات؛ null = ما فيه */
export function findProblem(output: string, cwd: string, platform: NodeJS.Platform = process.platform): Found | null {
  const text = output.slice(-PROBLEM_OUTPUT_CHARS);
  if (/NODE_MODULE_VERSION|ERR_DLOPEN_FAILED/.test(text)) {
    const v = [...text.matchAll(/NODE_MODULE_VERSION\s+(\d{2,4})/g)].map((m) => m[1]);
    if (v.length >= 2 && v[0] !== v[1]) return { kind: "native", built: ABI[v[0]] ?? undefined, running: ABI[v[1]] ?? undefined };
    if (v.length || /ERR_DLOPEN_FAILED/.test(text)) return { kind: "native" };
  }
  if (platform !== "win32") return null;
  for (const re of LOCKED) {
    const m = re.exec(text);
    if (!m) continue;
    const file = path.win32.resolve(cwd, m[1]);
    // مسار شبكة يخلي ويندوز يتصل بجهاز ثاني باسم المستخدم
    if (/^[A-Za-z]:\\/.test(file)) return { kind: "locked", path: file };
  }
  return null;
}

// ------------------------------------------------------------------ مين ماسك الملف (Windows Restart Manager)

const RESTART_MANAGER = `using System;using System.Collections.Generic;using System.Runtime.InteropServices;
public static class SeeWorkLock{
[StructLayout(LayoutKind.Sequential)]public struct U{public int Pid;public System.Runtime.InteropServices.ComTypes.FILETIME T;}
[StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]public struct I{public U P;[MarshalAs(UnmanagedType.ByValTStr,SizeConst=256)]public string App;[MarshalAs(UnmanagedType.ByValTStr,SizeConst=64)]public string Svc;public int Type;public uint Status;public uint Ts;[MarshalAs(UnmanagedType.Bool)]public bool R;}
[DllImport("rstrtmgr.dll",CharSet=CharSet.Unicode)]static extern int RmStartSession(out uint h,int f,string k);
[DllImport("rstrtmgr.dll")]static extern int RmEndSession(uint h);
[DllImport("rstrtmgr.dll",CharSet=CharSet.Unicode)]static extern int RmRegisterResources(uint h,uint n,string[] f,uint a,IntPtr b,uint c,string[] d);
[DllImport("rstrtmgr.dll")]static extern int RmGetList(uint h,out uint need,ref uint n,[In,Out]I[] a,ref uint why);
public static string[] Who(string f){uint h;var o=new List<string>();if(RmStartSession(out h,0,Guid.NewGuid().ToString("N"))!=0)return o.ToArray();
try{if(RmRegisterResources(h,1,new[]{f},0,IntPtr.Zero,0,null)!=0)return o.ToArray();uint need=0,n=32,why=0;var a=new I[32];
if(RmGetList(h,out need,ref n,a,ref why)==0)for(int i=0;i<n;i++)o.Add(a[i].P.Pid+"|"+a[i].App);}finally{RmEndSession(h);}return o.ToArray();}}`;

/** البرامج اللي ماسكة الملف؛ [] لو ما فيه أو ما قدرنا نعرف */
export function whoHolds(file: string): Promise<{ pid: number; name: string }[]> {
  if (process.platform !== "win32") return Promise.resolve([]);
  return new Promise((resolve) => {
    const script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Add-Type -TypeDefinition $env:SEEWORK_LOCK_CODE; [SeeWorkLock]::Who($env:SEEWORK_LOCK_FILE)";
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, timeout: 20_000, env: { ...process.env, SEEWORK_LOCK_CODE: RESTART_MANAGER, SEEWORK_LOCK_FILE: file } },
      (err, stdout) => {
        if (err) return resolve([]);
        resolve(
          stdout.split(/\r?\n/).flatMap((l) => {
            const m = /^(\d+)\|(.*)$/.exec(l.trim());
            return m && Number(m[1]) > 4 ? [{ pid: Number(m[1]), name: m[2].trim().slice(0, 80) }] : [];
          }),
        );
      },
    );
  });
}

export interface LockDeps {
  who?: typeof whoHolds;
  list?: typeof listProcesses;
  inspect?: typeof inspectProcesses;
  kill?: (pid: number) => Promise<void>;
}

/** عمليات المحرّكات نفسها: إيقافها يقطع الدور، فما نعرض إيقافها كبرنامج ماسك ملف */
const ENGINE_EXE = /(?:^|[\\/"\s])(?:codex|claude|opencode|cursor-agent)(?:\.exe|\.cmd)?(?=$|["\s])/i;

/** يحدد الماسكين، وأيهم شغّله SeeWork (من أبناء الخادم) فنقدر نوقفه. startedAt يتأكد وقت الإيقاف إن الرقم ما صار لبرنامج ثاني */
async function holders(file: string, deps: LockDeps): Promise<FileHolder[]> {
  const found = await (deps.who ?? whoHolds)(file);
  if (!found.length) return [];
  const table = await (deps.list ?? listProcesses)().catch(() => []);
  const ours = new Map(collectTree([{ pid: process.pid }], table).map((p) => [p.pid, p]));
  const info = await (deps.inspect ?? inspectProcesses)(found.map((f) => f.pid)).catch(() => new Map());
  return found.map((f) => {
    const mine = ours.get(f.pid);
    const engine = ENGINE_EXE.test(info.get(f.pid)?.command ?? "");
    return { ...f, ...(mine && !engine ? { startedAt: mine.startedAt, ours: true as const } : {}) };
  });
}

const keyOf = (p: Found) => (p.kind === "native" ? "native" : `locked:${p.path.toLowerCase()}`);

function set(s: Session, problem: SessionProblem | null) {
  s.problem = problem;
  s.emitLive({ type: "session", session: s.info() });
}

/** مخرجات أمر فشل: لو فيها خطأ معروف تطلع بطاقته، مرة وحدة لو تجاهلها المستخدم */
export function noteOutput(s: Session, output: string | undefined, deps: LockDeps = {}): void {
  if (!output || s.closed) return;
  const found = findProblem(output, s.cwd);
  if (!found || s.problemsDismissed.has(keyOf(found)) || (s.problem && keyOf(s.problem) === keyOf(found))) return;
  const id = randomUUID();
  if (found.kind === "native") {
    const root = s.workspace.worktreePath ?? trustRoot(s.cwd);
    const plan = detectInstall(root, s.cwd);
    // الحزم مربوطة: إعادة البناء تغيّر مكتبات المشروع الأصلي، فالحل تثبيتها في النسخة
    const linked = hasLinkedPackages(s.workspace);
    const command = plan ? (linked ? plan.command : detectRebuild(root, plan).command) : undefined;
    s.log.info("مكتبة أصلية مبنية لإصدار Node آخر", { data: { built: found.built, running: found.running, command } });
    return set(s, { id, ...found, ...(command ? { command } : {}), ...(linked ? { linked: true as const } : {}) });
  }
  set(s, { id, kind: "locked", path: found.path, checking: true });
  void holders(found.path, deps)
    .catch(() => [] as FileHolder[])
    .then((list) => {
      if (s.closed || s.problem?.id !== id) return;
      s.log.info("ملف مقفل", { data: { holders: list.length, ours: list.filter((h) => h.ours).length } });
      set(s, { id, kind: "locked", path: found.path, holders: list, ...(exists(found.path) ? {} : { gone: true as const }) });
    });
}

const exists = (file: string) => {
  try {
    statSync(file);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ENOENT";
  }
};

export function dismissProblem(s: Session, id: unknown) {
  if (!s.problem || s.problem.id !== id) return;
  s.problemsDismissed.add(keyOf(s.problem));
  set(s, null);
}

/** رسالة جديدة من المستخدم: المشكلة القديمة غالباً انحلت، ولو رجعت ترجع بطاقتها */
export function clearProblem(s: Session) {
  if (s.problem) s.problem = null;
}

/** زر البطاقة: إعادة بناء المكتبات، أو إيقاف برنامج شغّله SeeWork وماسك الملف */
export async function fixProblem(s: Session, id: unknown, pid?: unknown, deps: LockDeps = {}): Promise<void> {
  const p = s.problem;
  if (!p || p.id !== id) throw new Error("المشكلة لم تعد موجودة.");
  if (s.planning || s.changingMode) throw new Error(PLAN_READ_ONLY);
  if (p.kind === "native") {
    if (!p.command) throw new Error("لم أجد ملف lock في المشروع، فأمر إعادة البناء غير معروف.");
    return p.linked ? s.installPackages() : s.rebuildPackages();
  }
  const holder = p.holders?.find((h) => h.pid === pid && h.ours);
  if (!holder) throw new Error("لا نوقف إلا البرامج التي شغّلها SeeWork. أغلق هذا البرنامج بنفسك.");
  const table = await (deps.list ?? listProcesses)();
  const now = collectTree([{ pid: process.pid }], table).find((e) => e.pid === holder.pid);
  if (now && now.startedAt === holder.startedAt) {
    await (deps.kill ?? killProcessTree)(holder.pid);
    s.log.info("أُوقف برنامج يقفل ملفاً بطلب المستخدم", { data: { pid: holder.pid, name: holder.name } });
  }
  if (s.problem?.id === id) set(s, null);
  s.publish({ type: "notice", sessionId: s.id, text: `أُوقف ${holder.name} (${holder.pid}) الذي كان يقفل الملف. اطلب من الوكيل إعادة المحاولة.` });
}
