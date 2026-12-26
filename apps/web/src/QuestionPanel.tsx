import type { ReactNode, Ref } from "react";
import { composerText as tx } from "./composerLocale";
import { Ms } from "./seework/Ms";
import { SW_BTN, SW_BTN_PRIMARY, SW_LABEL, SW_TITLE } from "./seework/cardUi";

/**
 * نافذة سؤال الوكيل فوق مربع الكتابة: سؤال واحد في الصفحة، والتنقل تحت (رجوع / التالي)، والإرسال في آخر صفحة.
 * الحالة كلها عند بطاقة السؤال (Chat.tsx)؛ هذي عرض بس.
 */
export function QuestionPanel(props: {
  panelRef?: Ref<HTMLElement>;
  /** الصفحة الحالية من 0 */
  page: number;
  /** لكل سؤال: تجاوب أو لا */
  answered: boolean[];
  arming: boolean;
  /** زر الإرسال ينعرض (سؤال واحد باختيار واحد يرسل بالضغط على الخيار) */
  showSend: boolean;
  canSend: boolean;
  onPage: (page: number) => void;
  onSend: () => void;
  source?: ReactNode;
  note?: ReactNode;
  children: ReactNode;
}) {
  const { page, answered } = props;
  const total = answered.length;
  const last = page >= total - 1;
  const missing = answered.findIndex((a) => !a);
  const title = total > 1 ? tx(`سؤال ${page + 1} من ${total}`, `Question ${page + 1} of ${total}`) : tx("سؤال من الوكيل", "Question from the agent");
  return (
    <section ref={props.panelRef} tabIndex={-1} role="group" aria-label={tx("سؤال من الوكيل", "Question from the agent")} className="q-dock sw-bidi" data-arming={props.arming ? "" : undefined}>
      <header className="q-dock-head">
        <Ms n="help" className="text-[16px] text-warning" />
        <h3 className={SW_TITLE} aria-live="polite">{title}</h3>
        {props.source}
        {total > 1 && (
          <span className="q-dots">
            {answered.map((a, i) => (
              <button key={i} type="button" className={`q-dot${i === page ? " on" : ""}${a ? " done" : ""}`} aria-label={a ? tx(`السؤال ${i + 1}، تجاوب`, `Question ${i + 1}, answered`) : tx(`السؤال ${i + 1}`, `Question ${i + 1}`)} aria-current={i === page ? "step" : undefined} onClick={() => props.onPage(i)} />
            ))}
          </span>
        )}
      </header>
      <div className="q-dock-body" key={page}>{props.children}</div>
      {props.note}
      {(total > 1 || props.showSend) && (
        <footer className="q-dock-foot">
          {total > 1 && (
            <button type="button" className={SW_BTN} disabled={page === 0} onClick={() => props.onPage(page - 1)}>
              <Ms n="chevron_right" className="text-[15px] ms-flip" />
              {tx("رجوع", "Back")}
            </button>
          )}
          <span className="q-dock-gap">
            {last && total > 1 && missing >= 0 && missing !== page && (
              <button type="button" className={`q-missing ${SW_LABEL}`} onClick={() => props.onPage(missing)}>{tx(`باقي السؤال ${missing + 1}`, `Question ${missing + 1} is unanswered`)}</button>
            )}
          </span>
          {!last ? (
            <button type="button" className={SW_BTN} onClick={() => props.onPage(page + 1)}>
              {tx("التالي", "Next")}
              <Ms n="chevron_left" className="text-[15px] ms-flip" />
            </button>
          ) : props.showSend ? (
            <button type="button" className={SW_BTN_PRIMARY} disabled={!props.canSend} onClick={props.onSend}>{tx("إرسال", "Send")}</button>
          ) : null}
        </footer>
      )}
    </section>
  );
}
