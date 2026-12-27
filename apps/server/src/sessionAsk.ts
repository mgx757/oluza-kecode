import { randomUUID } from "node:crypto";
import { ASK_TOOL, EDIT_TOOLS, PLAN_READ_ONLY, type Engine } from "@seework/shared";
import { buildEdit, buildEditFromProposals } from "./edit.js";
import { PLAN_TOOLS } from "./engines/planning.js";
import { isClaudeDelegationTool, SUBAGENT_POLICY_DENIED } from "./engines/subagent-policy.js";
import { parseQuestions } from "./questions.js";
import type { ApprovalDecision, ApprovalRequest } from "./engines/types.js";
import { deniedReason, projectVerdict } from "./projectPolicy.js";
import { targetFile } from "./sessionSupport.js";
import type { Session } from "./session.js";

/**
 * مين يطلب الموافقة: محرّك الجلسة نفسه، أو وكيل فرعي يشتغل بتفويض (sub = معرّف التفويض).
 * البطاقة وقرارها في الجلسة الأصلية نفسها، فالموافقة والرفض من الواجهة بنفس sessionId.
 */
export interface ApprovalCtx {
  /** المحرّك اللي طلب (قيود خاصة بمحرّك، مثل أدوات تفويض Claude الأصلية وموافقات OpenCode) */
  engine: Engine;
  /** معرّف تشغيل التفويض لو الطلب من وكيل فرعي */
  sub?: string;
  /** الطالب يشتغل بوضع التخطيط (قراءة فقط) */
  planning(): boolean;
  /** الطالب لسا حي: محوّله ما انقفل ولا تبدّل */
  active(): boolean;
  /** معرّف جلسة المحرّك الطالب: طلب من جلسة ثانية عنده (وكيل أصلي فرعي) ينرفض */
  engineSessionId(): string | undefined;
  /** ينتظر قبل عرض البطاقة (طلبات الأصلي أثناء تفويض شغّال تنحجز لين يخلص) */
  hold?(signal: AbortSignal): Promise<void>;
}

/** يمر الطلب على قيود الجلسة، ثم الموافقة التلقائية أو بطاقة للمستخدم؛ يرجع لما ينحل */
export async function askApproval(s: Session, req: ApprovalRequest, ctx: ApprovalCtx): Promise<ApprovalDecision> {
  if (req.signal.aborted || !ctx.active()) return { approved: false, reason: "أُلغي الطلب." };
  if (s.changingMode || (ctx.planning() && (req.kind !== "tool" || !PLAN_TOOLS.includes(req.tool)))) return { approved: false, reason: PLAN_READ_ONLY };
  const { origin } = req;
  const tool = req.kind === "tool" ? req.tool : "edit";
  if (origin?.subagentId !== undefined ||
      (origin?.sessionId !== undefined && origin.sessionId !== ctx.engineSessionId()) ||
      (ctx.engine === "claude-code" && isClaudeDelegationTool(tool))) {
    s.log.warn("رُفض طلب موافقة من وكيل غير مخوّل", { data: { tool, sourceSessionId: origin?.sessionId, subagentId: origin?.subagentId, ...(ctx.sub ? { sub: ctx.sub } : {}) } });
    return { approved: false, reason: SUBAGENT_POLICY_DENIED };
  }
  if (ctx.hold) {
    await ctx.hold(req.signal);
    if (req.signal.aborted || !ctx.active()) return { approved: false, reason: "أُلغي الطلب." };
  }
  const id = randomUUID();
  const input = req.kind === "tool" ? req.input : {};
  // الطلب متعدد الملفات يُسجَّل بأول ملف وعددها
  const file = req.kind === "edit" ? req.files[0]?.filePath : targetFile(input);
  const files = req.kind === "edit" ? req.files.length : undefined;
  const callId = req.kind === "tool" ? req.callId : undefined;
  // سؤال للمستخدم: بطاقة سؤال بدل موافقة (لو شكل المدخلات غريب ينعرض كطلب موافقة عادي)
  const questions = req.kind === "tool" && req.tool === ASK_TOOL ? (parseQuestions(input) ?? undefined) : undefined;
  const sub = ctx.sub;
  // بطاقات الوكيل الفرعي تحمل معرّف التفويض ومحرّكه («Grok · فرعي»)
  const tag = sub ? { sub, subEngine: ctx.engine } : {};
  // الواجهة ما تعرف الطلب إلا بعد إرسال البطاقة؛ قبل كذا الإلغاء صامت
  let announced = false;
  const decision = new Promise<ApprovalDecision>((resolve) => {
    s.waiters.set(id, { ...(req.kind === "tool" && req.stdin ? { stdin: true } : {}), resolve, input, tool, file, callId, questions, signal: req.signal, engine: ctx.engine, planning: ctx.planning, ...(sub ? { sub } : {}) });
    s.log.info("طلب موافقة", { data: { tool, file, files, ...(sub ? { sub } : {}) } });
    // المحرّك ألغى الطلب بنفسه: نقفل البطاقة في الواجهة كـ "أُلغي" بدل ما تبقى معلّقة
    req.signal.addEventListener("abort", () => {
      if (!s.waiters.delete(id)) return;
      resolve({ approved: false, reason: "أُلغي الطلب." });
      s.logDecision({ tool, file }, "cancelled");
      if (!announced) return;
      s.publish({ type: "approval-resolved", sessionId: s.id, id, approved: false, cancelled: true, ...(sub ? { sub } : {}) });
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
      s.publish({ type: "edit-request", sessionId: s.id, edit, ...tag });
    } catch (err) {
      const waiter = s.waiters.get(id);
      // الوصول الكامل: تعديل ما نقدر نعرض له diff (مثل ملف برا المجلد) ينعرض كبطاقة أداة وينقبل مثل أي طلب
      if (waiter && s.approvalMode === "full" && !ctx.planning()) {
        const shown = req.kind === "edit" ? { files: req.files.map((f) => f.filePath) } : input;
        waiter.auto = { kind: "tool", tool, input: shown };
        announced = true;
        s.publish({ type: "tool-request", sessionId: s.id, request: { id, tool, input: shown }, ...tag });
      } else {
        s.waiters.delete(id);
        s.log.warn("تعذّر تجهيز التعديل للموافقة", { err, data: { tool, file } });
        return { approved: false, reason: `تعذّر تجهيز التعديل: ${(err as Error).message}` };
      }
    }
  } else if (questions) {
    announced = true;
    s.publish({ type: "question-request", sessionId: s.id, id, questions, ...tag });
  } else if (req.kind === "tool") {
    const waiter = s.waiters.get(id);
    // بدون auto ما تنقبل لحالها، حتى لو تغيّر وضع الموافقات والبطاقة مفتوحة
    if (waiter && !req.always) waiter.auto = { kind: "tool", tool, input };
    announced = true;
    s.publish({ type: "tool-request", sessionId: s.id, request: { id, tool: req.tool, input }, ...tag });
  }
  const waiter = s.waiters.get(id);
  const verdict = waiter && projectVerdict(s, req);
  if (verdict?.action === "deny") {
    const reason = deniedReason(verdict);
    s.log.info("رفضت سياسة المشروع طلباً", { data: { tool, rule: verdict.rule } });
    s.publish({ type: "notice", sessionId: s.id, text: reason });
    s.reject(id, reason);
    return decision;
  }
  if (waiter && s.canAutoApprove(waiter)) {
    await s.approve(id, true);
    return decision;
  }
  s.setStatus(s.waitingStatus());
  return decision;
}
