// يلعب دور المحرّك من تسجيل: كل رسالة من SeeWork تطلّع رسائل المحرّك اللي جات بعدها في التسجيل.
// الاستخدام: node player.mjs <تسجيل.json> <مجلد-الجلسة> <ملف-السجل>
//
// المطابقة باسم الطلب وترتيبه (أول prompt، ثاني prompt…)، مو بالمحتوى: SeeWork يقدر يغيّر صياغته بدون ما ينكسر التسجيل.
// رقم الطلب يتبدّل برقمه الحالي. طلب ما هو في التسجيل يرجع له «method not found» وينكتب في السجل، فالاختبار يعرفه.
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [fixture, cwd, logFile] = process.argv.slice(2);
const inJson = (s) => JSON.stringify(s).slice(1, -1);
const { wire } = JSON.parse(readFileSync(fixture, "utf8").replaceAll("{{CWD}}", inJson(cwd)));
const log = (o) => appendFileSync(logFile, JSON.stringify(o) + "\n");

const keyOf = (m) => m.method ?? "(response)";
const isReply = (m) => !m.method && m.id !== undefined;

/** خطوات التسجيل: رسالة SeeWork ثم رسائل المحرّك بعدها */
const steps = [];
const counts = {};
for (const { client, agent } of wire) {
  if (client) {
    const key = keyOf(client);
    counts[key] = (counts[key] ?? 0) + 1;
    steps.push({ key: `${key}#${counts[key]}`, id: client.id, after: [] });
  } else steps.at(-1)?.after.push(agent);
}

const ids = new Map(); // رقم الطلب في التسجيل → رقمه الحين
const held = []; // ردود على طلبات ما وصلت بعد
const seen = {};
const write = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const emit = (m) => {
  if (!isReply(m)) return write(m);
  if (!ids.has(m.id)) return void held.push(m);
  write({ ...m, id: ids.get(m.id) });
};

createInterface({ input: process.stdin })
  .on("line", (line) => {
    const m = JSON.parse(line);
    const key = keyOf(m);
    seen[key] = (seen[key] ?? 0) + 1;
    const step = steps.find((s) => s.key === `${key}#${seen[key]}`);
    log({ got: `${key}#${seen[key]}`, known: !!step, ...(m.method ? { params: m.params } : { result: m.result, error: m.error }) });
    if (!step) {
      if (m.method && m.id !== undefined) write({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Not in the recording" } });
      return;
    }
    if (m.method && m.id !== undefined) ids.set(step.id, m.id);
    for (const h of held.splice(0)) emit(h);
    for (const a of step.after) emit(a);
  })
  .on("close", () => process.exit(0));
