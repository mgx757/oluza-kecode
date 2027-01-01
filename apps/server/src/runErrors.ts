import { randomUUID } from "node:crypto";
import type { RunError } from "@seework/shared";
import { cleanOutput } from "./install.js";
import { getLogger, redactSecrets } from "./log.js";

/**
 * يتابع مخرجات البرامج الشغّالة (عمليات الوكيل في الخلفية وطرفيات المستخدم) ويلقط كتل الأخطاء منها.
 * ما يرسل شي لأي نموذج: تطلع بطاقة للمستخدم، وهو يقرر «أصلحه». والنص يبقى في الذاكرة بس، ما ينحفظ ولا يدخل السجل.
 */

/** أول سطر في خطأ. الكلمة لحالها ما تكفي: «0 errors» و«error handling» مو أخطاء */
const START = [
  /^\s*(?:\[[^\]]{1,40}\]\s*)?(?:Uncaught |Unhandled |Caused by: )?(?:[\w$]+\.)*[A-Z]\w*(?:Error|Exception)(?: \[[\w-]+\])?: \S/,
  /^\s*(?:Uncaught |Unhandled )?Error(?: \[[\w-]+\])?: \S/,
  /^Traceback \(most recent call last\):/,
  /^(?:panic|fatal error): \S/,
  /^thread '.*' panicked at/,
  /^Exception in thread "/,
  /^\s*(?:✘ )?\[ERROR\]\s+\S/,
  /\bInternal server error: \S/,
  /^Failed to compile\b/i,
  /^ERROR in \S/,
  /\berror TS\d+: /,
  /\bUnhandledPromiseRejection\b/,
  /\bEADDRINUSE\b/,
  /^Segmentation fault\b/,
];
const tidy = (raw: string) => cleanOutput(raw).replace(/\s+$/, "").slice(0, MAX_LINE);
const starts = (l: string) => START.some((re) => re.test(l));
/** سطر يكمل الخطأ: مكان، أو مسافة في أوله، أو سبب */
const MAX_BLOCK = 40;
/** كتلة ما جاها سطر بعد كذا = خلصت */
const QUIET_MS = 600;
const MAX_LINE = 400;
const MAX_ERRORS = 5;
/** بايثون: الاسم والسبب في آخر سطر */
const LAST_LINE = /^(?:[\w]+\.)*\w*(?:Error|Exception|Warning|Interrupt)\b.*/;

interface Stream {
  rest: string;
  block: string[];
  timer?: NodeJS.Timeout;
  command?: string;
  /** وقت آخر خطأ لقطناه منها، حتى لو المستخدم تجاهله */
  caught?: number;
}

const title = (lines: readonly string[]) => {
  const first = lines[0]!.trim();
  const named = first.startsWith("Traceback") ? lines.slice(1).find((l) => LAST_LINE.test(l)) : undefined;
  return (named ?? first).trim().slice(0, 200);
};
/** طرفية ويندوز تكسر السطر الأطول من عرضها وتعيد آخر حرف: سطر مكان قوسه ما تقفّل يكمله اللي بعده، فيبقى مسار الملف صحيحاً */
function unwrap(lines: readonly string[]): string[] {
  const out: string[] = [];
  for (const l of lines) {
    const last = out.at(-1);
    if (last && /^\s+at .*\([^)]*$/.test(last) && !/^\s/.test(l)) out[out.length - 1] = last + (last.at(-1) === l[0] ? l.slice(1) : l);
    else out.push(l);
  }
  return out;
}

/** نفس الخطأ بعنوان ذاكرة أو وقت أو رقم سطر مختلف */
const same = (t: string) => t.replace(/0x[\da-f]+/gi, "0x").replace(/\d+/g, "0");

export class RunErrors {
  private readonly streams = new Map<string, Stream>();
  private list: RunError[] = [];
  /** اللي تجاهلها المستخدم ما ترجع في هذي المحادثة */
  private readonly muted = new Set<string>();

  constructor(private readonly changed: (errors: RunError[]) => void, private readonly quietMs = QUIET_MS) {}

  get errors(): RunError[] {
    return this.list;
  }

  /** مخرجات جديدة. key = العملية أو الطرفية، وكل وحدة أسطرها لحالها */
  feed(key: string, chunk: string, command?: string): void {
    const s = this.streams.get(key) ?? { rest: "", block: [], ...(command ? { command } : {}) };
    this.streams.set(key, s);
    const lines = (s.rest + chunk).split("\n");
    s.rest = lines.pop()!.slice(-4000);
    for (const raw of lines) this.line(s, tidy(raw));
    // «Error: …» بدون سطر جديد بعده: ننتظر نفس المدة ثم نعتبره سطراً
    if (!s.block.length && !starts(tidy(s.rest))) return;
    clearTimeout(s.timer);
    s.timer = setTimeout(() => this.flush(s), this.quietMs);
    s.timer.unref();
  }

  private line(s: Stream, l: string) {
    if (!s.block.length) {
      if (starts(l)) s.block.push(l);
      return;
    }
    // خطأ جديد بعد واحد كامل (معه مكانه): كل واحد لحاله
    if (starts(l) && !/^\s*Caused by/.test(l) && s.block.length > 1 && !s.block[0]!.startsWith("Traceback")) {
      this.close(s);
      s.block.push(l);
      return;
    }
    s.block.push(l);
    if (s.block.length >= MAX_BLOCK) this.close(s);
  }

  private flush(s: Stream) {
    const rest = tidy(s.rest);
    s.rest = "";
    if (rest) this.line(s, rest);
    this.close(s);
  }

  private close(s: Stream) {
    clearTimeout(s.timer);
    const lines = unwrap(s.block.splice(0));
    while (lines.length > 1 && !lines.at(-1)!.trim()) lines.pop();
    if (!lines.length) return;
    s.caught = Date.now();
    this.add(title(lines), lines.join("\n"), s.command);
  }

  /** العملية وقفت لحالها بفشل: آخر مخرجاتها هي السبب، إلا لو لقطنا خطأها قبلها بلحظة */
  ended(key: string, code: number | null, tail: string, command: string): void {
    const s = this.streams.get(key);
    this.closed(key);
    if (s?.caught && Date.now() - s.caught < 5000) return;
    this.add(`exit ${code ?? "?"}`, tail, command);
  }

  /** انتهت الطرفية أو العملية: آخر سطر ممكن يكون هو الخطأ */
  closed(key: string): void {
    const s = this.streams.get(key);
    if (s) this.flush(s);
    this.streams.delete(key);
  }

  private add(t: string, log: string, command?: string) {
    const secrets = getLogger().secretValues();
    const name = redactSecrets(t, secrets);
    const key = `${command ?? ""}\n${same(name)}`;
    if (this.muted.has(key)) return;
    const old = this.list.find((e) => `${e.command ?? ""}\n${same(e.title)}` === key);
    const next: RunError = { id: old?.id ?? randomUUID(), ...(command ? { command } : {}), title: name, log: redactSecrets(log, secrets).slice(-6000), count: (old?.count ?? 0) + 1, at: Date.now() };
    this.list = [next, ...this.list.filter((e) => e !== old)].slice(0, MAX_ERRORS);
    this.changed(this.list);
  }

  /** mute = «تجاهل»: ما يرجع لو تكرر. بدونه (أُرسل للوكيل) يرجع لو ما انحل */
  drop(id: unknown, mute: boolean): void {
    const e = this.list.find((x) => x.id === id);
    if (!e) return;
    if (mute) this.muted.add(`${e.command ?? ""}\n${same(e.title)}`);
    this.list = this.list.filter((x) => x !== e);
    this.changed(this.list);
  }

  stop(): void {
    for (const s of this.streams.values()) clearTimeout(s.timer);
    this.streams.clear();
  }
}
