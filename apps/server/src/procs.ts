import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { atomicWriteFileSync } from "./atomic.js";
import { userDataDir } from "./datadir.js";
import { scope } from "./log.js";

const log = scope("server");

/**
 * سجل العمليات الطويلة اللي يشغّلها SeeWork (Claude وCodex وتثبيت الحزم) في ملف داخل مجلد البيانات.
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
/** وقت بدء عملياتنا اللي خرجت قريباً: نحتاجه لنلقى أبناءها اليتامى بعد خروجها */
const exitedStarts = new Map<number, number>();
/** تنظيف أبناء يتامى بدأ بعد خروج عملية مسجّلة؛ الإغلاق ينتظره قبل حذف مجلد الجلسة */
const pendingReaps = new Set<Promise<void>>();
/** عمليات قتلناها مع شجرتها: خروجها ما يحتاج تنظيف ثاني */
const treeKilled = new Set<number>();

const markerOf = (command: string) => path.basename(command).replace(/\.(exe|cmd|bat|js|mjs)$/i, "").toLowerCase();

/** يسجّل عملية شغّلناها (ويشيلها من السجل لما تنتهي). command = الأمر اللي مرّرناه لـ spawn */
export function trackProcess(child: { pid?: number; once(event: "exit", cb: () => void): unknown }, command: string, argsMarker?: string): void {
  const pid = child.pid;
  if (!pid) return;
  const record: ProcRecord = { pid, startedAt: Date.now(), marker: markerOf(command), ownerPid: process.pid, ownerStartedAt, argsMarker };
  mine.set(pid, record);
  writeRecords([...readRecords().filter((r) => r.pid !== pid), record]);
  child.once("exit", () => {
    const startedAt = mine.get(pid)?.startedAt ?? record.startedAt;
    untrackProcess(pid);
    rememberExit(pid, startedAt);
    // ويندوز ما يقتل الأبناء مع الأب: خادم تطوير أو MCP شغّله المحرّك يبقى يتيماً ماسكاً مجلد الجلسة
    if (process.platform === "win32" && reapOnExit && !treeKilled.delete(pid)) trackReap(reapOrphans({ pid, startedAt }));
  });
}

/** Tests that drive fake children (no real process) turn the exit reaper off. */
let reapOnExit = true;
export function setReapOnExit(on: boolean): void {
  reapOnExit = on;
}

function rememberExit(pid: number, startedAt: number) {
  exitedStarts.set(pid, startedAt);
  // نحتفظ بآخر 200 فقط
  if (exitedStarts.size > 200) exitedStarts.delete(exitedStarts.keys().next().value!);
}

/** تنظيف يكمّل في الخلفية؛ settleReaps ينتظره */
export function trackReap(p: Promise<unknown>) {
  const done: Promise<void> = p.then(() => {}, (err) => log.debug("تعذّر تنظيف العمليات التابعة لعملية خرجت", { err })).finally(() => pendingReaps.delete(done));
  pendingReaps.add(done);
}

/** ينتظر أي تنظيف لأبناء يتامى بدأ بعد خروج عملية (قبل حذف مجلد يمكن يمسكونه) */
export async function settleReaps(): Promise<void> {
  while (pendingReaps.size) await Promise.all([...pendingReaps]);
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

/** عملية في جدول عمليات النظام */
export interface ProcEntry {
  pid: number;
  ppid: number;
  startedAt: number;
}
export type ProcessLister = () => Promise<ProcEntry[]>;

/** هامش ساعة لوقت بدء الجذر: نسجّل Date.now() بعد ما يرجع spawn، والنظام يسجّل لحظة الإنشاء قبلها بشوي */
const ROOT_SKEW_MS = 2_000;

/**
 * كل أحفاد الجذور من جدول العمليات، حتى اليتامى: ويندوز يحتفظ بمعرّف الأب بعد موته، وtaskkill /T
 * ما يمشي إلا على آباء أحياء. ابن يُحسب لأب لو بدأ بعده (الرقم ممكن ينعاد استخدامه)، ولو جذر مات
 * وأخذ رقمه برنامج ثاني فأبناء ذاك البرنامج (اللي بدأوا بعده) ما ينحسبون.
 */
/**
 * جذر للبحث: exited = نعرف إن عمليتنا خرجت، فأي عملية حية بنفس الرقم برنامج ثاني مهما كان وقت بدئه قريب؛
 * exact = وقت البدء من جدول النظام نفسه (لقطة)، فالمقارنة بالضبط بدل هامش START_TOLERANCE_MS
 */
export interface TreeRoot { pid: number; startedAt?: number; exited?: boolean; exact?: boolean }

/** رقم الجذر صار لبرنامج ثاني؟ هامش الـ 15 ثانية بس لما وقت البدء تقديرنا (Date.now() بعد spawn) */
function rootReused(r: TreeRoot, now: ProcEntry | undefined): boolean {
  if (!now) return false;
  if (r.exited) return true;
  if (r.startedAt === undefined) return false;
  return r.exact ? now.startedAt !== r.startedAt : Math.abs(now.startedAt - r.startedAt) > START_TOLERANCE_MS;
}

export function collectTree(roots: readonly TreeRoot[], procs: readonly ProcEntry[]): ProcEntry[] {
  const byParent = new Map<number, ProcEntry[]>();
  for (const p of procs) if (p.pid !== p.ppid) byParent.set(p.ppid, [...(byParent.get(p.ppid) ?? []), p]);
  const live = new Map(procs.map((p) => [p.pid, p]));
  const out: ProcEntry[] = [];
  const seen = new Set<number>(roots.map((r) => r.pid));
  const queue: { pid: number; from: number; until: number }[] = roots.map((r) => {
    const now = live.get(r.pid);
    const reused = rootReused(r, now);
    const start = r.startedAt ?? (reused ? undefined : now?.startedAt) ?? 0;
    return { pid: r.pid, from: start - ROOT_SKEW_MS, until: reused ? now!.startedAt : Infinity };
  });
  while (queue.length) {
    const node = queue.shift()!;
    for (const c of byParent.get(node.pid) ?? []) {
      if (seen.has(c.pid) || c.startedAt < node.from || c.startedAt >= node.until) continue;
      seen.add(c.pid);
      out.push(c);
      queue.push({ pid: c.pid, from: c.startedAt, until: Infinity });
    }
  }
  // ما نقتل الخادم نفسه أبداً (ولا أبوه) مهما كان الجدول
  return out.filter((p) => p.pid !== process.pid && p.pid !== process.ppid);
}

/** جدول كل العمليات (رقمها وأبوها ووقت بدئها) */
export const listProcesses: ProcessLister = async () => {
  if (process.platform === "win32") {
    const script = "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }";
    // فشل أو مهلة (جهاز مضغوط): نرمي بدل جدول فاضي، وإلا يطلع «ما فيه أبناء» ويبقى اليتيم حي بصمت
    const table = parseTable(await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], true));
    if (!table.length) throw new Error("جدول العمليات فارغ");
    return table;
  }
  const text = await run("ps", ["-A", "-o", "pid=,ppid=,lstart="]);
  const out: ProcEntry[] = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})/);
    const startedAt = m ? Date.parse(m[3]) : NaN;
    if (m && !Number.isNaN(startedAt)) out.push({ pid: Number(m[1]), ppid: Number(m[2]), startedAt });
  }
  return out;
};

function parseTable(text: string): ProcEntry[] {
  const out: ProcEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+) (\d+) (-?\d+)$/);
    if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), startedAt: Number(m[3]) });
  }
  return out;
}

function taskkill(pids: number[]): Promise<void> {
  if (!pids.length) return Promise.resolve();
  return new Promise((resolve) => {
    execFile("taskkill", [...pids.flatMap((p) => ["/PID", String(p)]), "/T", "/F"], { windowsHide: true }, (err) => {
      // 128 = العملية غير موجودة: انتهت قبل القتل
      if (err && (err as NodeJS.ErrnoException & { code?: number }).code !== 128) log.debug("لم ينجح taskkill", { data: { pids: pids.join(","), message: err.message.split("\n")[0] } });
      resolve();
    });
  });
}

export interface TreeKillDeps {
  list?: ProcessLister;
  kill?: (pids: number[]) => Promise<void>;
}

/** وقت بدء عملية من عملياتنا (شغّالة أو خرجت قريباً) */
const knownStart = (pid: number) => mine.get(pid)?.startedAt ?? exitedStarts.get(pid);

/** ويندوز: يقتل الجذر وكل أحفاده من جدول العمليات (حتى اليتامى)، ويرجّع أرقام اللي قتلها */
async function killTreeWindows(target: { pid: number; startedAt?: number }, includeRoot: boolean, deps: TreeKillDeps): Promise<number[]> {
  // عملية من عملياتنا خرجت (مسجّل خروجها): الرقم ما عاد لها. ويندوز يعيد الأرقام بسرعة، وبرنامج بدأ بعدها
  // بثواني (عامل اختبار، أداة) كان يمر من هامش الـ 15 ثانية وينقتل هو وشجرته
  const root: TreeRoot = { ...target, exited: !mine.has(target.pid) && exitedStarts.has(target.pid) };
  const list = deps.list ?? listProcesses;
  const kill = deps.kill ?? taskkill;
  // محاولة ثانية لو فشلت القراءة (PowerShell يتجاوز مهلته تحت الضغط)، وبعدها نسجّل warn مو debug: يتامى ممكن بقوا
  const listing = list().catch(() => list()).catch((err) => {
    log.warn("تعذّرت قراءة جدول العمليات؛ لا يمكن العثور على العمليات اليتيمة", { err });
    return [] as ProcEntry[];
  });
  // عملية من عملياتنا ما زالت شغّالة: نقتل شجرتها الحية فوراً (taskkill /T سريع)، وقراءة الجدول (ثانية تقريباً)
  // تكمّل في الخلفية لليتامى؛ settleReaps ينتظرها قبل حذف المجلد وعند إطفاء الخادم
  if (includeRoot && mine.has(root.pid)) {
    await kill([root.pid]);
    // الجدول انقرا قبل القتل: taskkill /T غالباً قتل هالأبناء، وويندوز يعيد أرقامهم بسرعة لبرامج ثانية.
    // نقتل من اللقطة بس اللي بقي بنفس الرقم ووقت البدء (killSnapshot يقرا الجدول من جديد)، وإلا
    // taskkill /T على رقم انعاد استخدامه يقتل برنامجاً غريباً وشجرته كاملة
    const rest = listing.then(async (procs) => {
      const orphans = collectTree([root], procs).filter((p) => p.pid !== root.pid);
      if (!orphans.length) return;
      const killed = await killSnapshot(orphans, { ...deps, kill });
      if (killed.length) log.info("أُنهيت عمليات يتيمة للمحرّك", { data: { pid: root.pid, pids: killed.join(",") } });
    });
    trackReap(rest);
    return [];
  }
  const procs = await listing;
  const tree = collectTree([root], procs).map((p) => p.pid);
  // الرقم أخذه برنامج ثاني بعد خروج عمليتنا: ما نقتله
  const now = procs.find((p) => p.pid === root.pid);
  // خرجت (exited) ورقمها مو حي = ما فيه جذر نقتله أصلاً
  const reused = rootReused(root, now) || (root.exited === true && !now);
  const targets = includeRoot && !reused ? [root.pid, ...tree] : tree;
  // دفعات صغيرة حتى ما يطول سطر الأمر
  for (let i = 0; i < targets.length; i += 32) await kill(targets.slice(i, i + 32));
  return tree;
}

/** ويندوز: عملية خرجت، نقتل أحفادها اللي بقوا يتامى (مثل خادم تطوير شغّله الوكيل) */
export async function reapOrphans(root: { pid: number; startedAt: number }, deps: TreeKillDeps = {}): Promise<number[]> {
  const killed = await killTreeWindows(root, false, deps);
  if (killed.length) log.info("أُنهيت عمليات يتيمة بعد خروج المحرّك", { data: { pid: root.pid, pids: killed.join(",") } });
  return killed;
}

/** أحفاد عملية شغّالة الحين (ويندوز)؛ نأخذها قبل الإغلاق الهادئ لأن الوسطاء ممكن يموتون ويضيع الرابط */
export async function snapshotTree(pid: number, deps: Pick<TreeKillDeps, "list"> = {}): Promise<ProcEntry[]> {
  if (process.platform !== "win32" && !deps.list) return [];
  try {
    return collectTree([{ pid, startedAt: knownStart(pid) }], await (deps.list ?? listProcesses)());
  } catch {
    return [];
  }
}

/**
 * يقتل اللي بقي حياً من لقطة سابقة (نفس الرقم ونفس وقت البدء بالضبط، من جدول النظام) وأحفادهم الحاليين.
 * exited: مدخل نعرف إنه خرج (جذر الإغلاق)، يُبحث عن يتاماه بس ورقمه ما ينقتل
 */
export async function killSnapshot(entries: readonly (ProcEntry & { exited?: boolean })[], deps: TreeKillDeps = {}): Promise<number[]> {
  if (!entries.length) return [];
  const procs = await (deps.list ?? listProcesses)().catch(() => [] as ProcEntry[]);
  const live = new Map(procs.map((p) => [p.pid, p]));
  const roots = entries.filter((e) => !e.exited && live.get(e.pid)?.startedAt === e.startedAt);
  const tree = collectTree(entries.map((e) => ({ ...e, exact: !e.exited })), procs);
  const targets = [...new Set([...roots.map((r) => r.pid), ...tree.map((p) => p.pid)])].filter((p) => p !== process.pid);
  const kill = deps.kill ?? taskkill;
  for (let i = 0; i < targets.length; i += 32) await kill(targets.slice(i, i + 32));
  if (targets.length) log.info("أُنهيت عمليات بقيت بعد خروج المحرّك", { data: { pids: targets.join(",") } });
  return targets;
}

/**
 * لإغلاق ينتظر خروج العملية بنفسها (Claude): لقطة الأحفاد تبدأ الحين، وkill (لو ما خرجت) يقتل الشجرة الحية
 * بـ taskkill /T بدون قراءة جدول ثانية (الإغلاق له موعد مشترك)، وsweep ينظّف من اللقطة في الخلفية
 * (settleReaps ينتظره). منظّف الخروج العادي ما يشتغل لهذي العملية: sweep يغطيه.
 */
export function watchTreeForClose(pid: number): { kill: () => Promise<void>; sweep: () => void } {
  if (process.platform !== "win32") return { kill: () => killProcessTree(pid), sweep: () => {} };
  const startedAt = knownStart(pid);
  if (mine.has(pid)) treeKilled.add(pid);
  const snapshot = snapshotTree(pid);
  return {
    kill: () => taskkill([pid]),
    // الجذر نفسه في القائمة بوقت بدئه: يتاماه (أبوهم مات) ينلقون حتى لو بدأوا بعد اللقطة
    // sweep بعد الخروج أو القتل: الجذر exited، فرقمه لو انعاد استخدامه ما ينقتل ولا أبناء البرنامج الجديد
    sweep: () => trackReap(snapshot.then((entries) => killSnapshot(startedAt === undefined ? entries : [{ pid, ppid: 0, startedAt, exited: true }, ...entries]))),
  };
}

/** يقتل العملية وأبناءها وينتظر النهاية: على ويندوز الجذر وكل أحفاده من جدول العمليات (حتى اليتامى)، ومجموعة العملية (-pid) على غيره */
export function killProcessTree(pid: number, deps: TreeKillDeps = {}): Promise<void> {
  if (process.platform === "win32" || deps.list) {
    if (mine.has(pid)) treeKilled.add(pid);
    return killTreeWindows({ pid, startedAt: knownStart(pid) }, true, deps).then(() => {});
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
  await settleReaps();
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

/** strict: الفشل أو المهلة يرمي بدل ما يرجّع المخرجات الناقصة */
function run(file: string, args: string[], strict = false): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 15_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, LC_ALL: "C" } }, (err, stdout) =>
      strict && err ? reject(err) : resolve(String(stdout ?? "")));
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
    // صاحبها (خادم SeeWork ثاني) ما زال شغّالاً: عملياته مو يتيمة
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
