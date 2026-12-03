import { useRef, useState } from "react";
import { APPROVAL_MODES, type ApprovalMode } from "@kecode/shared";
import { modeInfo } from "./approvalMode";
import { IconCheck, IconChevron, IconModeAsk, IconModeFull, IconModePartial } from "./icons";
import { Modal } from "./Modal";
import { useDismiss } from "./useDismiss";
import { composerText as tx } from "./composerLocale";

const englishModes: Record<ApprovalMode, { label: string; hint: string }> = {
  ask: { label: "Always ask", hint: "Every edit and command requires approval." },
  partial: { label: "Partial access", hint: "Read, search, and edit inside the workspace. Commands and actions outside the workspace require approval." },
  full: { label: "Full access", hint: "Risky actions still require approval, including deletion, changes outside the workspace, git push, and edits to .git." },
};

export function ModeIcon({ mode, size = 16 }: { mode: ApprovalMode; size?: number }) {
  if (mode === "full") return <IconModeFull size={size} />;
  if (mode === "partial") return <IconModePartial size={size} />;
  return <IconModeAsk size={size} />;
}

/** خيارات الوضع كعناصر قائمة (في حبة مربع الكتابة وفي قائمة ⋯ للجلسة) */
export function ModeOptions(props: { current: ApprovalMode; onPick: (mode: ApprovalMode) => void; disabled?: boolean; composer?: boolean }) {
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
          title={props.composer ? tx(m.hint, englishModes[m.id].hint) : m.hint}
          onClick={() => props.onPick(m.id)}
        >
          <ModeIcon mode={m.id} />
          <span className="mode-row-text">
            <span>{props.composer ? tx(m.label, englishModes[m.id].label) : m.label}</span>
            <small className="muted">{props.composer ? tx(m.hint, englishModes[m.id].hint) : m.hint}</small>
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
  const label = tx(info.label, englishModes[props.mode].label);
  return (
    <div className="composer-anchor" ref={ref}>
      <button
        type="button"
        className="composer-selector"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={tx(`وضع الموافقات: ${label}`, `Permission mode: ${label}`)}
        title={`${label}: ${tx(info.hint, englishModes[props.mode].hint)}`}
        disabled={props.disabled}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={`composer-permission-dot mode-${props.mode}`} aria-hidden="true" />
        <span className="composer-selector-label">{label}</span>
        <IconChevron size={14} />
      </button>
      {open && (
        <div className="composer-popover composer-popover-end" role="menu" aria-label={tx("وضع الموافقات", "Permission modes")}>
          <div className="composer-menu-title">{tx("وضع الموافقات", "Execution permission")}</div>
          <ModeOptions
            composer
            disabled={props.disabled}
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
