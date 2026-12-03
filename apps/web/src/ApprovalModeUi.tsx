import { useRef, useState } from "react";
import { APPROVAL_MODES, type ApprovalMode } from "@kecode/shared";
import { modeInfo } from "./approvalMode";
import { IconCheck, IconModeAsk, IconModeFull, IconModePartial } from "./icons";
import { Modal } from "./Modal";
import { useDismiss } from "./useDismiss";

export function ModeIcon({ mode, size = 16 }: { mode: ApprovalMode; size?: number }) {
  if (mode === "full") return <IconModeFull size={size} />;
  if (mode === "partial") return <IconModePartial size={size} />;
  return <IconModeAsk size={size} />;
}

/** خيارات الوضع كعناصر قائمة (في حبة مربع الكتابة وفي قائمة ⋯ للجلسة) */
export function ModeOptions(props: { current: ApprovalMode; onPick: (mode: ApprovalMode) => void; disabled?: boolean }) {
  return (
    <>
      {APPROVAL_MODES.map((m) => (
        <button
          key={m.id}
          type="button"
          role="menuitemradio"
          aria-checked={m.id === props.current}
          className={`menu-row mode-row mode-${m.id}`}
          disabled={props.disabled}
          title={m.hint}
          onClick={() => props.onPick(m.id)}
        >
          <ModeIcon mode={m.id} />
          <span className="mode-row-text">
            <span>{m.label}</span>
            <small className="muted">{m.hint}</small>
          </span>
          <span className="menu-check">{m.id === props.current && <IconCheck size={14} />}</span>
        </button>
      ))}
    </>
  );
}

/** حبة صغيرة في شريط مربع الكتابة بجانب زر المحرّك والنموذج: أيقونة لكل وضع، وقائمة الأوضاع الثلاثة */
export function ApprovalModePill(props: { mode: ApprovalMode; disabled?: boolean; onPick: (mode: ApprovalMode) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  const info = modeInfo(props.mode);
  return (
    <div className="engine-menu mode-menu" ref={ref}>
      <button
        type="button"
        className={`tool-btn mode-pill mode-${props.mode}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`وضع الموافقات: ${info.label}`}
        title={`${info.label}: ${info.hint}`}
        disabled={props.disabled}
        onClick={() => setOpen((v) => !v)}
      >
        <ModeIcon mode={props.mode} />
        <span className="mode-pill-label">{info.label}</span>
      </button>
      {open && (
        <div className="menu mode-pop" role="menu" aria-label="وضع الموافقات">
          <ModeOptions
            current={props.mode}
            onPick={(m) => {
              setOpen(false);
              props.onPick(m);
            }}
          />
        </div>
      )}
    </div>
  );
}

/** تأكيد «وصول كامل» (مرة لكل جلسة): وش يسمح، ووش يبقى يسأل. في العمل المباشر تحذير إن التغييرات تروح للمجلد الحقيقي */
export function FullAccessDialog(props: { direct: boolean; folder: string; onConfirm: () => void; onClose: () => void }) {
  return (
    <Modal title="تفعيل الوصول الكامل؟" onClose={props.onClose} className="full-access-dialog">
      <div className="modal-body">
        <p>الوكيل بيعدّل الملفات ويشغّل الأوامر بدون ما يسألك. كل إجراء يظهر في المحادثة كبطاقة «وافق تلقائياً»، والتراجع متاح حيث يتوفر اليوم.</p>
        <p className="muted">يبقى يسألك دائماً عن: أي مسار برا مجلد الجلسة، الحذف والكتابة فوق الملفات، git push وأوامر git الهدّامة، وتعديل مجلد .git.</p>
        {props.direct && (
          <p className="note" role="alert">
            هذي الجلسة تشتغل مباشرة في مجلد مشروعك (بدون نسخة مستقلة)، فأي تغيير يروح للمجلد الحقيقي{" "}
            <bdi dir="ltr" className="mono">
              {props.folder}
            </bdi>{" "}
            فوراً.
          </p>
        )}
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn" onClick={props.onClose}>
          إلغاء
        </button>
        <button type="button" className="btn primary" onClick={props.onConfirm}>
          تفعيل الوصول الكامل
        </button>
      </footer>
    </Modal>
  );
}
