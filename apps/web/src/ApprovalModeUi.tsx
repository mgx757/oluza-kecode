import { useSeework } from "./seework/ui";
import { Ms } from "./seework/Ms";
import { useRef, useState } from "react";
import { APPROVAL_MODES, type ApprovalMode } from "@seework/shared";
import { modeInfo } from "./approvalMode";
import { IconCheck, IconChevron, IconModeAsk, IconModeFull, IconModePartial } from "./icons";
import { Modal } from "./Modal";
import { useDismiss } from "./useDismiss";
import { ComposerPopover } from "./ComposerPopover";
import { composerText as tx } from "./composerLocale";

const englishModes: Record<ApprovalMode, { label: string; hint: string }> = {
  ask: { label: "Always ask", hint: "Every edit and command requires approval." },
  partial: { label: "Partial access", hint: "Approve workspace reads, searches, and safe edits automatically. Commands and sensitive requests require approval." },
  full: { label: "Full access", hint: "Every edit, command and network request runs without asking, even outside the folder. Like full access in Claude and Codex." },
};

/** نص الوضع بالإنجليزي (للإعدادات وغيرها لما تكون الواجهة إنجليزية) */
export function modeText(mode: ApprovalMode): { label: string; hint: string } {
  return englishModes[mode];
}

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
  const sw = useSeework();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  const info = modeInfo(props.mode);
  const label = tx(info.label, englishModes[props.mode].label);
  return (
    <div className="composer-anchor composer-approval" ref={ref}>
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
        {sw ? <Ms n="verified_user" className={`text-[15px] ${props.mode === "full" ? "text-light-error dark:text-dark-error" : props.mode === "partial" ? "text-success" : "text-warning"}`} /> : <span className={`composer-permission-dot mode-${props.mode}`} aria-hidden="true" />}
        <span className="composer-selector-label">{sw ? swModeLabel(props.mode) : label}</span>
        {!sw && <IconChevron size={14} />}
      </button>
      {open && (
        <ComposerPopover className="composer-popover-end" role="menu" aria-label={tx("وضع الموافقات", "Permission modes")}>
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
        </ComposerPopover>
      )}
    </div>
  );
}

/** تأكيد «وصول كامل» (مرة لكل جلسة): وش يسمح، ووش يبقى يسأل. في العمل المباشر تحذير إن التغييرات تروح للمجلد الحقيقي */
export function FullAccessDialog(props: { direct: boolean; folder: string; onConfirm: () => void; onClose: () => void }) {
  return (
    <Modal title={tx("تفعيل الوصول الكامل؟", "Enable full access?")} onClose={props.onClose} className="full-access-dialog">
      <div className="modal-body">
        <p>{tx("كل التعديلات والأوامر وطلبات الشبكة تُقبل بدون سؤال، حتى الحذف وgit push وما برا المجلد، والمواقع اللي سجّلت دخولك فيها في متصفح SeeWork. تظهر الموافقات التلقائية في المحادثة.", "Every edit, command and network request is approved without asking, including deletes, git push, paths outside the folder, and sites you signed in to in the SeeWork browser. Automatic approvals appear in the conversation.")}</p>
        <p className="muted">{tx("أسئلة الوكيل لك تبقى تنتظر جوابك.", "Questions from the agent still wait for your answer.")}</p>
        {props.direct && (
          <p className="note" role="alert">
            {tx("تُطبّق التعديلات فورًا في مجلد مشروعك.", "Changes are applied directly to your project folder.")}{" "}
            <bdi dir="ltr" className="mono">
              {props.folder}
            </bdi>
          </p>
        )}
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn" onClick={props.onClose}>
          {tx("إلغاء", "Cancel")}
        </button>
        <button type="button" className="btn primary" onClick={props.onConfirm}>
          {tx("تفعيل الوصول الكامل", "Enable full access")}
        </button>
      </footer>
    </Modal>
  );
}

/** أسماء أوضاع الموافقة في تصميم SeeWork (يدوي = يسأل دائماً) */
const SW_MODE_NAMES: Record<string, [string, string]> = { ask: ["يدوي", "Manual"], partial: ["جزئي", "Partial"], full: ["كامل", "Full"] };
export const swModeLabel = (mode: string) => tx(...SW_MODE_NAMES[mode]);
