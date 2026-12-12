import { randomUUID } from "node:crypto";
import {
  ASK_TOOL,
  EDIT_TOOLS,
  MAX_PLAN_CHARS,
  PLAN_READ_ONLY,
} from "@kecode/shared";
import { buildEdit, buildEditFromProposals } from "./edit.js";
import { PLAN_TOOLS } from "./engines/planning.js";
import { isClaudeDelegationTool, SUBAGENT_POLICY_DENIED } from "./engines/subagent-policy.js";
import { clip } from "./log.js";
import { parseQuestions } from "./questions.js";
import type { ApprovalDecision, EngineAdapter, EngineHost } from "./engines/types.js";
import { targetFile, RESUME_FAILED_NOTICE, addUsage, definedOnly } from "./sessionSupport.js";
import type { Session } from "./session.js";

/** ما يراه المحوّل منّا: كل ما يطلقه يتحول هنا إلى ServerEvent */
export function engineHost(s: Session, adapter: EngineAdapter): EngineHost {
  const active = () => !s.closed && !s.switchingEngine && s.adapter === adapter;
  return {
    onText: (text, errorCode) => {
      if (!active()) return;
      if (errorCode) s.engineLog.error("خطأ ضمن ردّ المحرّك", { err: text, data: { errorCode } });
      else s.engineLog.content("نص ردّ المحرّك", text);
      s.publish({ type: "assistant-text", sessionId: s.id, text, ...(errorCode ? { errorCode } : {}) });
    },

    onThinking: (text) => {
      if (!active() || !text.trim()) return;
      s.engineLog.content("تفكير المحرّك", text);
      s.publish({ type: "assistant-thinking", sessionId: s.id, text: text.trim() });
    },

    // الملخّص قد يحوي أمراً أو مساراً حساساً، فنسجّل اسم الأداة فقط
    onToolUse: (tool, summary) => {
      if (!active()) return;
      s.log.debug("استخدام أداة", { data: { tool } });
      s.publish({ type: "tool-use", sessionId: s.id, tool, summary });
    },

    /** كل طلب إذن يمر بقيود الجلسة قبل الموافقة التلقائية أو قرار المستخدم. */
    requestApproval: async (req) => {
      if (req.signal.aborted || !active()) return { approved: false, reason: "أُلغي الطلب." };
      if (s.changingMode || (s.planning && (req.kind !== "tool" || !PLAN_TOOLS.includes(req.tool)))) return { approved: false, reason: PLAN_READ_ONLY };
      const { origin } = req;
      const tool = req.kind === "tool" ? req.tool : "edit";
      if (origin?.subagentId !== undefined ||
          (origin?.sessionId !== undefined && origin.sessionId !== s.engineSessionId) ||
          (s.engine === "claude-code" && isClaudeDelegationTool(tool))) {
        s.log.warn("رُفض طلب موافقة من وكيل غير مخوّل", { data: { tool, sourceSessionId: origin?.sessionId, subagentId: origin?.subagentId } });
        return { approved: false, reason: SUBAGENT_POLICY_DENIED };
      }
      const id = randomUUID();
      const input = req.kind === "tool" ? req.input : {};
      // الطلب متعدد الملفات يُسجَّل بأول ملف وعددها
      const file = req.kind === "edit" ? req.files[0]?.filePath : targetFile(input);
      const files = req.kind === "edit" ? req.files.length : undefined;
      const callId = req.kind === "tool" ? req.callId : undefined;
      // سؤال للمستخدم: بطاقة سؤال بدل موافقة (لو شكل المدخلات غريب ينعرض كطلب موافقة عادي)
      const questions = req.kind === "tool" && req.tool === ASK_TOOL ? (parseQuestions(input) ?? undefined) : undefined;
      // الواجهة ما تعرف الطلب إلا بعد إرسال البطاقة؛ قبل كذا الإلغاء صامت
      let announced = false;
      const decision = new Promise<ApprovalDecision>((resolve) => {
        s.waiters.set(id, { resolve, input, tool, file, callId, questions, signal: req.signal });
        s.log.info("طلب موافقة", { data: { tool, file, files } });
        // المحرّك ألغى الطلب بنفسه: نقفل البطاقة في الواجهة كـ "أُلغي" بدل ما تبقى معلّقة
        req.signal.addEventListener("abort", () => {
          if (!s.waiters.delete(id)) return;
          resolve({ approved: false, reason: "أُلغي الطلب." });
          s.logDecision({ tool, file }, "cancelled");
          if (!announced) return;
          s.publish({ type: "approval-resolved", sessionId: s.id, id, approved: false, cancelled: true });
          s.setStatus(s.waitingStatus());
        });
      });

      const isEdit = req.kind === "edit" || (EDIT_TOOLS as readonly string[]).includes(req.tool);
      if (isEdit) {
        try {
          const edit =
            req.kind === "edit"
              ? await buildEditFromProposals(s.cwd, id, req.files)
              : await buildEdit(s.cwd, id, req.tool as (typeof EDIT_TOOLS)[number], req.input);
          // انلغى الطلب أثناء تجهيز الـ diff: ما نعرض بطاقة ما لها قرار
          const waiter = s.waiters.get(id);
          if (!waiter) return decision;
          waiter.auto = { kind: "edit", files: [edit, ...(edit.more ?? [])].map((change) => ({
            filePath: change.filePath,
            movePath: change.movePath,
            raw: change.raw !== undefined,
            delete: change.tool === "Delete",
          })) };
          announced = true;
          s.publish({ type: "edit-request", sessionId: s.id, edit });
        } catch (err) {
          const waiter = s.waiters.get(id);
          // الوصول الكامل: تعديل ما نقدر نعرض له diff (مثل ملف برا المجلد) ينعرض كبطاقة أداة وينقبل مثل أي طلب
          if (waiter && s.approvalMode === "full" && !s.planning) {
            const shown = req.kind === "edit" ? { files: req.files.map((f) => f.filePath) } : input;
            waiter.auto = { kind: "tool", tool, input: shown };
            announced = true;
            s.publish({ type: "tool-request", sessionId: s.id, request: { id, tool, input: shown } });
          } else {
            s.waiters.delete(id);
            s.log.warn("تعذّر تجهيز التعديل للموافقة", { err, data: { tool, file } });
            return { approved: false, reason: `تعذّر تجهيز التعديل: ${(err as Error).message}` };
          }
        }
      } else if (questions) {
        announced = true;
        s.publish({ type: "question-request", sessionId: s.id, id, questions });
      } else if (req.kind === "tool") {
        const waiter = s.waiters.get(id);
        if (waiter) waiter.auto = { kind: "tool", tool, input };
        announced = true;
        s.publish({ type: "tool-request", sessionId: s.id, request: { id, tool: req.tool, input } });
      }
      const waiter = s.waiters.get(id);
      if (waiter && s.canAutoApprove(waiter)) {
        await s.approve(id, true);
        return decision;
      }
      s.setStatus(s.waitingStatus());
      return decision;
    },

    onToolDone: (callId, result) => {
      if (!active()) return;
      const commandId = s.commandCalls.get(callId);
      if (commandId) {
        s.commandCalls.delete(callId);
        s.publish({ type: "command-exit", sessionId: s.id, id: commandId,
          ...(typeof result?.exitCode === "number" ? { exitCode: result.exitCode } : {}), ...(result?.failed ? { failed: true } : {}) });
      }
      if (!s.files.hasShellRun(callId)) return;
      void s.files.snapshotAfter(callId);
    },

    onTurnDone: ({ usage, isError, errorMessage, errorCode, models, plan }) => {
      if (!active()) return;
      if (!isError) s.handoffSent = null;
      if (s.planning && s.busy && !s.planInterrupted && !isError && plan?.trim()) {
        if (plan.length <= MAX_PLAN_CHARS) s.pendingPlan = { id: randomUUID(), text: plan.trim() };
        else s.publish({ type: "error", sessionId: s.id, message: "الخطة طويلة جداً. اطلب خطة أقصر." });
      }
      const prevCost = s.usage.costUsd ?? 0;
      // القيم تراكمية من المحوّل؛ أي حقل ما بلّغ عنه يبقى على آخر قيمة معروفة، ونضيفها فوق المحفوظ من قبل
      if (usage) s.engineUsage = { ...s.engineUsage, ...definedOnly(usage) };
      s.usage = addUsage(s.usageBase, s.engineUsage);
      const { costUsd } = s.usage;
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
      if (isError) {
        s.log.error("فشل دور المحرّك", { err: errorMessage, data: { errorCode } });
        s.publish({ type: "error", sessionId: s.id, message: errorMessage ?? "انتهى الدور بخطأ.", engineFailure: true, ...(errorCode ? { errorCode } : {}) });
      }
      if (isError && s.queue.length) s.queuePaused = true;
      s.setStatus("idle");
      s.autoSummary();
      if (!isError) s.autoChecks();
      s.drainQueue();
    },

    onError: (message) => {
      if (!active()) return;
      s.log.error("خطأ من المحوّل", { data: { message } });
      s.turnStartedAt = null;
      s.publish({ type: "error", sessionId: s.id, message, engineFailure: true });
      if (s.queue.length) s.queuePaused = true;
      s.setStatus("error");
    },

    onEnded: () => {
      if (!active()) return;
      // نلغي المعلّق بدون تغيير الحالة: إذا طاح المحرّك بخطأ تبقى error، وإلا نرجع idle
      s.log.info("انتهى تشغيل المحرّك");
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

    onNotice: (text) => {
      if (!active() || s.projectNotices.has(text)) return;
      s.projectNotices.add(text);
      s.publish({ type: "notice", sessionId: s.id, text });
    },

    onResumeFailed: (reason) => {
      if (!active()) return;
      s.log.warn("تعذّر استئناف جلسة المحرّك؛ بدأت جلسة جديدة في نفس المجلد", { data: { reason: clip(reason, 200) } });
      s.engineSessionId = undefined;
      s.saveMeta();
      s.publish({ type: "notice", sessionId: s.id, text: RESUME_FAILED_NOTICE });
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
