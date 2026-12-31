// pnpm logs [--errors | --warn] [--day YYYY-MM-DD | --yesterday] [--engine <id>] [--last N]
// آخر 100 سطر من سجل اليوم (أو يوم محدد) بصيغة مقروءة
import { readFileSync } from "node:fs";
import { logsDir } from "./datadir.js";
import { dayString, formatLine, logFilesForDay, type LogRecord } from "./log.js";

export interface LogsOptions {
  day: string;
  /** أقل مستوى يظهر: error = الأخطاء بس، warn = الأخطاء والتحذيرات */
  level?: "error" | "warn";
  engine?: string;
  last: number;
}

const USAGE = `الاستخدام: pnpm logs [--errors | --warn] [--day YYYY-MM-DD | --yesterday] [--engine <المحرّك>] [--last <عدد>]
  --errors       الأخطاء فقط
  --warn         الأخطاء والتحذيرات (منها نتائج فحص المحرّكات غير الجاهزة)
  --day          سجل يوم محدد بدلاً من اليوم
  --yesterday    سجل أمس
  --engine       أسطر محرّك واحد (مثل grok أو claude-code)
  --last         عدد الأسطر الأخيرة (الافتراضي 100)`;

/** يقرأ الوسائط؛ يرجع رسالة خطأ بدل ما يرمي */
export function parseLogsArgs(argv: string[], now = new Date()): LogsOptions | { error: string } {
  const opts: LogsOptions = { day: dayString(now), last: 100 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => argv[++i];
    if (a === "--errors") opts.level = "error";
    else if (a === "--warn" || a === "--warnings") opts.level = "warn";
    else if (a === "--yesterday") opts.day = dayString(new Date(now.getTime() - 24 * 60 * 60 * 1000));
    else if (a === "--day") {
      const d = value();
      if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return { error: "يحتاج --day إلى تاريخ بالصيغة YYYY-MM-DD" };
      opts.day = d;
    } else if (a === "--engine") {
      const e = value();
      if (!e || !/^[\w-]+$/.test(e)) return { error: "يحتاج --engine إلى اسم محرّك مثل grok أو claude-code" };
      opts.engine = e;
    } else if (a === "--last") {
      const n = Number(value());
      if (!Number.isInteger(n) || n < 1 || n > 10_000) return { error: "يحتاج --last إلى عدد بين 1 و10000" };
      opts.last = n;
    } else if (a === "--help" || a === "-h") return { error: USAGE };
    else return { error: `وسيط غير معروف: ${a}\n${USAGE}` };
  }
  return opts;
}

const RANK: Record<string, number> = { debug: 0, info: 1, warn: 2, error: 3 };

/** يفلتر أسطر السجل الخام ويرجعها مقروءة (آخر opts.last سطر) */
export function filterLogLines(lines: string[], opts: LogsOptions): string[] {
  const min = opts.level ? RANK[opts.level] : -1;
  const shown: string[] = [];
  for (const raw of lines) {
    let rec: LogRecord;
    try {
      rec = JSON.parse(raw) as LogRecord;
    } catch {
      // سطر تالف (مثلاً قُطعت الكتابة)؛ نعرضه كما هو إلا مع الفلاتر
      if (!opts.level && !opts.engine) shown.push(raw);
      continue;
    }
    if ((RANK[rec.level] ?? 0) < min) continue;
    if (opts.engine && rec.engine !== opts.engine && rec.source !== `engine:${opts.engine}`) continue;
    shown.push(formatLine(rec));
  }
  return shown.slice(-opts.last);
}

function main() {
  const parsed = parseLogsArgs(process.argv.slice(2));
  if ("error" in parsed) {
    console.log(parsed.error);
    process.exit(parsed.error === USAGE ? 0 : 1);
  }
  const dir = logsDir();
  const files = logFilesForDay(dir, parsed.day);
  if (!files.length) {
    console.log(`لا يوجد سجل ليوم ${parsed.day} في ${dir}`);
    process.exit(0);
  }
  const lines = files.flatMap((f) => readFileSync(f.file, "utf8").split(/\r?\n/).filter(Boolean));
  const filters = [parsed.level === "error" ? "الأخطاء فقط" : parsed.level === "warn" ? "الأخطاء والتحذيرات" : "", parsed.engine ? `المحرّك ${parsed.engine}` : ""].filter(Boolean);
  console.log(`# ${files.map((f) => f.file).join("\n# ")}${filters.length ? `\n# (${filters.join("، ")})` : ""}`);
  const shown = filterLogLines(lines, parsed);
  console.log(shown.length ? shown.join("\n") : "لا توجد أسطر مطابقة.");
}

// يشتغل كأمر بس، مو لما تستورده الاختبارات
if (process.argv[1] && /logs-cli\.[cm]?[jt]s$/.test(process.argv[1])) main();
