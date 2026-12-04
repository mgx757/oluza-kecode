import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { atomicWriteFileSync } from "./atomic.js";
import { userDataDir } from "./datadir.js";
import { scope } from "./log.js";

const log = scope("server");

/**
 * سجل العمليات الطويلة اللي يشغّلها Kecode (Claude وCodex وتثبيت الحزم) في ملف داخل مجلد البيانات.
 * لو الخادم مات بدون تنظيف (طاح، أو tsx watch أعاد تشغيله على ويندوز بقتل عنيف، أو طفاه مدير المهام)،
 * التشغيل التالي يلقى هذا الملف ويقتل اللي بقي حيّاً منها.
 */
export interface ProcRecord {
  pid: number;
  /** وقت بدء العملية (Date.now() لحظة الإطلاق)؛ مع اسم الأمر يميّز العملية عن غيرها اللي أخذت نفس الرقم */
  startedAt: number;
  /** اسم الأمر بدون مسار ولا امتداد (مثل claude أو codex)؛ لازم يظهر في سطر أمر العملية قبل ما نقتلها */
  marker: string;
  /** الخادم اللي شغّلها: ما ننظّف عمليات خادم ثاني ما زال حيّاً */
  ownerPid: number;
  ownerStartedAt: number;
  /** Fixed arguments that distinguish an owned server from another instance of the same executable. */
  argsMarker?: string;
  startedAtObserved?: true;
}

/** معلومات عملية شغّالة كما يراها النظام */
export interface ProcInfo {
  command: string;
  startedAt: number;
}

/** فرق الساعة المسموح بين وقت إطلاقنا للعملية ووقت إنشائها عند النظام */
export const START_TOLERANCE_MS = 15_000;

const ownerStartedAt = Date.now() - Math.round(process.uptime() * 1000);

const file = () => path.join(userDataDir(), "procs.json");

function readRecords(): ProcRecord[] {
  try {
    const raw = JSON.parse(readFileSync(file(), "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((r): r is ProcRecord => !!r && typeof r.pid === "number" && typeof r.startedAt === "number" && typeof r.marker === "string" && typeof r.ownerPid === "number" && typeof r.ownerStartedAt === "number");
  } catch {
    // الملف ما هو موجود أو تالف: ما عندنا شي نعرفه
    return [];
  }
}

function writeRecords(records: ProcRecord[]) {
  try {
    mkdirSync(userDataDir(), { recursive: true });
    atomicWriteFileSync(file(), JSON.stringify(records));
  } catch (err) {
    // السجل مساعد فقط؛ فشله ما يوقف تشغيل المحرّك
    log.warn("تعذّر حفظ سجل العمليات", { err });
  }
}

/** عملياتنا الشغّالة في هذا التشغيل */
const mine = new Map<number, ProcRecord>();

const markerOf = (command: string) => path.basename(command).replace(/\.(exe|cmd|bat|js|mjs)$/i, "").toLowerCase();

/** يسجّل عملية شغّلناها (ويشيلها من السجل لما تنتهي). command = الأمر اللي مرّرناه لـ spawn */
export function trackProcess(child: { pid?: number; once(event: "exit", cb: () => void): unknown }, command: string, argsMarker?: string): void {
  const pid = child.pid;
  if (!pid) return;
  const record: ProcRecord = { pid, startedAt: Date.now(), marker: markerOf(command), ownerPid: process.pid, ownerStartedAt, argsMarker };
  mine.set(pid, record);
  writeRecords([...readRecords().filter((r) => r.pid !== pid), record]);
  child.once("exit", () => untrackProcess(pid));
}

export function untrackProcess(pid: number): void {
  if (!mine.delete(pid)) return;
  writeRecords(readRecords().filter((r) => !(r.pid === pid && r.ownerPid === process.pid)));
}

/** Record the OS identity while this child is still owned and running. */
export async function confirmProcessIdentity(pid: number): Promise<void> {
  const record = mine.get(pid);
  if (!record?.argsMarker) return;
  const info = (await inspectProcesses([pid])).get(pid);
  if (!info || mine.get(pid) !== record || !matchesCommand(record, info)) return;
  if (Math.abs(record.startedAt - info.startedAt) > START_TOLERANCE_MS) return;
  record.startedAt = info.startedAt;
  record.startedAtObserved = true;
  writeRecords([...readRecords().filter((r) => r.pid !== pid), record]);
}

// ------------------------------------------------------------------ القتل

/** يقتل العملية وأبناءها وينتظر النهاية: taskkill /T /F على ويندوز، ومجموعة العملية (-pid) على غيره */
export function killProcessTree(pid: number): Promise<void> {
  if (process.platform === "win32") {
    return new Promise((resolve) => {
      execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, (err) => {
        // 128 = العملية غير موجودة: انتهت قبل القتل
        if (err && (err as NodeJS.ErrnoException & { code?: number }).code !== 128) log.debug("taskkill ما نجح", { data: { pid, message: err.message.split("\n")[0] } });
        resolve();
      });
    });
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* انتهت قبل القتل */
    }
  }
  return Promise.resolve();
}

/** نفس killProcessTree بشكل متزامن؛ لحظة الخروج النهائي (process 'exit') ما يشتغل غيره */
function killProcessTreeSync(pid: number): void {
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 5000 });
    } catch {
      /* انتهت أو ما قدرنا */
    }
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* انتهت */
    }
  }
}

/** يقتل كل عملياتنا المسجّلة (إطفاء الخادم) وينتظر انتهاء القتل */
export async function killTrackedProcesses(): Promise<number> {
  const pids = [...mine.keys()];
  await Promise.all(pids.map((pid) => killProcessTree(pid)));
  for (const pid of pids) untrackProcess(pid);
  if (pids.length) log.info("أُنهيت عمليات المحرّكات عند الإيقاف", { data: { pids: pids.join(",") } });
  return pids.length;
}

/** آخر فرصة: الخروج بدأ فعلاً، فنقتل المتبقي بشكل متزامن */
function killTrackedSync() {
  for (const pid of [...mine.keys()]) {
    killProcessTreeSync(pid);
    mine.delete(pid);
  }
  if (existsSync(file())) writeRecords(readRecords().filter((r) => r.ownerPid !== process.pid));
}
process.on("exit", killTrackedSync);

// ------------------------------------------------------------------ التنظيف عند التشغيل

/** يسأل النظام عن عمليات بمعرّفاتها (اللي ما لقاها ما ترجع في النتيجة) */
export type Inspector = (pids: number[]) => Promise<Map<number, ProcInfo>>;

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 15_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, LC_ALL: "C" } }, (_err, stdout) => resolve(String(stdout ?? "")));
  });
}

export const inspectProcesses: Inspector = async (pids) => {
  const out = new Map<number, ProcInfo>();
  const ids = [...new Set(pids.filter((p) => Number.isInteger(p) && p > 0))];
  if (!ids.length) return out;
  if (process.platform === "win32") {
    const script = `Get-CimInstance Win32_Process -Filter '${ids.map((p) => `ProcessId=${p}`).join(" OR ")}' | ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; command = (($_.Name + ' ' + $_.CommandLine)); startedAt = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } } | ConvertTo-Json -Compress`;
    const text = (await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script])).trim();
    if (!text) return out;
    try {
      const parsed = JSON.parse(text) as { pid: number; command: string; startedAt: number } | { pid: number; command: string; startedAt: number }[];
      for (const p of Array.isArray(parsed) ? parsed : [parsed]) out.set(p.pid, { command: String(p.command ?? ""), startedAt: Number(p.startedAt) });
    } catch (err) {
      log.warn("تعذّر قراءة قائمة العمليات", { err });
    }
    return out;
  }
  // ps: "<pid> <Mon Oct 17 10:00:00 2026> <command…>"
  const text = await run("ps", ["-o", "pid=,lstart=,command=", "-p", ids.join(",")]);
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/);
    if (!m) continue;
    const startedAt = Date.parse(m[2]);
    if (!Number.isNaN(startedAt)) out.set(Number(m[1]), { command: m[3], startedAt });
  }
  return out;
};

/** العملية الشغّالة هي نفسها اللي سجّلناها: اسم الأمر يطابق، ووقت إنشائها قريب من وقت إطلاقنا لها */
function matchesCommand(record: Pick<ProcRecord, "marker" | "argsMarker">, info: ProcInfo): boolean {
  return info.command.toLowerCase().includes(record.marker) &&
    (!record.argsMarker || ` ${info.command} `.includes(` ${record.argsMarker} `));
}

export function sameProcess(record: Pick<ProcRecord, "marker" | "startedAt" | "argsMarker" | "startedAtObserved">, info: ProcInfo | undefined): boolean {
  if (!info || !matchesCommand(record, info)) return false;
  if (record.marker === "opencode" || record.argsMarker) {
    return !!record.argsMarker && record.startedAtObserved === true && info.startedAt === record.startedAt;
  }
  return Math.abs(info.startedAt - record.startedAt) <= START_TOLERANCE_MS;
}

export interface CleanupResult {
  killed: number[];
  /** مسجّلة لكن انتهت، أو أخذ رقمها برنامج ثاني (ما نقتله) */
  stale: number[];
  /** تابعة لخادم ثاني شغّال */
  foreign: number[];
}

/**
 * عند تشغيل الخادم: يقتل شجرة أي عملية مسجّلة من تشغيل سابق مات، بشرط أنها لسا حيّة وهي نفسها
 * (اسم الأمر ووقت البدء). رقم أخذه برنامج ثاني بعد ما انتهت عمليتنا ما يُقتل أبداً.
 */
export async function cleanupStaleProcesses(deps: { inspect?: Inspector; kill?: (pid: number) => Promise<void> } = {}): Promise<CleanupResult> {
  const inspect = deps.inspect ?? inspectProcesses;
  const kill = deps.kill ?? killProcessTree;
  const result: CleanupResult = { killed: [], stale: [], foreign: [] };
  const records = readRecords().filter((r) => r.ownerPid !== process.pid);
  if (!records.length) return result;

  const found = await inspect([...records.map((r) => r.pid), ...records.map((r) => r.ownerPid)]);
  const keep: ProcRecord[] = [];
  for (const r of records) {
    // صاحبها (خادم Kecode ثاني) ما زال شغّالاً: عملياته مو يتيمة
    const owner = found.get(r.ownerPid);
    if (owner && Math.abs(owner.startedAt - r.ownerStartedAt) <= START_TOLERANCE_MS) {
      keep.push(r);
      result.foreign.push(r.pid);
      continue;
    }
    if (sameProcess(r, found.get(r.pid))) {
      await kill(r.pid);
      result.killed.push(r.pid);
    } else result.stale.push(r.pid);
  }
  writeRecords([...keep, ...readRecords().filter((r) => r.ownerPid === process.pid)]);
  if (result.killed.length || result.stale.length) log.info("نُظّف سجل العمليات من تشغيل سابق", { data: { killed: result.killed.join(","), stale: result.stale.join(",") } });
  return result;
}

/** حماية من استدعاء مكرر بنفس الإشارة: نفّذ التنظيف مرة وحدة */
export function once<T>(fn: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | null = null;
  return () => (p ??= fn());
}
