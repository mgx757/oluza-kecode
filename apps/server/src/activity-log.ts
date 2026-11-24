import { closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";
import { activityCsvHeader, activityCsvRow, matchActivity, ACTIVITY_PAGE_SIZE, type ActivityFilter, type ActivityRecord, activityCategory, type ActivityCounts } from "@seework/shared";
import { activityFile } from "./activity.js";
import { userDataDir } from "./datadir.js";

/**
 * قراءة سجل النشاط (activity.jsonl) لصفحة النشاط: صفحات بمؤشر من الأحدث للأقدم، تصدير، واحتفاظ/أرشفة.
 * الكتابة في activity.ts؛ هنا ما نكتب في السجل إلا أثناء الأرشفة.
 */

const CHUNK = 64 * 1024;

/**
 * يمشي على أسطر الملف من الآخر للأول (الأحدث أولاً) بقطع ثابتة الحجم: الذاكرة محدودة مهما كبر الملف.
 * cursor = إزاحة بايت (بداية آخر سطر رجع في الصفحة السابقة)؛ visit يرجّع false ليوقف المشي.
 * السطر التالف أو الناقص (كتابة جارية) يُتجاهل.
 */
function scanBackwards(file: string, cursor: number | undefined, visit: (rec: ActivityRecord, offset: number) => boolean) {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return;
  }
  try {
    const size = fstatSync(fd).size;
    let pos = Math.max(0, Math.min(cursor ?? size, size));
    let carry: Buffer = Buffer.alloc(0);
    const handle = (line: Buffer, offset: number): boolean => {
      const text = line.toString("utf8").trim();
      if (!text) return true;
      let rec: ActivityRecord;
      try {
        rec = JSON.parse(text);
      } catch {
        return true;
      }
      if (!rec || typeof rec.at !== "number" || typeof rec.type !== "string") return true;
      return visit(rec, offset);
    };
    while (pos > 0) {
      const start = Math.max(0, pos - CHUNK);
      const buf = Buffer.alloc(pos - start);
      let got = 0;
      while (got < buf.length) {
        const n = readSync(fd, buf, got, buf.length - got, start + got);
        if (n <= 0) break;
        got += n;
      }
      const data = carry.length ? Buffer.concat([buf, carry]) : buf;
      let lineEnd = data.length;
      for (;;) {
        const i = data.lastIndexOf(0x0a, lineEnd - 1);
        if (i < 0) break;
        if (!handle(data.subarray(i + 1, lineEnd), start + i + 1)) return;
        lineEnd = i;
      }
      carry = Buffer.from(data.subarray(0, lineEnd));
      pos = start;
    }
    // بداية الملف: الباقي سطر كامل
    if (carry.length) handle(carry, 0);
  } finally {
    closeSync(fd);
  }
}

export interface ActivityRow {
  /** إزاحة السطر في الملف (معرّف ثابت للصف) */
  id: string;
  rec: ActivityRecord;
}
export interface ActivityPageResult {
  events: ActivityRow[];
  /** المؤشر للصفحة التالية (الأقدم)، أو null لو انتهت */
  next: string | null;
}

/** صفحة من السجل: الأحدث أولاً، بمؤشر، مع المرشّحات */
export function readActivityPage(opts: { filter?: ActivityFilter; cursor?: string; limit?: number; file?: string } = {}): ActivityPageResult {
  const limit = Math.max(1, Math.min(opts.limit ?? ACTIVITY_PAGE_SIZE, 200));
  const cur = opts.cursor === undefined || opts.cursor === "" ? undefined : Number(opts.cursor);
  const filter = opts.filter ?? {};
  const rows: ActivityRow[] = [];
  let more = false;
  scanBackwards(opts.file ?? activityFile(), cur !== undefined && Number.isInteger(cur) && cur >= 0 ? cur : undefined, (rec, off) => {
    if (!matchActivity(rec, filter)) return true;
    if (rows.length === limit) {
      more = true;
      return false;
    }
    rows.push({ id: String(off), rec });
    return true;
  });
  return { events: rows, next: more ? rows[rows.length - 1].id : null };
}

export const ACTIVITY_EXPORT_MAX = 20_000;

/** تصدير العرض المصفّى كله (مو الصفحة المحمّلة فقط) بسقف ACTIVITY_EXPORT_MAX حدث */
export function exportActivity(opts: { filter?: ActivityFilter; format: "json" | "csv"; file?: string; max?: number }): { content: string; count: number; truncated: boolean } {
  const max = opts.max ?? ACTIVITY_EXPORT_MAX;
  const filter = opts.filter ?? {};
  const recs: ActivityRecord[] = [];
  let truncated = false;
  scanBackwards(opts.file ?? activityFile(), undefined, (rec) => {
    if (!matchActivity(rec, filter)) return true;
    if (recs.length >= max) {
      truncated = true;
      return false;
    }
    recs.push(rec);
    return true;
  });
  // BOM في CSV عشان Excel يقرأ العربي صح
  const content = opts.format === "json" ? JSON.stringify(recs, null, 2) : "﻿" + [activityCsvHeader(), ...recs.map(activityCsvRow)].join("\r\n") + "\r\n";
  return { content, count: recs.length, truncated };
}

// ---------------------------------------------------------------- الاحتفاظ والأرشفة

export const DEFAULT_KEEP_DAYS = 90;
const settingsFile = () => path.join(userDataDir(), "activity-settings.json");

export function readKeepDays(): number {
  try {
    const n = JSON.parse(readFileSync(settingsFile(), "utf8")).keepDays;
    return Number.isInteger(n) && n >= 1 && n <= 3650 ? n : DEFAULT_KEEP_DAYS;
  } catch {
    return DEFAULT_KEEP_DAYS;
  }
}

/** يحفظ مدة الاحتفاظ بالأيام (1–3650)؛ غير الصالح يرجّع null */
export function writeKeepDays(days: unknown): number | null {
  if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 3650) return null;
  mkdirSync(path.dirname(settingsFile()), { recursive: true });
  writeFileSync(settingsFile(), JSON.stringify({ keepDays: days }) + "\n");
  return days;
}

const ARCHIVE_RE = /^activity-(\d{4}-(?:0[1-9]|1[0-2]))\.jsonl$/;
export const archiveFile = (month: string) => path.join(userDataDir(), `activity-${month}.jsonl`);
export const isArchiveMonth = (m: unknown): m is string => typeof m === "string" && /^\d{4}-(?:0[1-9]|1[0-2])$/.test(m);

export function listArchives(): { month: string; bytes: number }[] {
  try {
    return readdirSync(userDataDir())
      .flatMap((n) => {
        const m = ARCHIVE_RE.exec(n);
        return m ? [{ month: m[1], bytes: statSync(path.join(userDataDir(), n)).size }] : [];
      })
      .sort((a, b) => b.month.localeCompare(a.month));
  } catch {
    return [];
  }
}

const monthOf = (at: number) => {
  const d = new Date(at);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};

/**
 * ينقل الأسطر الأقدم من keepDays إلى activity-YYYY-MM.jsonl (حسب شهر الحدث، UTC)؛ ما يحذف شي.
 * متزامن عن قصد: ما يتخلله appendActivity من نفس العملية (وإلا يضيع حدث لو تداخلا).
 * الترتيب: الأرشيف يُكتب أولاً ثم الملف الجديد يحلّ مكان القديم؛ لو انقطعت العملية بينهما تتكرر أسطر في الأرشيف ولا يضيع شي.
 * الأسطر التالفة أو بلا وقت تبقى في الملف الحالي. يرجّع عدد الأسطر المؤرشفة.
 */
export function rotateActivity(opts: { keepDays?: number; now?: number; file?: string } = {}): number {
  const file = opts.file ?? activityFile();
  if (!existsSync(file)) return 0;
  const cutoff = (opts.now ?? Date.now()) - (opts.keepDays ?? readKeepDays()) * 86_400_000;
  const tmp = `${file}.rotate.tmp`;
  const dir = path.dirname(file);
  const archives = new Map<string, number>();
  const src = openSync(file, "r");
  const out = openSync(tmp, "w");
  const NL = Buffer.from("\n");
  let archived = 0;
  let ok = false;
  try {
    const keep = (line: Buffer) => void writeSync(out, Buffer.concat([line, NL]));
    const handle = (line: Buffer) => {
      let at: unknown;
      try {
        at = JSON.parse(line.toString("utf8")).at;
      } catch {
        return keep(line);
      }
      if (typeof at !== "number" || at >= cutoff) return keep(line);
      const month = monthOf(at);
      let fd = archives.get(month);
      if (fd === undefined) {
        fd = openSync(path.join(dir, `activity-${month}.jsonl`), "a");
        archives.set(month, fd);
      }
      writeSync(fd, Buffer.concat([line, NL]));
      archived++;
    };
    const buf = Buffer.alloc(1024 * 1024);
    let carry: Buffer = Buffer.alloc(0);
    let pos = 0;
    for (;;) {
      const n = readSync(src, buf, 0, buf.length, pos);
      if (n <= 0) break;
      pos += n;
      const data = carry.length ? Buffer.concat([carry, buf.subarray(0, n)]) : Buffer.from(buf.subarray(0, n));
      let from = 0;
      for (;;) {
        const i = data.indexOf(0x0a, from);
        if (i < 0) break;
        const line = data.subarray(from, i);
        if (line.length) handle(line);
        from = i + 1;
      }
      carry = Buffer.from(data.subarray(from));
    }
    // سطر أخير بلا فاصل: يبقى كما هو (ربما كتابة جارية)
    if (carry.length) writeSync(out, carry);
    if (archived > 0) {
      for (const fd of archives.values()) fsyncSync(fd);
      fsyncSync(out);
    }
    ok = true;
  } finally {
    closeSync(src);
    closeSync(out);
    for (const fd of archives.values()) closeSync(fd);
    if (!ok || archived === 0) rmSync(tmp, { force: true });
  }
  if (archived > 0) renameSync(tmp, file);
  return archived;
}

/**
 * عدّادات الفترة لصفحة النشاط: لكل فئة ولكل مشروع، وملخص (يدوية/تلقائية/رفض/دمج وPR).
 * تنحسب على المرشّح «الأساسي» (التاريخ والبحث والفاعل والمحرّك والجلسة/المهمة) بدون الفئات والمشاريع،
 * عشان الأرقام في الشريط تبقى ثابتة لما تختار منها.
 */
export function countActivity(opts: { filter?: ActivityFilter; file?: string } = {}): ActivityCounts {
  const { groups: _g, projects: _p, group: _gr, project: _pr, type: _t, ...base } = opts.filter ?? {};
  void _g;
  void _p;
  void _gr;
  void _pr;
  void _t;
  const out: ActivityCounts = { total: 0, categories: {}, projects: {}, summary: { manual: 0, auto: 0, rejected: 0, merges: 0 } };
  scanBackwards(opts.file ?? activityFile(), undefined, (rec) => {
    if (typeof base.from === "number" && rec.at < base.from) return false;
    if (!matchActivity(rec, base)) return true;
    out.total++;
    const c = activityCategory(rec);
    if (c) out.categories[c] = (out.categories[c] ?? 0) + 1;
    if (typeof rec.project === "string" && rec.project) out.projects[rec.project] = (out.projects[rec.project] ?? 0) + 1;
    if (c === "approvals-manual") out.summary.manual++;
    else if (c === "approvals-auto") out.summary.auto++;
    else if (c === "approvals-rejected") out.summary.rejected++;
    if (rec.type === "merge-done" || (rec.type === "review-pr" && rec.result === "opened")) out.summary.merges++;
    return true;
  });
  return out;
}
