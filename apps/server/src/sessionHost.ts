import { rearmHandoff } from "./sessionEngineSwitch.js";
import { randomUUID } from "node:crypto";
import { MAX_PLAN_CHARS } from "@seework/shared";
import { noteOutput } from "./problems.js";
import { clip } from "./log.js";
import type { EngineAdapter, EngineHost } from "./engines/types.js";
import { askApproval } from "./sessionAsk.js";
import { delegationIdle } from "./delegation.js";
import { RESUME_FAILED_NOTICE, addUsage, definedOnly, normalizeModel } from "./sessionSupport.js";
import { classifyEngineError } from "@seework/shared";
import { clearNetworkWait, engineNetwork, networkAlive, resumeAfterNetwork } from "./sessionNetwork.js";
import { endFix } from "./sessionFix.js";
import { costAfterTurn, costDuringTurn } from "./sessionLimit.js";
import { recordTurn } from "./engineStats.js";
import { noteFileRead } from "./fileReads.js";
import { publishMedia } from "./sessionMedia.js";
import { countUnmerged } from "./sessionUnmerged.js";
import { relinkPackages } from "./packages.js";
import { settleAfterTurn } from "./sessionUpdate.js";
import { LiveText } from "./liveText.js";
import { watchQuiet } from "./sessionQuiet.js";
import type { Session } from "./session.js";
import { compactDone, contextCompacted, noteContext } from "./sessionContext.js";

/** ما يراه المحوّل منّا: كل ما يطلقه يتحول هنا إلى ServerEvent */
export function engineHost(s: Session, adapter: EngineAdapter): EngineHost {
  const active = () => !s.closed && !s.switchingEngine && s.adapter === adapter;
  /** خطأ اتصال كتبه المحرّك كرد (Claude): نأجّله لنهاية الدور، لأن الدور ممكن يكمّل لحاله */
  let connectionError: string | undefined;
  const live = new LiveText((at, text) => {
    if (!active() || !s.busy) return;
    networkAlive(s);
    // الكتابة نشاط: التنبيه «ممكن يكون معلّق» ينلغي ويبدأ عدّه من جديد
    if (watchQuiet(s, "assistant-text")) s.emitLive({ type: "session", session: s.info() });
    s.emitLive({ type: "assistant-delta", sessionId: s.id, at, text });
  });
  /** انتهى الدور والنص ما اكتمل: المستخدم شافه ينكتب، فينحفظ اللي وصل */
  const keepPartial = () => {
    const text = live.take();
    if (text.trim()) s.publish({ type: "assistant-text", sessionId: s.id, text: text.trimEnd() });
  };
  return {
    // أثناء التخطيط الخطة تطلع بطاقة، ووسومها ما تنعرض نصاً
    onTextDelta: (delta, first) => {
      if (active() && !s.planning) live.add(delta, first);
    },

    onText: (text, errorCode) => {
      live.clear();
      if (!active()) return;
      if (errorCode && classifyEngineError(text) === "connection_failed") {
        connectionError = text;
        s.engineLog.warn("خطأ اتصال من المحرّك", { data: { errorCode } });
        return;
      }
      if (!errorCode) networkAlive(s);
      if (errorCode) s.engineLog.error("خطأ ضمن ردّ المحرّك", { err: text, data: { errorCode } });
      else s.engineLog.content("نص ردّ المحرّك", text);
      s.publish({ type: "assistant-text", sessionId: s.id, text, ...(errorCode ? { errorCode } : {}) });
    },

    onThinking: (text) => {
      if (!active() || !text.trim()) return;
      networkAlive(s);
      s.engineLog.content("تفكير المحرّك", text);
      s.publish({ type: "assistant-thinking", sessionId: s.id, text: text.trim() });
    },

    // الملخّص قد يحوي أمراً أو مساراً حساساً، فنسجّل اسم الأداة فقط
    onToolUse: (tool, summary) => {
      if (!active()) return;
      networkAlive(s);
      s.log.debug("استخدام أداة", { data: { tool } });
      s.publish({ type: "tool-use", sessionId: s.id, tool, summary });
    },

    onMedia: (media) => {
      if (!active()) return;
      networkAlive(s);
      publishMedia(s, media, s.turnStartedAt ?? 0);
    },

    onFileRead: (callId, file) => {
      if (active()) s.readCalls.set(callId, [...(s.readCalls.get(callId) ?? []), file]);
    },

    /** كل طلب إذن يمر بقيود الجلسة قبل الموافقة التلقائية أو قرار المستخدم. */
    requestApproval: (req) => askApproval(s, req, {
      engine: s.engine,
      planning: () => s.planning,
      active,
      engineSessionId: () => s.engineSessionId,
      // الوكيل الأصلي يطلب تعديلاً أو أمراً والفرعي شغّال (مثلاً Edit مع seework_delegate في نفس الرسالة): البطاقة تنتظر لين يخلص.
      // بدون تفويض ما فيه انتظار (البطاقة تطلع في نفس اللحظة)
      ...(s.delegationRun ? { hold: (signal: AbortSignal) => delegationIdle(s, signal) } : {}),
    }),

    onToolDone: (callId, result) => {
      if (!active()) return;
      if (result?.failed || result?.exitCode) noteOutput(s, result.output);
      const reads = s.readCalls.get(callId);
      s.readCalls.delete(callId);
      if (reads && !result?.failed && !result?.exitCode) for (const file of new Set(reads)) void noteFileRead(s, file);
      const commandId = s.commandCalls.get(callId);
      if (commandId) {
        s.commandCalls.delete(callId);
        s.publish({ type: "command-exit", sessionId: s.id, id: commandId,
          ...(typeof result?.exitCode === "number" ? { exitCode: result.exitCode } : {}), ...(result?.failed ? { failed: true } : {}) });
      }
      if (!s.files.hasShellRun(callId)) return;
      void s.files.snapshotAfter(callId);
    },

    onUsage: (usage) => {
      if (active()) costDuringTurn(s, usage);
    },

    onNetwork: (waiting) => {
      if (active()) engineNetwork(s, waiting);
    },

    onTurnDone: (result) => {
      if (!active()) return live.clear();
      keepPartial();
      const { usage, isError, errorCode, models, plan } = result;
      const errorMessage = result.errorMessage ?? (isError ? connectionError : undefined);
      connectionError = undefined;
      if (!isError) s.handoffSent = null;
      else rearmHandoff(s);
      if (s.planning && s.busy && !s.planInterrupted && !isError && plan?.trim()) {
        if (plan.length <= MAX_PLAN_CHARS) s.pendingPlan = { id: randomUUID(), text: plan.trim() };
        else s.publish({ type: "error", sessionId: s.id, message: "الخطة طويلة جداً. اطلب خطة أقصر." });
      }
      const prevCost = s.usage.costUsd ?? 0;
      // القيم تراكمية من المحوّل؛ أي حقل ما بلّغ عنه يبقى على آخر قيمة معروفة، ونضيفها فوق المحفوظ من قبل
      if (usage) s.engineUsage = { ...s.engineUsage, ...definedOnly(usage) };
      s.usage = addUsage(s.usageBase, s.engineUsage);
      const { costUsd } = s.usage;
      if (s.compacting) return compactDone(s, isError ? errorMessage ?? "انتهى الدور بخطأ." : undefined);
      s.compactReady = !isError;
      // محاولة إكمال ما وصلت للشبكة: ما نكتب لها نهاية دور في المحادثة
      const retried = s.networkTries > 0;
      if (retried && resumeAfterNetwork(s, { ...result, errorMessage })) return;
      const started = s.turnStartedAt;
      s.turnStartedAt = null;
      s.publish({
        type: "turn-done",
        sessionId: s.id,
        usage: s.usage,
        // بدون تكلفة من المحرّك نترك الحقل غير معرّف، لا نخترع 0
        turnCostUsd: !adapter.reportsCost || costUsd === undefined ? undefined : Math.max(0, costUsd - prevCost),
        ...(models?.length ? { models } : {}),
        ...(started !== null ? { durationMs: Math.max(0, Date.now() - started) } : {}),
      });
      s.log.info("انتهى الدور", { data: { isError, inputTokens: s.usage.inputTokens, outputTokens: s.usage.outputTokens, costUsd: s.usage.costUsd, saved: !!s.writer && !s.unsaved } });
      if (!retried && resumeAfterNetwork(s, { ...result, errorMessage })) return;
      recordTurn(s, isError ? { message: errorMessage, code: errorCode } : null, adapter.reportsCost);
      s.turnFailed = isError && !s.stopRequested;
      if (isError) {
        s.log.error("فشل دور المحرّك", { err: errorMessage, data: { errorCode } });
        s.publish({ type: "error", sessionId: s.id, message: errorMessage ?? "انتهى الدور بخطأ.", engineFailure: true, ...(errorCode ? { errorCode } : {}) });
      }
      if (isError && s.queue.length) s.queuePaused = true;
      // الدور خلص والتفويض لسا شغّال (الوكيل ما انتظر نتيجة الأداة): الجلسة تبقى «تعمل» لين يخلص
      s.setStatus(s.delegationRun ? s.waitingStatus() : "idle");
      void countUnmerged(s);
      void relinkPackages(s);
      s.autoSummary();
      costAfterTurn(s);
      if (!isError && s.prFix) s.prFix.done = true;
      if (!isError && s.workspace.conflicts?.length && !s.stopRequested) void settleAfterTurn(s);
      else if (!isError) s.autoChecks();
      else endFix(s);
      s.drainQueue();
    },

    onError: (message) => {
      if (!active()) return live.clear();
      keepPartial();
      s.log.error("خطأ من المحوّل", { data: { message } });
      s.compacting = false;
      clearNetworkWait(s);
      endFix(s);
      recordTurn(s, { message }, adapter.reportsCost);
      s.turnStartedAt = null;
      s.publish({ type: "error", sessionId: s.id, message, engineFailure: true });
      if (s.queue.length) s.queuePaused = true;
      s.setStatus("error");
    },

    onEnded: () => {
      if (!active()) return live.clear();
      keepPartial();
      // نلغي المعلّق بدون تغيير الحالة: إذا طاح المحرّك بخطأ تبقى error، وإلا نرجع idle
      s.log.info("انتهى تشغيل المحرّك");
      // عملية المحرّك طلعت ونحن ننتظر الشبكة: ترجع تشتغل مع رسالة الإكمال
      if (s.networkTimer) return;
      s.networkWait = false;
      s.compacting = false;
      s.turnStartedAt = null;
      s.cancelAll("انتهت الجلسة.");
      if (s.status !== "error") s.setStatus("idle");
    },

    onEngineSessionId: (id) => {
      if (!active() || id === s.engineSessionId) return;
      if (s.engineSessionId !== undefined) {
        s.interruptRevision++;
        if (s.waiters.size) {
          s.cancelAll("تغيّرت جلسة المحرّك.");
          s.setStatus(s.waitingStatus());
        }
      }
      s.engineSessionId = id;
      // المعرّف UUID من المحرّك وليس سراً؛ يفيد لمتابعة الاستئناف في السجل
      s.log.info("حُفظ معرّف جلسة المحرّك للاستئناف", { data: { engineSessionId: id } });
      s.saveMeta();
    },

    onModels: (models) => {
      if (active()) s.emit({ type: "models", engine: s.engine, models });
    },

    onModelReplaced: (model, text) => {
      if (!active()) return;
      s.log.warn("النموذج المختار ما يشتغل؛ كمّلت المحادثة بغيره", { data: { from: s.model ?? "default", to: model } });
      s.model = normalizeModel(model);
      s.saveMeta();
      s.publish({ type: "notice", sessionId: s.id, warn: true, text });
      s.emitLive({ type: "session", session: s.info() });
    },

    onEffortOptionsChanged: () => {
      if (!active()) return;
      const levels = s.adapter.effortOptions?.();
      if (levels && s.resetUnsupportedEffort(levels)) s.saveMeta();
      s.emitLive({ type: "session", session: s.info() });
    },

    onCommands: (commands) => {
      if (!active()) return;
      s.commandsCache = commands;
      s.emitLive({ type: "commands", sessionId: s.id, commands });
    },

    onContext: (used, window) => {
      if (active()) noteContext(s, used, window);
    },

    onCompacted: (before, after) => {
      if (!active()) return;
      const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
      const text = !before ? "انضغط سياق المحادثة." : after ? `انضغط سياق المحادثة: من ${k(before)} إلى ${k(after)} توكن.` : `انضغط سياق المحادثة، وكان ${k(before)} توكن.`;
      contextCompacted(s, after);
      s.publish({ type: "notice", sessionId: s.id, compact: true, text });
    },

    onNotice: (text) => {
      if (!active() || s.projectNotices.has(text)) return;
      s.projectNotices.add(text);
      s.publish({ type: "notice", sessionId: s.id, warn: true, text });
    },

    onResumeFailed: (reason) => {
      if (!active()) return;
      s.log.warn("تعذّر استئناف جلسة المحرّك؛ بدأت جلسة جديدة في نفس المجلد", { data: { reason: clip(reason, 200) } });
      s.engineSessionId = undefined;
      s.saveMeta();
      s.publish({ type: "notice", sessionId: s.id, warn: true, text: RESUME_FAILED_NOTICE });
      // كنا بننقل الفرق بس لأن الجلسة تُستأنف: فشل الاستئناف، فننقل السياق كامل لأول رسالة (أو لإعادة إرسالها)
      const armed = s.handoffPending ?? s.handoffSent;
      if (armed?.since !== undefined) {
        // سطر الفرق انرسل فعلاً للسجل (ما نقدر نسحبه) لكنه ما وصل: النقل الكامل يعلّم إنه حلّ محله
        if (!s.handoffPending) s.handoffReplacesSent = true;
        s.handoffPending = { from: armed.from, to: armed.to, until: armed.until };
        s.handoffSent = null;
      }
    },
  };
}
