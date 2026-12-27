import { ENGINES, SHELL_TOOLS, type Engine, type HistoryEvent } from "@seework/shared";
import { redactSecrets } from "./log.js";

/**
 * نقل سياق المحادثة لمحرّك جديد لما يتبدّل المحرّك. حتمي ومجاني: يُبنى من سجل الجلسة نفسه بدون أي نموذج.
 *
 * ينتقل: المهمة الأصلية، آخر خطة، الملفات اللي تعدّلت وحالتها وأسباب الرفض، الأوامر وحالة خروجها،
 * ورسائل المستخدم مع الرد النهائي للوكيل في كل دور (الأحدث كامل، والأقدم ينقص لو تجاوزنا الحد).
 * ما ينتقل: التفكير، ومخرجات الأدوات، ومحتوى الملفات المقروءة، ومحتوى المرفقات (اسمها بس)، وأي سر (redactSecrets).
 */

/** بداية رسالة تنفيذ الخطة (Session.executePlan)؛ منها نعرف الخطة المعتمدة في السجل */
export const EXECUTE_PLAN_PREFIX = "نفّذ الخطة التالية:";
export const HANDOFF_MAX_CHARS = 24_000;

export interface HandoffThread {
  /** أحداث السجل بالترتيب (كلها، أو اللي صارت بعد ما ترك المحرّك المحادثة لو since) */
  events: readonly HistoryEvent[];
  /** خطة مقترحة تنتظر موافقة المستخدم */
  pendingPlan?: string;
}

export interface HandoffOptions {
  from: Engine;
  to: Engine;
  maxChars?: number;
  /** رجوع لمحرّك كان في المحادثة وجلسته انستأنفت: events = اللي صار بعده بس، وبدون المهمة الأصلية */
  since?: boolean;
  /** جزء من المحادثة صار في مجلد ثاني قبل ما ينقلها المستخدم لهذا المشروع */
  moved?: boolean;
}

export interface Handoff {
  /** النص كاملاً داخل وسم seework_handoff، كما ينرسل للمحرّك */
  text: string;
  /** عدد الرسائل اللي انتقلت (رسائل المستخدم والردود النهائية) */
  messages: number;
  chars: number;
}

export const labelOf = (engine: Engine) => ENGINES.find((e) => e.id === engine)?.label ?? engine;

/** معرّف التفويض لو الحدث من وكيل فرعي */
export const subOf = (e: HistoryEvent): string | undefined => (e as { sub?: string }).sub;

/** قص بعدد المحارف (code points) بدون ما نقطع حرفاً مركّباً من نصفين */
export function clipText(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return `${chars.slice(0, Math.max(0, max - 1)).join("").trimEnd()}…`;
}

const length = (text: string) => Array.from(text).length;

/** قائمة أسطر بحد: نبقي الأحدث ونكتب كم سطر انشال */
function clipLines(lines: string[], max: number): string[] {
  const out: string[] = [];
  let used = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const n = length(lines[i]!) + 1;
    if (used + n > max) {
      out.unshift(`- (${i + 1} older entries omitted)`);
      break;
    }
    used += n;
    out.unshift(lines[i]!);
  }
  return out;
}

interface Turn {
  users: { text: string; files: string[]; steered: boolean; /** عنوان المحادثة اللي أرسل وكيلها الرسالة */ from?: string }[];
  reply: string;
}

/** الأدوار بالترتيب: كل دور ينتهي بـ turn-done، والأخير ممكن ما انتهى (انقطع أو شغّال) */
function turnsOf(events: readonly HistoryEvent[]): Turn[] {
  const turns: Turn[] = [];
  let cur: Turn = { users: [], reply: "" };
  for (const e of events) {
    if (e.type === "user-text") cur.users.push({ text: e.text, files: e.files?.map((f) => f.name) ?? [], steered: !!e.steered, ...(e.from ? { from: e.from.title } : {}) });
    else if (e.type === "assistant-text" && e.text.trim()) cur.reply = e.text;
    else if (e.type === "turn-done") {
      if (cur.users.length || cur.reply) turns.push(cur);
      cur = { users: [], reply: "" };
    }
  }
  if (cur.users.length || cur.reply) turns.push(cur);
  return turns;
}

/** آخر خطة: المقترحة اللي تنتظر، وإلا آخر خطة اعتمدها المستخدم ونفّذها */
function latestPlan(thread: HandoffThread): { text: string; status: "proposed" | "approved" } | null {
  if (thread.pendingPlan?.trim()) return { text: thread.pendingPlan.trim(), status: "proposed" };
  for (let i = thread.events.length - 1; i >= 0; i--) {
    const e = thread.events[i]!;
    // خطة انرسلت لمحرّك ثاني ينفّذها (تفويض) معتمدة بنفس الطريقة
    const text = e.type === "user-text" ? (e.from ? null : e.text) : e.type === "delegation-start" && e.mode === "execute" ? e.task : null;
    if (text?.startsWith(EXECUTE_PLAN_PREFIX)) return { text: text.slice(EXECUTE_PLAN_PREFIX.length).trim(), status: "approved" };
  }
  return null;
}

type Resolution = { approved: boolean; cancelled?: boolean; reason?: string };

function decision(r: Resolution | undefined): string {
  if (!r) return "pending (no decision)";
  if (r.cancelled) return "cancelled";
  if (r.approved) return "approved";
  return r.reason ? `rejected — reason: ${r.reason}` : "rejected";
}

export function fileLines(events: readonly HistoryEvent[], resolved: Map<string, Resolution>): string[] {
  const lines: string[] = [];
  for (const e of events) {
    if (e.type !== "edit-request") continue;
    const status = decision(resolved.get(e.edit.id));
    for (const f of [e.edit, ...(e.edit.more ?? [])]) {
      const action = f.tool === "Delete" ? "delete" : f.tool === "Write" && !f.before ? "create" : "edit";
      lines.push(`- ${f.filePath}${f.movePath ? ` → ${f.movePath}` : ""} (${action}): ${status}`);
    }
  }
  return lines;
}

export function commandLines(events: readonly HistoryEvent[], resolved: Map<string, Resolution>): string[] {
  const exits = new Map<string, { exitCode?: number; failed?: boolean }>();
  for (const e of events) if (e.type === "command-exit") exits.set(e.id, e);
  const lines: string[] = [];
  for (const e of events) {
    if (e.type === "tool-request") {
      const command = e.request.input.command;
      if (typeof command !== "string" || !((SHELL_TOOLS as readonly string[]).includes(e.request.tool) || /shell|bash|terminal|execute/i.test(e.request.tool))) continue;
      const r = resolved.get(e.request.id);
      const exit = exits.get(e.request.id);
      let status = decision(r);
      if (r?.approved) status = exit?.exitCode !== undefined ? `exit ${exit.exitCode}` : exit?.failed ? "failed" : exit ? "completed" : "approved (exit status unknown)";
      lines.push(`- \`${clipText(command.replace(/\s+/g, " ").trim(), 300)}\`: ${status}`);
    } else if (e.type === "install-result") {
      lines.push(`- \`${clipText(e.command, 300)}\` (run by SeeWork): ${e.code !== undefined ? `exit ${e.code}` : e.ok ? "ok" : "failed"}`);
    } else if (e.type === "checks-result") {
      for (const run of e.results) lines.push(`- \`${clipText(run.command, 300)}\` (project check): ${run.code !== undefined ? `exit ${run.code}` : run.ok ? "ok" : "failed"}`);
    }
  }
  return lines;
}

const attachmentsOf = (files: string[]) => (files.length ? ` [attachments: ${files.join(", ")}]` : "");

function renderUser(u: Turn["users"][number], max: number): string {
  const files = attachmentsOf(u.files);
  return `${u.from ? `Agent of another chat ("${u.from}")` : "User"}${u.steered ? " (sent during the turn)" : ""}: ${clipText(u.text.trim(), max)}${files}`;
}

function renderTurn(t: Turn, n: number, max: number | null, original: string | null): string {
  const lines = [`### Turn ${n}`];
  for (const u of t.users) {
    if (original !== null && u.text === original) lines.push(`User: (the original task above)${attachmentsOf(u.files)}`);
    else lines.push(renderUser(u, max ?? Infinity));
  }
  if (t.reply) lines.push(`Agent (final reply): ${clipText(t.reply.trim(), max ?? Infinity)}`);
  return lines.join("\n");
}

const messageCount = (t: Turn) => t.users.length + (t.reply ? 1 : 0);

/** ملخص التفويضات اللي خلصت (الأحداث الخام للوكيل الفرعي ما تنتقل، ملخصها بس) */
function delegationLines(events: readonly HistoryEvent[], max: number): string[] {
  const lines: string[] = [];
  for (const e of events) {
    if (e.type !== "delegation-result") continue;
    const status = e.ok ? "completed" : e.cancelled ? "cancelled" : e.timedOut ? "timed out" : e.interrupted ? "interrupted" : `failed${e.error ? ` — ${clipText(e.error, 200)}` : ""}`;
    const parts = [`- ${labelOf(e.engine)} (${e.mode === "review" ? "review" : "sub-agent task"}): ${status}`];
    if (e.files.length) parts.push(`  files: ${clipText(e.files.map((f) => f.replace(/^- /, "")).join("; "), 600)}`);
    if (e.commands.length) parts.push(`  commands: ${clipText(e.commands.map((c) => c.replace(/^- /, "")).join("; "), 400)}`);
    if (e.text.trim()) parts.push(`  reply: ${clipText(e.text.trim().replace(/\s+/g, " "), max)}`);
    lines.push(parts.join("\n"));
  }
  return lines;
}

/** يبني نص النقل؛ null = ما فيه شي ينتقل */
export function buildHandoff(thread: HandoffThread, opts: HandoffOptions): Handoff | null {
  const max = Math.max(2_000, opts.maxChars ?? HANDOFF_MAX_CHARS);
  // أحداث الوكلاء الفرعيين (sub) ما تنتقل خام: ملخص كل تفويض من delegation-result
  const events = thread.events.filter((e) => e.type !== "handoff" && e.type !== "assistant-thinking" && !subOf(e));
  const turns = turnsOf(events);
  const plan = latestPlan({ ...thread, events });
  const delegations = delegationLines(events, 1_500);
  if (!turns.length && !plan && !delegations.length) return null;

  const resolved = new Map<string, Resolution>();
  for (const e of events) if (e.type === "approval-resolved") resolved.set(e.id, e);

  const from = labelOf(opts.from);
  const sections: string[] = [];
  sections.push(opts.since
    ? `This is what happened in this conversation since you last worked on it. Another coding agent (${from}) continued the work in the meantime.`
    : opts.from === opts.to
      ? "This is a summary of this conversation so far. You are continuing it."
      : `This is a summary of an earlier conversation in this project with another coding agent (${from}). You are taking over from it.`);
  if (opts.moved) sections.push("The user moved this conversation here from another folder. Files, changes and commands from before the move belong to that folder: they may not exist in this project, and you should not recreate them unless the user asks.");
  sections.push("Do not re-run the commands listed here. The files on disk are the source of truth: read them before relying on this summary. The user's next message follows after this block.");

  const first = events.find((e): e is Extract<HistoryEvent, { type: "user-text" }> => e.type === "user-text");
  const original = !opts.since && first ? first.text : null;
  if (original !== null) sections.push(`## Original task\n${clipText(original.trim(), Math.floor(max * 0.12))}${attachmentsOf(first?.files?.map((f) => f.name) ?? [])}`);
  if (plan) sections.push(`## Latest plan (${plan.status})\n${clipText(plan.text, Math.floor(max * 0.2))}`);
  const files = fileLines(events, resolved);
  if (files.length) sections.push(`## File changes\n${clipLines(files, Math.floor(max * 0.12)).join("\n")}`);
  const commands = commandLines(events, resolved);
  if (commands.length) sections.push(`## Commands run (exit status only, no output)\n${clipLines(commands, Math.floor(max * 0.12)).join("\n")}`);
  if (delegations.length) sections.push(`## Delegated to other agents (summaries)\n${clipLines(delegations, Math.floor(max * 0.15)).join("\n")}`);

  const open = `<seework_handoff from="${opts.from}" to="${opts.to}">`;
  const close = "</seework_handoff>";
  const fixed = redactSecrets([open, ...sections].join("\n\n"));
  // الأدوار: من الأحدث للأقدم. كامل لو يكفي الحد، وإلا مختصر، وإلا ينشال هو واللي قبله
  let budget = max - length(fixed) - length(close) - 40;
  const rendered: string[] = [];
  let messages = 0;
  let omitted = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i]!;
    const full = redactSecrets(renderTurn(t, i + 1, null, original));
    const short = redactSecrets(renderTurn(t, i + 1, 400, original));
    const pick = length(full) + 2 <= budget ? full : length(short) + 2 <= budget ? short : null;
    if (!pick) {
      omitted = i + 1;
      break;
    }
    budget -= length(pick) + 2;
    rendered.unshift(pick);
    messages += messageCount(t);
  }
  if (omitted) rendered.unshift(`(${omitted} earlier turn${omitted === 1 ? "" : "s"} omitted to fit the size limit)`);
  const body = rendered.length ? `\n\n## Conversation\n${rendered.join("\n\n")}` : "";
  const text = `${fixed}${body}\n${close}`;
  return { text, messages, chars: length(text) };
}
