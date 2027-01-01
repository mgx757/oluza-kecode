import { ENGINES, isReasoningEffort, type Engine, type HistoryEvent, type ReasoningEffort } from "@seework/shared";
import { ASSISTANT_PROMPT } from "./assistantPrompt.js";
import { DRAFT_BLOCK_PROMPT } from "./draftBlock.js";
import { engineSource, scope, type ScopedLogger } from "./log.js";
import type { EngineAdapter, ProjectLaunch } from "./engines/types.js";
import { buildHandoff } from "./handoff.js";
import { takeDelegationContext } from "./delegation.js";
import { seeworkToolsFor } from "./seeworkTools.js";
import { launchMcp } from "./mcpServers.js";
import {
  markEngineFailure,
  TRUST_CHANGED_RUNNING_NOTICE,
  TRUST_CHANGED_IDLE_NOTICE,
  ENGINE_RESTARTED_NOTICE,
  forEngine,
  normalizeModel,
} from "./sessionSupport.js";
import type { EngineState } from "./sessionTypes.js";
import { projectSitesActive } from "./projectPolicy.js";
import type { Session, SessionOptions } from "./session.js";

export async function switchEngine(s: Session, engine: Engine, adapter: EngineAdapter, model: unknown, project: Pick<SessionOptions, "projectLaunch" | "projectTrusted">, effort?: ReasoningEffort) {
  if (engine === s.engine) return;
  const blocked = s.unusable ?? s.workspaceOpBlock;
  if (blocked) throw new Error(blocked);
  if (s.closed || s.restarting || s.busy || s.inFlight || s.waiters.size || s.installProc) {
    throw new Error("انتظر انتهاء العملية الحالية أو أوقفها قبل تبديل المحرّك.");
  }
  if (s.planning && !adapter.setPlanMode) throw new Error("المحرّك لا يدعم وضع التخطيط.");
  const incoming = s.otherEngines[engine] ?? { model: normalizeModel(model), ...(isReasoningEffort(effort) ? { effort } : {}) };
  const next = adapter.setEffort ? incoming : { ...incoming, effort: undefined };
  const engineLog = scope(engineSource(engine), { sessionId: s.id, engine });
  const outgoing = s.engine;
  s.switchingEngine = true;
  s.emitLive({ type: "session", session: s.info() });
  try {
    // Adapters receive their parameters here. Native processes start lazily.
    s.startAdapter(adapter, engineLog, next, project);
    await s.adapter.close();
    if (s.closed) {
      await adapter.close();
      return;
    }
    // leftAt: مكان المحادثة لما ترك المحرّك؛ لو رجعنا له وانستأنفت جلسته ننقل له اللي صار بعده بس
    const leftAt = s.allEvents().length;
    s.otherEngines[outgoing] = { engineSessionId: s.engineSessionId, model: s.model, effort: s.effort, leftAt };
    delete s.otherEngines[engine];
    const back = next.engineSessionId && typeof next.leftAt === "number" && next.leftAt <= leftAt ? next.leftAt : undefined;
    // تبديل ثاني قبل أي رسالة: النقل يبقى من المحرّك اللي اشتغل فعلاً
    const from = s.handoffPending && s.handoffPending.since === undefined ? s.handoffPending.from : outgoing;
    const required = s.handoffPending?.required && { required: true as const };
    s.handoffPending = from === engine && !required ? null : { ...required, from, to: engine, until: leftAt, ...(back !== undefined && from === outgoing ? { since: back } : {}) };
    s.handoffSent = null;
    s.currentEngine = engine;
    s.adapter = adapter;
    s.engineLog = engineLog;
    s.log = scope("session", { sessionId: s.id, engine });
    s.projectLaunchFn = project.projectLaunch;
    s.projectTrustedFn = project.projectTrusted;
    s.projectNotices.clear();
    s.commandsCache = [];
    s.files.clearShellRuns();
    s.turnStartedAt = null;
    s.engineSessionId = next.engineSessionId;
    s.model = next.model;
    s.planModel = undefined;
    s.effort = next.effort;
    s.usageBase = { ...s.usage, ...(adapter.reportsCost && s.usage.costUsd === undefined ? { costUsd: 0 } : {}) };
    s.usage = { ...s.usageBase };
    s.engineUsage = {};
    s.context = undefined;
    s.compactReady = false;
    s.status = "idle";
    s.saveMeta();
    s.emitLive({ type: "commands", sessionId: s.id, commands: [] });
    const label = ENGINES.find((entry) => entry.id === engine)?.label ?? engine;
    const handoff = !!s.handoffPending && (!!s.handoffPending.required || s.handoffEnabledFn());
    s.publish({ type: "notice", sessionId: s.id, text: next.engineSessionId
      ? handoff
        ? `تم تبديل المحرّك إلى ${label}. سيستأنف سياقه السابق، وينتقل إليه ما حدث بعده مع أول رسالة.`
        : `تم تبديل المحرّك إلى ${label}. سيستأنف المحرّك سياقه السابق مع بقاء سجل المحادثة.`
      : handoff
        ? `تم تبديل المحرّك إلى ${label}. ينتقل إليه سياق المحادثة مع أول رسالة.`
        : `تم تبديل المحرّك إلى ${label}. سجل المحادثة محفوظ، وسيبدأ المحرّك بسياقه الخاص.` });
  } catch (err) {
    if (s.adapter !== adapter) {
      try { await adapter.close(); } catch (closeError) { engineLog.warn("تعذّر إغلاق المحرّك", { err: closeError }); }
    }
    throw markEngineFailure(err);
  } finally {
    s.switchingEngine = false;
    s.emitLive({ type: "session", session: s.info() });
    s.drainQueue();
  }
}

/**
 * نص نقل السياق للمحرّك الجديد، مرة وحدة: المحوّل يناديها وهو يبني أول رسالة (بعد ما يعرف هل انستأنفت جلسته).
 * ينكتب سطر handoff في السجل بالنص نفسه اللي انرسل. "" = ما فيه نقل (معطّل، أو ما فيه شي ينتقل)
 */
export function takeHandoff(s: Session): string {
  const handoff = takeSwitchHandoff(s);
  // نتيجة تفويض من الواجهة تنتظر: تنضاف بعد نقل السياق (لو فيه) وقبل رسالة المستخدم
  const delegation = takeDelegationContext(s);
  return [handoff, delegation].filter(Boolean).join("\n\n");
}

function takeSwitchHandoff(s: Session): string {
  const p = s.handoffPending;
  if (!p) return "";
  s.handoffPending = null;
  const replaces = s.handoffReplacesSent;
  s.handoffReplacesSent = false;
  s.saveMeta();
  if (!p.required && !s.handoffEnabledFn()) return "";
  let events: HistoryEvent[];
  try {
    events = s.allEvents().slice(p.since ?? 0, p.until);
  } catch (err) {
    s.log.warn("تعذّرت قراءة السجل لنقل السياق؛ يبدأ المحرّك بدونه", { err });
    return "";
  }
  const h = buildHandoff({ events, pendingPlan: s.pendingPlan?.text }, { from: p.from, to: p.to, since: p.since !== undefined, moved: s.movedAt !== undefined && (p.since ?? 0) < s.movedAt });
  if (!h) return "";
  s.handoffSent = p;
  s.log.info("انتقل سياق المحادثة إلى المحرّك الجديد", { data: { from: p.from, to: p.to, messages: h.messages, chars: h.chars, since: p.since !== undefined } });
  s.publish({ type: "handoff", sessionId: s.id, from: p.from, to: p.to, messages: h.messages, chars: h.chars, text: h.text, ...(p.since !== undefined ? { since: true as const } : {}), ...(replaces ? { replaces: true as const } : {}) });
  return h.text;
}

/**
 * الرسالة اللي معها السياق فشلت والوكيل ما رد بشي: السياق يرجع ينتظر الرسالة الجاية.
 * لو رد أو بدأ يشتغل فهو وصله، وإعادته تكرار
 */
export function rearmHandoff(s: Session) {
  const sent = s.handoffSent;
  if (!sent || s.handoffPending) return;
  const events = s.allEvents();
  const last = events.map((e) => e.type).lastIndexOf("user-text");
  if (events.slice(last + 1).some((e) => !QUIET.has(e.type))) {
    // وصله: فشل رسالة بعدها ما يرجّعه
    s.handoffSent = null;
    return;
  }
  s.handoffPending = sent;
  s.handoffSent = null;
  s.handoffReplacesSent = true;
  s.saveMeta();
}
const QUIET = new Set<string>(["handoff", "notice", "error", "turn-done", "models"]);

export function startAdapter(s: Session, adapter: EngineAdapter, log: ScopedLogger, state: NonNullable<EngineState>, project: Pick<SessionOptions, "projectLaunch" | "projectTrusted">) {
  adapter.start({
    cwd: s.cwd, uploadsDir: s.uploadsDir, log, resumeId: state.engineSessionId,
    ...(s.importedFrom && s.importedFrom === state.engineSessionId ? { fork: true } : {}),
    planMode: s.planning, effort: state.effort, ...(state.model ? { model: state.model } : {}),
    ...(project.projectLaunch ? { project: () => s.adapter === adapter ? s.projectLaunch() : null } : {}),
    ...(project.projectTrusted ? { projectTrusted: () => s.adapter === adapter && s.projectTrusted() } : {}),
    memory: () => (s.adapter === adapter ? [s.workspace.assistant ? ASSISTANT_PROMPT : "", s.memoryText(), s.outputStyleFn(), DRAFT_BLOCK_PROMPT].filter(Boolean).join("\n\n") : ""),
    ...(s.workspace.assistant ? { appOnly: true } : {}),
    projectChecks: () => {
      if (s.adapter !== adapter || s.workspace.scratch) return null;
      const c = s.checksConfig();
      const ready = c.configured && c.commands.length > 0;
      return { ready, looped: ready && c.auto && c.fix === true };
    },
    mcpBridge: {
      names: () => (s.adapter === adapter && s.mcpGate ? launchMcp().map((l) => l.name) : []),
      tools: async (name) => s.mcpGate?.tools(s, name) ?? [],
      call: async (name, tool, args, signal) => s.mcpGate?.call(s, name, tool, args, signal) ?? { content: [], isError: true },
    },
    handoff: () => (s.adapter === adapter ? s.takeHandoff() : ""),
    seeworkTools: () => (s.adapter === adapter ? seeworkToolsFor(s) : null),
    mcpServers: () => (s.adapter === adapter ? launchMcp() : []),
    contextLimit: () => s.contextLimitFn(),
    projectEnv: () => (s.adapter === adapter && !s.planning ? s.secrets("agent") : {}),
    askSensitiveReads: () => s.approvalMode !== "full",
    askWebFetch: () => projectSitesActive(s),
  }, s.engineHost(adapter));
}

/** «إعادة التشغيل الآن»: تقفل عملية المحرّك، والرسالة الجاية تشغّل عملية جديدة وتستأنف نفس المحادثة */
export async function restartEngine(s: Session) {
  if (s.closed) throw new Error("انتهت الجلسة.");
  const blocked = s.unusable ?? s.workspaceOpBlock;
  if (blocked) throw new Error(blocked);
  if (s.busy) throw new Error("انتظر حتى ينتهي الدور الحالي (أو أوقفه)، ثم أعد التشغيل.");
  if (!s.adapter.restart) throw new Error("المحرّك لا يدعم إعادة التشغيل.");
  if (s.restarting) return;
  s.restarting = true;
  try {
    await s.adapter.restart();
  } finally {
    s.restarting = false;
  }
  s.drainQueue();
  s.log.info("أعاد المستخدم تشغيل المحرّك");
  s.publish({ type: "notice", sessionId: s.id, text: forEngine(ENGINE_RESTARTED_NOTICE, s.engine) });
}

/** إعدادات المشروع لتشغيل جديد لعملية المحرّك؛ أي فشل = بدونها (أأمن من إننا نوقف الجلسة) */
export function projectLaunch(s: Session): ProjectLaunch | null {
  if (!s.projectLaunchFn) return null;
  try {
    const r = s.projectLaunchFn({ sessionId: s.id, cwd: s.cwd, originalDir: s.workspace.originalDir, log: s.log });
    for (const text of r.notices) {
      if (s.projectNotices.has(text)) continue;
      s.projectNotices.add(text);
      s.publish({ type: "notice", sessionId: s.id, text });
    }
    return r.launch;
  } catch (err) {
    s.log.warn("تعذّر تجهيز إعدادات المشروع؛ يعمل Claude بدونها", { err });
    s.publish({ type: "notice", sessionId: s.id, text: `تعذّر تجهيز إعدادات المشروع، فيعمل Claude بدونها: ${(err as Error).message}` });
    return null;
  }
}

/** قرار الثقة الحالي للمجلد الأصلي؛ أي خطأ = غير موثوق */
export function projectTrusted(s: Session): boolean {
  try {
    return s.projectTrustedFn?.(s.workspace.originalDir) === true;
  } catch (err) {
    s.log.warn("تعذّرت قراءة قرار الثقة؛ يُعتبر المجلد غير موثوق", { err });
    return false;
  }
}

/** تغيّر قرار الثقة لمجلد الجلسة: سطر في السجل، ومعه زر إعادة التشغيل لو العملية شغّالة بالإعدادات القديمة */
export function trustChanged(s: Session) {
  if (s.closed || !(s.projectLaunchFn || s.projectTrustedFn) || s.unusable) return;
  if (s.adapter.engineRunning?.()) s.publish({ type: "notice", sessionId: s.id, text: forEngine(TRUST_CHANGED_RUNNING_NOTICE, s.engine), action: "restart-engine" });
  else s.publish({ type: "notice", sessionId: s.id, text: TRUST_CHANGED_IDLE_NOTICE });
}

/**
 * وكيل ACP مضاف تعدّل أمره أو انحذف من الإعدادات: العملية الشغّالة (لو فيه) لسا بالأمر القديم،
 * فنكتب سطراً بزر إعادة التشغيل بدل ما نقطع دوراً شغّالاً. الرسالة الجاية بعد إعادة التشغيل تستخدم التعريف الجديد.
 */
export function agentChanged(s: Session, removed: boolean) {
  if (s.closed || s.unusable || !s.adapter.engineRunning?.()) return;
  const text = removed
    ? "حُذف هذا الوكيل من إدارة المحرّكات، والعملية الجارية ما زالت تعمل بأمره القديم. أعد التشغيل لإيقافها."
    : "تغيّر أمر تشغيل هذا الوكيل، والعملية الجارية ما زالت تعمل بالأمر القديم. أعد التشغيل لتطبيق الجديد.";
  s.publish({ type: "notice", sessionId: s.id, text, action: "restart-engine" });
}
