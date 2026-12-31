import { composerText as tx } from "./composerLocale";
import { IconCheck } from "./icons";
import type { FeedItem } from "./useServer";

/**
 * خطة الوكيل (أداة update_plan): قائمة خطوات بحالتها. كل تحديث في نفس الدور يحل محل البطاقة نفسها،
 * فتبقى بطاقة وحدة للدور تتحدّث مع شغل الوكيل.
 */
export function AgentPlanCard({ item, live }: { item: Extract<FeedItem, { kind: "plan" }>; live?: boolean }) {
  const done = item.steps.filter((s) => s.status === "completed").length;
  const all = done === item.steps.length;
  return (
    <article className={`edit-card agent-plan ${all ? "approved" : ""}`} aria-label={tx("خطة الوكيل", "Agent plan")}>
      <header className="edit-head">
        <span className="muted">
          <IconCheck size={16} />
        </span>
        <strong className="edit-path">{tx("خطة الوكيل", "Agent plan")}</strong>
        <span className="muted small-text">{tx(`${done} من ${item.steps.length}`, `${done} of ${item.steps.length}`)}</span>
      </header>
      {item.explanation && (
        <p className="agent-plan-why muted small-text">
          <bdi>{item.explanation}</bdi>
        </p>
      )}
      <ol className="agent-plan-steps">
        {item.steps.map((s, i) => (
          <li key={i} className={`agent-plan-step ${s.status}${s.status === "in_progress" && live ? " live" : ""}`} aria-current={s.status === "in_progress" ? "step" : undefined}>
            <span className="agent-plan-mark" aria-hidden="true">
              {s.status === "completed" ? "✓" : s.status === "in_progress" ? "●" : "○"}
            </span>
            <bdi className="agent-plan-text">{s.step}</bdi>
            <span className="sr-only">
              {s.status === "completed" ? tx("تمّت", "done") : s.status === "in_progress" ? tx("جارية", "in progress") : tx("لاحقاً", "pending")}
            </span>
          </li>
        ))}
      </ol>
    </article>
  );
}

/** سطر صغير في المحادثة: الوكيل حفظ نقطة رجوع، أو رجّع الملفات لها */
export function CheckpointLine({ item }: { item: Extract<FeedItem, { kind: "checkpoint" }> }) {
  const label = item.label ? <> · <bdi>{item.label}</bdi></> : null;
  return (
    <p className={`agent-checkpoint muted small-text ${item.action}`} role="note">
      <span className="agent-checkpoint-mark" aria-hidden="true">{item.action === "saved" ? "⚑" : "↺"}</span>
      {item.action === "saved"
        ? tx(`حفظ الوكيل نقطة استعادة ${item.id}`, `The agent saved checkpoint ${item.id}`)
        : tx(`أعاد الوكيل ${item.files ?? 0} ملف إلى نقطة الاستعادة ${item.id}`, `The agent restored ${item.files ?? 0} file(s) to checkpoint ${item.id}`)}
      {label}
    </p>
  );
}
