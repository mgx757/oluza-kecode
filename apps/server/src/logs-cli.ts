// pnpm logs [--errors]: آخر 100 سطر من سجل اليوم بصيغة مقروءة
import { readFileSync } from "node:fs";
import { logsDir } from "./datadir.js";
import { dayString, formatLine, logFilesForDay, type LogRecord } from "./log.js";

const LAST = 100;
const errorsOnly = process.argv.includes("--errors");

const dir = logsDir();
const files = logFilesForDay(dir, dayString(new Date()));
if (!files.length) {
  console.log(`لا يوجد سجل لليوم في ${dir}`);
  process.exit(0);
}

const lines = files.flatMap((f) => readFileSync(f.file, "utf8").split(/\r?\n/).filter(Boolean));
const shown: string[] = [];
for (const raw of lines) {
  let rec: LogRecord;
  try {
    rec = JSON.parse(raw) as LogRecord;
  } catch {
    // سطر تالف (مثلاً قُطعت الكتابة)؛ نعرضه كما هو إلا في وضع الأخطاء
    if (!errorsOnly) shown.push(raw);
    continue;
  }
  if (errorsOnly && rec.level !== "error") continue;
  shown.push(formatLine(rec));
}

console.log(`# ${files.map((f) => f.file).join("\n# ")}${errorsOnly ? "\n# (الأخطاء فقط)" : ""}`);
const tail = shown.slice(-LAST);
console.log(tail.length ? tail.join("\n") : "لا توجد أسطر مطابقة.");
