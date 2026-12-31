import { useEffect, useState } from "react";
import { composerText as tx } from "./composerLocale";
import { IconClose } from "./icons";
import { applyUpdate, updateBarStep, updateBlockers, useUpdateWaiting, type UpdateAction, type UpdateStage } from "./pwa";
import { num } from "./sessionUi";

/**
 * شريط «تحديث متوفر» لما يتثبّت إصدار جديد من الواجهة (service worker).
 * التحديث يعيد تحميل الصفحة، وصندوق الصادر في الذاكرة بس: لو فيه رسائل ما انرسلت أو دور شغّال
 * ما نعيد التحميل على طول، نبيّن السبب ونطلب تأكيد، أو نأجّل لين يفضى.
 */
export function PwaUpdateBar(props: { outbox: number; running: number; waiting?: boolean; onApply?: () => void }) {
  const live = useUpdateWaiting();
  const waiting = props.waiting ?? live;
  const apply = props.onApply ?? applyUpdate;
  const [stage, setStage] = useState<UpdateStage>("idle");
  const blockers = updateBlockers({ outbox: props.outbox, running: props.running });
  const act = (action: UpdateAction) => {
    const next = updateBarStep(stage, action, blockers.safe);
    if (next.apply) apply();
    else setStage(next.stage);
  };

  // مؤجّل: أول ما يفضى الصندوق وتخلص الأدوار نحدّث
  useEffect(() => {
    if (updateBarStep(stage, "tick", blockers.safe).apply) apply();
  }, [stage, blockers.safe]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!waiting || stage === "dismissed") return null;

  const reasons: string[] = [];
  if (blockers.outbox) reasons.push(tx(`يوجد ${num(blockers.outbox)} من الرسائل أو القرارات لم تُرسل بعد، وستضيع مع إعادة التحميل.`, `${blockers.outbox} message(s) or decision(s) haven't been sent yet and will be lost on reload.`));
  if (blockers.running) reasons.push(tx(`يوجد ${num(blockers.running)} من الأدوار قيد التشغيل الآن.`, `${blockers.running} turn(s) are running right now.`));

  return (
    <div className="pwa-update-bar" role="status">
      {stage === "confirm" && !blockers.safe ? (
        <>
          <div className="pwa-update-text">
            <strong>{blockers.outbox ? tx("توجد رسائل لم تُرسل", "Unsent messages") : tx("يوجد دور قيد التشغيل", "A turn is running")}</strong>
            {reasons.map((r) => <span key={r}>{r}</span>)}
          </div>
          <div className="pwa-update-actions">
            <button type="button" className="btn small primary" onClick={() => act("defer")}>{tx("حدّث عند الانتهاء", "Update when done")}</button>
            <button type="button" className="btn small danger-solid" onClick={() => act("force")}>{tx("حدّث الآن", "Update now")}</button>
            <button type="button" className="btn small" onClick={() => act("cancel")}>{tx("إلغاء", "Cancel")}</button>
          </div>
        </>
      ) : stage === "deferred" ? (
        <>
          <span className="pwa-update-text">{tx("سيتحدّث تلقائياً بمجرد إرسال الرسائل وانتهاء الأدوار.", "Will update automatically once messages are sent and turns finish.")}</span>
          <div className="pwa-update-actions">
            <button type="button" className="btn small" onClick={() => act("cancel")}>{tx("إلغاء", "Cancel")}</button>
          </div>
        </>
      ) : (
        <>
          <span className="pwa-update-text">{tx("تحديث متوفر لواجهة SeeWork.", "A SeeWork update is available.")}</span>
          <div className="pwa-update-actions">
            <button type="button" className="btn small primary" onClick={() => act("update")}>{tx("تحديث", "Update")}</button>
            <button type="button" className="icon-btn small" aria-label={tx("لاحقاً", "Later")} title={tx("لاحقاً", "Later")} onClick={() => act("dismiss")}>
              <IconClose size={16} />
            </button>
          </div>
        </>
      )}
    </div>
  );
}
