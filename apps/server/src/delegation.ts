import { randomUUID } from "node:crypto";
import {
  ENGINES,
  engineCaps,
  MAX_DELEGATION_TASK,
  PLAN_READ_ONLY,
  isKnownEngine,
  type DelegationMode,
  type DelegationSource,
  type Engine,
  type HistoryEvent,
  type ReviewScope,
} from "@seework/shared";
import { noteOutput } from "./problems.js";
import type { ApprovalDecision, DelegateStdio, EngineAdapter, EngineHost, SeeWorkToolSchema } from "./engines/types.js";
import { recordDelegation } from "./engineStats.js";
import { DelegationCancelled, type DelegationLock } from "./delegationLock.js";
import { EXECUTE_PLAN_PREFIX, HANDOFF_MAX_CHARS, buildHandoff, clipText, commandLines, fileLines, labelOf, subOf } from "./handoff.js";
import type { GhRunner } from "./pr.js";
import { briefMap } from "./projectMap.js";
import { prReviewInput } from "./prReview.js";
import { clip, engineSource, redactSecrets, scope } from "./log.js";
import { REVIEW_READ_ONLY, buildDiff, changesFromHistory, changesFromWorkspace, readInside, reviewPrompt } from "./review.js";
import { publishMedia } from "./sessionMedia.js";
import { askApproval } from "./sessionAsk.js";
import { workspaceChanges } from "./workspace.js";
import { projectSitesActive } from "./projectPolicy.js";
import type { AppDeps } from "./agentApp.js";
import type { Board } from "./taskBoards.js";
import type { Session } from "./session.js";

/**
 * «فوّض لمحرّك ثاني»: وكيل فرعي بمحرّك غير محرّك الجلسة يشتغل داخل الجلسة نفسها (نفس المجلد والسجل والموافقات).
 * أحداثه تنكتب في سجل الجلسة بحقل sub = معرّف التفويض، وكل طلب منه يمر على بطاقات المستخدم بنفس وضع موافقات الجلسة.
 * عمق واحد: الوكيل الفرعي ما ياخذ أداة seework، وطلبات وكلائه الأصليين تنرفض. وكيل فرعي واحد في المجلد في نفس الوقت (DelegationLock).
 */

/** ما يحتاجه التفويض من الخادم */
export interface DelegationDeps {
  lock: DelegationLock;
  /** يتأكد إن المحرّك جاهز للمجلد ويبني له محوّلاً جديداً، أو يرمي سبباً واضحاً (مثل تسجيل الدخول) */
  prepare(engine: Engine, cwd: string): Promise<EngineAdapter>;
  /** الإعدادات العامة وقت الطلب. listProjects: الوكيل ياخذ أداة list_projects */
  prefs(): { allow: boolean; timeoutMin: number; listProjects?: boolean; /** أدوات محادثات المشروع (agentChats.ts) */ /** أداة إدارة التطبيق (agentApp.ts) */ app?: boolean; chats?: boolean };
  /** الوكيل غيّر لوحة مهام: نحدّثها في كل النوافذ */
  tasksChanged?(board: Board, s: Session): void;
  /** إدارة التطبيق نفسه (agentApp.ts) */
  app?: AppDeps;
  /** جلسة ثانية شغّالة الحين في نفس المجلد (غير s) */
  busyElsewhere(s: Session): Session | undefined;
  /** المحرّكات الجاهزة الحين (لوصف الأداة) */
  readyEngines(): Engine[];
  /** أمر خادم MCP المحلي للجلسة (رمز جديد لكل تشغيل)؛ بدونه أو null = المحرّكات اللي تحتاجه ما تاخذ الأداة */
  stdio?(s: Session): DelegateStdio | null;
}

export interface DelegationRun {
  id: string;
  engine: Engine;
  mode: DelegationMode;
  source: DelegationSource;
  startedAt: number;
  abort: AbortController;
  /** ينتهي لما يخلص التشغيل (نجح أو فشل أو أُلغي) */
  done: Promise<void>;
  engineSessionId?: string;
  /** السبب اللي أوقفه (للنتيجة) */
  stop?: "cancelled" | "timeout";
}

export interface DelegationOutcome {
  id: string;
  engine: Engine;
  mode: DelegationMode;
  ok: boolean;
  text: string;
  files: string[];
  commands: string[];
  durationMs: number;
  error?: string;
  cancelled?: true;
  timedOut?: true;
}

export interface DelegateRequest {
  engine: Engine;
  mode: DelegationMode;
  /** نص المهمة (execute)، أو هدف المراجعة (review) */
  task: string;
  source: DelegationSource;
  adapter: EngineAdapter;
  model?: string;
  scope?: ReviewScope;
  lang?: "ar" | "en";
  /** مراجعة طلب دمج: رابطه، وgh اللي يجيبه */
  pr?: { url: string; gh: GhRunner };
}

export const DELEGATION_RUNNING = "يوجد تفويض قيد التشغيل الآن. انتظر حتى ينتهي أو ألغِه.";
export const DELEGATE_TOOL_NAME = "delegate";
export const DELEGATE_SERVER_NAME = "seework";
/** عنوان الشروط في آخر نص المهمة: يطلع للمستخدم في بطاقة الموافقة مثل ما يوصل للوكيل الفرعي */
const DONE_WHEN = "Done when:";
const MAX_CONDITIONS = 10;

/** اسم الجلسة في الرسائل: أول رسالة فيها (مقطوعة) ومحرّكها */
export function sessionLabel(s: Session): string {
  let first = "";
  try {
    const e = s.allEvents().find((x): x is Extract<HistoryEvent, { type: "user-text" }> => x.type === "user-text" && !subOf(x));
    first = e?.text.replace(/\s+/g, " ").trim() ?? "";
  } catch {
    // السجل ما ينقرأ: الاسم من المحرّك بس
  }
  const name = first ? clipText(first, 40) : `جلسة ${s.id.slice(0, 8)}`;
  return `${name} · ${labelOf(s.engine)}`;
}

/** الجلسة تقدر تبدأ تفويض الحين؟ يرمي السبب. fromTool = طلب من وكيل الجلسة أثناء دوره */
export function checkCanDelegate(s: Session, engine: Engine, fromTool: boolean, sameEngine = false) {
  if (s.closed) throw new Error("انتهت الجلسة.");
  const blocked = s.unusable ?? s.workspaceOpBlock;
  if (blocked) throw new Error(blocked);
  if (!isKnownEngine(engine) || !ENGINES.some((e) => e.id === engine && e.available)) throw new Error("المحرّك غير متاح.");
  if (engine === s.engine && !sameEngine) throw new Error("يكون التفويض لمحرّك غير محرّك الجلسة.");
  if (!fromTool) {
    if (s.delegationRun) throw new Error(DELEGATION_RUNNING);
    if (s.busy || s.inFlight || s.waiters.size) throw new Error("الجلسة تعمل الآن. انتظر نهاية الدور، ثم فوّض.");
    if (s.restarting || s.installProc || s.checksRun) throw new Error("انتظر انتهاء العملية الحالية قبل التفويض.");
  }
  const other = s.delegationDeps?.busyElsewhere(s);
  if (other) throw new Error(`جلسة أخرى «${sessionLabel(other)}» تعمل الآن في المجلد نفسه. انتظر حتى تنتهي، ثم فوّض.`);
  const holder = s.delegationDeps?.lock.holder(s.cwd);
  if (holder && holder.id !== s.id) throw new Error(`يوجد تفويض قيد التشغيل في المجلد نفسه من جلسة أخرى «${holder.label()}». انتظر حتى ينتهي.`);
}

/** الأحداث اللي تنتقل للوكيل الفرعي: بدون أحداث الوكلاء الفرعيين الخام (ملخص delegation-result يبقى) */
const parentEvents = (s: Session) => s.allEvents().filter((e) => !subOf(e));

/** رسالة التنفيذ للوكيل الفرعي: السياق (handoff) + خريطة المشروع (ما عنده أداة repo_map) + الخطة المعتمدة + المهمة */
async function executePrompt(s: Session, req: DelegateRequest, task: string): Promise<string> {
  const by = labelOf(s.engine);
  const lang = req.lang === "en" ? "English" : req.lang === "ar" ? "Arabic" : "the language the task is written in";
  const handoff = buildHandoff({ events: parentEvents(s), pendingPlan: s.pendingPlan?.text }, { from: s.engine, to: req.engine });
  const plan = task.startsWith(EXECUTE_PLAN_PREFIX) ? task.slice(EXECUTE_PLAN_PREFIX.length).trim() : null;
  const lines = [
    `You are a sub-agent. Another coding agent (${by}) leads this conversation in SeeWork and delegated the task below to you. You work in the same project folder. Every file edit and command goes through the user's approval.`,
    "Do the task now. Do not delegate it to other agents. When you finish, reply with a short summary: what you changed and in which files, the commands you ran and their results, and anything left undone.",
    `Write the summary in ${lang}.`,
  ];
  if (task.includes(DONE_WHEN)) lines.push(`The task ends with conditions under "${DONE_WHEN}". Check each one yourself, and list each in your summary as met or not met, with how you checked.`);
  if (handoff) lines.push("", handoff.text);
  const map = await briefMap(s.cwd);
  if (map) lines.push("", "## Project map (from git; read the files you need)", map);
  if (plan) lines.push("", "## Approved plan (carry it out)", plan);
  else lines.push("", "## Your task", task);
  return lines.join("\n");
}

/** رسالة المراجعة: تغييرات آخر دور (ومعها تعديلات الوكلاء الفرعيين)، أو كل الجلسة */
async function reviewInput(s: Session, req: DelegateRequest): Promise<{ prompt: string; files: number }> {
  if (req.pr) return prReviewInput(req.pr.url, req.pr.gh, s.cwd, { focus: req.task.trim().slice(0, 2000), lang: req.lang === "en" ? "en" : "ar" });
  const range = req.scope ?? "turn";
  const events = s.allEvents();
  const files =
    range === "session" && s.hasActiveWorktree ? changesFromWorkspace((await workspaceChanges(s.workspace, s.cwd)).files)
    : changesFromHistory(events, range);
  if (!files.length) throw new Error(range === "turn" ? "لم أجد تغييرات في آخر دور لمراجعتها." : "لا توجد تغييرات في الجلسة لمراجعتها.");
  const { diff, omitted } = buildDiff(files);
  const goal = req.task.trim() || [...events].reverse().find((e): e is Extract<HistoryEvent, { type: "user-text" }> => e.type === "user-text" && !subOf(e))?.text;
  const author = labelOf(s.engine);
  const prompt = reviewPrompt({ diff, omitted, scope: range, ...(goal ? { goal: goal.slice(0, 2000) } : {}), author, lang: req.lang === "en" ? "en" : "ar" });
  return { prompt, files: files.length };
}

/** نتيجة التفويض كنص للوكيل (نتيجة الأداة، أو سياق الرسالة الجاية) */
export function formatOutcome(o: DelegationOutcome): string {
  const status = o.ok ? "completed" : o.cancelled ? "cancelled" : o.timedOut ? "timed out" : "failed";
  const lines = [`<seework_delegation engine="${o.engine}" mode="${o.mode}" status="${status}">`];
  lines.push(o.mode === "review"
    ? `${labelOf(o.engine)} reviewed the changes (read-only).`
    : `${labelOf(o.engine)} worked on the delegated task in this folder. The files on disk are the source of truth: read them before relying on this summary.`);
  if (o.error) lines.push(`Error: ${o.error}`);
  if (o.files.length) lines.push("## File changes", ...o.files);
  if (o.commands.length) lines.push("## Commands run (exit status only)", ...o.commands);
  if (o.text.trim()) lines.push(o.mode === "review" ? "## Review" : "## Final reply", o.text.trim());
  lines.push("</seework_delegation>");
  return clipText(redactSecrets(lines.join("\n")), HANDOFF_MAX_CHARS);
}

/**
 * يشغّل التفويض لين ينتهي ويرجع نتيجته (ما يرمي بعد ما يبدأ: الفشل نتيجة ok = false).
 * يرمي قبل البداية لو ما ينفع (السبب واضح للمستخدم أو للوكيل).
 */
export async function runDelegation(s: Session, req: DelegateRequest): Promise<DelegationOutcome> {
  const fromTool = req.source === "tool";
  const task = redactSecrets(req.task.trim());
  let review: { prompt: string; files: number } | null = null;
  try {
    checkCanDelegate(s, req.engine, fromTool, !!req.pr);
    if (task.length > MAX_DELEGATION_TASK) throw new Error("نص المهمة أطول من الحد.");
    if (req.mode === "execute" && !task) throw new Error("اكتب المهمة التي تريد تفويضها.");
    // المراجعة: التغييرات قبل القفل حتى يرجع الرفض على طول
    if (req.mode === "review") review = await reviewInput(s, req);
  } catch (err) {
    await Promise.resolve(req.adapter.close()).catch(() => {});
    throw err;
  }

  const abort = new AbortController();
  const deps = s.delegationDeps;
  const owner = { id: s.id, label: () => sessionLabel(s) };
  let release: () => void = () => {};
  if (deps) {
    try {
      release = await deps.lock.acquire(s.cwd, owner, abort.signal);
    } catch (err) {
      await Promise.resolve(req.adapter.close()).catch(() => {});
      throw err;
    }
  }
  // بعد الانتظار على القفل: الجلسة ممكن تغيّرت
  try {
    if (s.closed) throw new Error("انتهت الجلسة.");
    if (!fromTool && (s.delegationRun || s.busy)) throw new Error(DELEGATION_RUNNING);
  } catch (err) {
    release();
    await Promise.resolve(req.adapter.close()).catch(() => {});
    throw err;
  }

  const id = randomUUID();
  let finish!: () => void;
  const run: DelegationRun = { id, engine: req.engine, mode: req.mode, source: req.source, startedAt: Date.now(), abort, done: new Promise<void>((r) => (finish = r)) };
  s.delegationRun = run;
  const planning = req.mode === "review" || s.planning;
  const log = scope(engineSource(req.engine), { sessionId: s.id, engine: req.engine });
  s.log.info("بدأ تفويض لمحرّك آخر", { data: { from: s.engine, to: req.engine, source: req.source, mode: req.mode, planning, sub: id } });
  s.log.content("نص مهمة التفويض", task);
  s.publish({ type: "delegation-start", sessionId: s.id, id, engine: req.engine, ...(req.model ? { model: req.model } : {}), mode: req.mode, source: req.source, task, by: s.engine, ...(req.pr ? { pr: req.pr.url } : {}) });
  // من الواجهة: الجلسة «تعمل» طول التفويض (الإرسال يروح للانتظار، والإيقاف يلغيه)
  if (!fromTool) s.setStatus("running");
  else s.emitLive({ type: "session", session: s.info() });

  let text = "";
  let error: string | undefined;
  const timeoutMin = deps?.prefs().timeoutMin ?? 30;
  const timer = setTimeout(() => {
    run.stop ??= "timeout";
    abort.abort();
  }, timeoutMin * 60_000);
  try {
    const prompt = review ? review.prompt : await executePrompt(s, req, task);
    // «إيقاف» وهو يجهّز الرسالة
    if (abort.signal.aborted) throw new DelegationCancelled();
    text = await driveSub(s, run, req, prompt, planning, log);
    if (!text) error = req.mode === "review" ? "لم يُرجع المراجِع رداً." : undefined;
  } catch (err) {
    error = run.stop === "timeout" ? `تجاوز التفويض المهلة (${timeoutMin} دقيقة) فأُوقف.` : run.stop === "cancelled" ? "أُلغي التفويض." : (err as Error).message;
  } finally {
    clearTimeout(timer);
    s.cancelAll("انتهى التفويض.", id);
    await Promise.resolve(req.adapter.close()).catch((err) => log.warn("تعذّر إغلاق محرّك التفويض", { err }));
    s.delegationRun = null;
    release();
    finish();
  }

  const sub = s.closed ? [] : s.allEvents().filter((e) => subOf(e) === id);
  const resolved = new Map<string, { approved: boolean; cancelled?: boolean; reason?: string }>();
  for (const e of sub) if (e.type === "approval-resolved") resolved.set(e.id, e);
  const outcome: DelegationOutcome = {
    id, engine: req.engine, mode: req.mode,
    ok: !error && !run.stop,
    text: redactSecrets(text),
    files: fileLines(sub, resolved).map((l) => clip(l, 500)).slice(-100),
    commands: commandLines(sub, resolved).map((l) => clip(l, 500)).slice(-100),
    durationMs: Date.now() - run.startedAt,
    ...(error ? { error } : {}),
    ...(run.stop === "cancelled" ? { cancelled: true as const } : {}),
    ...(run.stop === "timeout" ? { timedOut: true as const } : {}),
  };
  s.log[outcome.ok ? "info" : "warn"]("انتهى التفويض", { data: { from: s.engine, to: req.engine, source: req.source, mode: req.mode, ok: outcome.ok, cancelled: !!outcome.cancelled, timedOut: !!outcome.timedOut, files: outcome.files.length, commands: outcome.commands.length, ms: outcome.durationMs, sub: id } });
  if (s.closed) return outcome;
  recordDelegation(s, outcome, task);
  s.publish({ type: "delegation-result", sessionId: s.id, ...outcome });
  // من الواجهة: النتيجة تنضاف كسياق لأول رسالة للمحرّك الأصلي (مرة وحدة)
  if (!fromTool) s.delegationContext = [s.delegationContext, formatOutcome(outcome)].filter(Boolean).join("\n\n");
  // ما فيه دور شغّال للمحرّك الأصلي (تفويض من الواجهة، أو الوكيل خلص دوره قبل النتيجة): الجلسة ترجع خاملة
  if (s.turnStartedAt === null && !s.waiters.size) s.setStatus("idle");
  else s.emitLive({ type: "session", session: s.info() });
  s.drainQueue();
  return outcome;
}

/** يشغّل المحوّل الفرعي برسالة وحدة ويرجع رده؛ يرمي لو فشل أو أُلغي */
async function driveSub(s: Session, run: DelegationRun, req: DelegateRequest, prompt: string, planning: boolean, log: ReturnType<typeof scope>): Promise<string> {
  const { id } = run;
  let text = "";
  let settle!: { resolve: (t: string) => void; reject: (e: Error) => void };
  const done = new Promise<string>((resolve, reject) => (settle = { resolve, reject }));
  done.catch(() => {});
  const active = () => !s.closed && s.delegationRun === run && !run.abort.signal.aborted;
  const host: EngineHost = {
    onText: (t) => {
      if (!active()) return;
      text += (text && !text.endsWith("\n") ? "\n\n" : "") + t;
      s.publish({ type: "assistant-text", sessionId: s.id, text: t, sub: id });
    },
    onThinking: (t) => {
      if (active() && t.trim()) s.publish({ type: "assistant-thinking", sessionId: s.id, text: t.trim(), sub: id });
    },
    onToolUse: (tool, summary) => {
      if (!active()) return;
      s.log.debug("استخدام أداة (وكيل فرعي)", { data: { tool, sub: id } });
      s.publish({ type: "tool-use", sessionId: s.id, tool, summary, sub: id });
    },
    onMedia: (media) => {
      if (active()) publishMedia(s, media, s.turnStartedAt ?? 0, id);
    },
    requestApproval: async (r): Promise<ApprovalDecision> => {
      if (req.mode === "review") {
        // المراجعة للقراءة فقط دائماً: القراءة داخل المجلد مسموحة، والباقي ينرفض بدون بطاقة
        if (readInside(r, s.cwd) && r.kind === "tool") return { approved: true, input: r.input };
        log.info("رفضت المراجعة أداة (قراءة فقط)", { data: { tool: r.kind === "tool" ? r.tool : "edit", sub: id } });
        return { approved: false, reason: REVIEW_READ_ONLY };
      }
      return askApproval(s, r, { engine: req.engine, sub: id, planning: () => planning, active, engineSessionId: () => run.engineSessionId });
    },
    onToolDone: (callId, result) => {
      if (!active()) return;
      if (result?.failed || result?.exitCode) noteOutput(s, result.output);
      const commandId = s.commandCalls.get(callId);
      if (commandId) {
        s.commandCalls.delete(callId);
        s.publish({ type: "command-exit", sessionId: s.id, id: commandId, sub: id,
          ...(typeof result?.exitCode === "number" ? { exitCode: result.exitCode } : {}), ...(result?.failed ? { failed: true } : {}) });
      }
      if (s.files.hasShellRun(callId)) void s.files.snapshotAfter(callId);
    },
    onTurnDone: (r) => {
      if (r.isError) settle.reject(new Error(r.errorMessage ?? "انتهى دور الوكيل الفرعي بخطأ."));
      else settle.resolve((text.trim() || r.plan?.trim() || "").trim());
    },
    onError: (message) => settle.reject(new Error(message)),
    onEnded: () => settle.reject(new Error("توقف المحرّك الفرعي قبل أن يرد.")),
    onEngineSessionId: (sid) => {
      run.engineSessionId = sid;
    },
    onResumeFailed: () => {},
    onNotice: (t) => log.info("سطر من المحرّك الفرعي", { data: { text: clip(t, 200), sub: id } }),
  };
  const onAbort = () => settle.reject(new DelegationCancelled("أُلغي التفويض."));
  if (run.abort.signal.aborted) onAbort();
  run.abort.signal.addEventListener("abort", onAbort);
  try {
    req.adapter.start({
      cwd: s.cwd, uploadsDir: s.uploadsDir, log, planMode: planning,
      ...(req.model ? { model: req.model } : {}),
      memory: () => s.memoryText(),
      askSensitiveReads: () => s.approvalMode !== "full",
      askWebFetch: () => projectSitesActive(s),
    }, host);
    await req.adapter.send(prompt, []);
    return await done;
  } finally {
    run.abort.signal.removeEventListener("abort", onAbort);
    if (run.abort.signal.aborted) await req.adapter.interrupt().catch(() => {});
  }
}

/** يلغي التفويض الشغّال (المحرّك الفرعي ينقفل والنتيجة «أُلغي») */
export function cancelDelegation(s: Session) {
  const run = s.delegationRun;
  if (!run) return;
  run.stop ??= "cancelled";
  run.abort.abort();
}

/** ينتظر لين ما يكون فيه تفويض شغّال (طلبات الأصلي أثناء الفرعي تنحجز) */
export async function delegationIdle(s: Session, signal: AbortSignal) {
  while (s.delegationRun && !signal.aborted && !s.closed) {
    const { done } = s.delegationRun;
    await new Promise<void>((resolve) => {
      const stop = () => resolve();
      signal.addEventListener("abort", stop, { once: true });
      void done.then(() => {
        signal.removeEventListener("abort", stop);
        resolve();
      });
    });
  }
}

/** سياق التفويض للرسالة الجاية للمحرّك الأصلي (مرة وحدة) */
export function takeDelegationContext(s: Session): string {
  const text = s.delegationContext;
  if (!text) return "";
  s.delegationContext = null;
  s.log.info("أُضيفت نتيجة التفويض إلى رسالة المحرّك الأصلي", { data: { chars: text.length } });
  return text;
}

/** مدخلات أداة seework_delegate بعد التحقق؛ يرمي برسالة للوكيل */
export function parseToolArgs(args: unknown): { engine: Engine; mode: DelegationMode; task: string } {
  const a = (args ?? {}) as Record<string, unknown>;
  const engine = a.engine;
  const mode = a.mode ?? "execute";
  let task = typeof a.task === "string" ? a.task.trim() : "";
  const done = a.done_when ?? [];
  if (!Array.isArray(done) || done.length > MAX_CONDITIONS || done.some((d) => typeof d !== "string")) throw new Error(`done_when must be a list of up to ${MAX_CONDITIONS} strings.`);
  const conditions = (done as string[]).map((d) => d.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (typeof engine !== "string" || !isKnownEngine(engine)) throw new Error("Unknown engine. Use one of the engines listed in the tool description.");
  if (mode !== "execute" && mode !== "review") throw new Error('mode must be "execute" or "review".');
  if (!task) throw new Error("task is required.");
  if (conditions.length) task += `\n\n${DONE_WHEN}\n${conditions.map((c) => `- ${c}`).join("\n")}`;
  if (task.length > MAX_DELEGATION_TASK) throw new Error(`task is longer than ${MAX_DELEGATION_TASK} characters.`);
  return { engine, mode, task };
}

/** وصف أداة seework_delegate للنموذج: المحرّكات الجاهزة الحين بس */
export function delegateToolDescription(s: Session): string {
  const engines = (s.delegationDeps?.readyEngines() ?? []).filter((e) => e !== s.engine);
  const list = engines.length ? engines.map((e) => `"${e}" (${labelOf(e)})`).join(", ") : "none ready right now";
  return [
    "Delegate a task to another coding agent (a different engine) that works in this same folder, then get its result back.",
    'mode "execute": the agent carries out the task (edits and commands go through the user\'s approval). mode "review": it reviews the latest changes read-only.',
    "The user approves each delegation. Only one delegated agent runs at a time. Use it when another engine fits the task better, or for an independent review.",
    `Available engines: ${list}.`,
  ].join(" ");
}

export const DELEGATE_TOOL_SCHEMA: SeeWorkToolSchema = {
  type: "object",
  properties: {
    engine: { type: "string", description: "Engine id to delegate to, from the list in the description." },
    task: { type: "string", description: "The full task for the other agent. It also gets a summary of this conversation and a map of the project." },
    done_when: { type: "array", items: { type: "string", description: "One condition." }, description: "Optional: up to 10 short conditions that show the task is finished. The other agent checks each one and reports on it." },
    mode: { type: "string", enum: ["execute", "review"], description: "execute (default) or review." },
  },
  required: ["engine", "task"],
  additionalProperties: false,
};

/**
 * بطاقة «الوكيل يبي يفوّض»: موافقة المستخدم على كل استدعاء للأداة. ما تدخل أبداً في الموافقة التلقائية
 * (الطلب بدون auto)، ولا حتى في الوصول الكامل
 */
function askDelegation(s: Session, a: { engine: Engine; mode: DelegationMode; task: string }, signal: AbortSignal): Promise<ApprovalDecision> {
  if (signal.aborted) return Promise.resolve({ approved: false, reason: "أُلغي الطلب." });
  const id = randomUUID();
  const decision = new Promise<ApprovalDecision>((resolve) => {
    s.waiters.set(id, { resolve, input: { ...a }, tool: "seework_delegate", signal, engine: s.engine, planning: () => s.planning });
    signal.addEventListener("abort", () => {
      if (!s.waiters.delete(id)) return;
      resolve({ approved: false, reason: "أُلغي الطلب." });
      s.logDecision({ tool: "seework_delegate" }, "cancelled");
      s.publish({ type: "approval-resolved", sessionId: s.id, id, approved: false, cancelled: true });
      s.setStatus(s.waitingStatus());
    });
  });
  s.log.info("طلب تفويض من وكيل الجلسة", { data: { from: s.engine, to: a.engine, mode: a.mode } });
  s.publish({ type: "delegation-request", sessionId: s.id, id, from: s.engine, engine: a.engine, mode: a.mode, task: a.task });
  s.setStatus(s.waitingStatus());
  return decision;
}

export interface ToolReply {
  text: string;
  isError: boolean;
}

/**
 * أداة seework_delegate من وكيل الجلسة: تحقق، ثم بطاقة موافقة، ثم التفويض نفسه، والنتيجة نص يرجع للوكيل.
 * ما ترمي: أي رفض أو فشل نص واضح للوكيل. لو الوكيل ترك الانتظار (signal) قبل النهاية، النتيجة تنضاف للرسالة الجاية
 */
export async function delegateFromTool(s: Session, args: unknown, signal: AbortSignal): Promise<ToolReply> {
  let a: ReturnType<typeof parseToolArgs>;
  try {
    a = parseToolArgs(args);
  } catch (err) {
    return { text: (err as Error).message, isError: true };
  }
  a = { ...a, task: redactSecrets(a.task) };
  const deps = s.delegationDeps;
  if (!deps || !deps.prefs().allow) return { text: "Delegation to other agents is turned off in SeeWork settings.", isError: true };
  if (s.planning) return { text: PLAN_READ_ONLY, isError: true };
  let adapter: EngineAdapter;
  try {
    checkCanDelegate(s, a.engine, true);
    adapter = await deps.prepare(a.engine, s.cwd);
  } catch (err) {
    s.log.warn("رُفض تفويض من وكيل الجلسة قبل البطاقة", { data: { to: a.engine, reason: clip((err as Error).message, 200) } });
    return { text: `Cannot delegate to ${labelOf(a.engine)}: ${(err as Error).message}`, isError: true };
  }
  const decision = await askDelegation(s, a, signal);
  if (!decision.approved) {
    await Promise.resolve(adapter.close()).catch(() => {});
    return { text: `The user did not approve the delegation${decision.reason ? `: ${decision.reason}` : "."}`, isError: true };
  }
  try {
    const outcome = await runDelegation(s, { ...a, source: "tool", adapter });
    const text = formatOutcome(outcome);
    if (signal.aborted && !outcome.cancelled && !s.closed) {
      // الوكيل ما عاد ينتظر (مهلة أداته): النتيجة توصله مع الرسالة الجاية
      s.delegationContext = [s.delegationContext, text].filter(Boolean).join("\n\n");
      s.log.info("ترك الوكيل انتظار التفويض؛ ستُضاف النتيجة إلى الرسالة التالية", { data: { sub: outcome.id } });
    }
    return { text, isError: !outcome.ok };
  } catch (err) {
    return { text: `Delegation failed: ${(err as Error).message}`, isError: true };
  }
}
