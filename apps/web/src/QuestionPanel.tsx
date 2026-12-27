import type { ReactNode, Ref } from "react";
import { composerText as tx } from "./composerLocale";
import { SW_BTN_PRIMARY, SW_LABEL } from "./seework/cardUi";

/** سهم ممتد: «التالي» مع اتجاه القراءة، و«رجوع» عكسه (الاتجاه من الصفحة في commandComposer.css) */
function LongArrow({ back = false }: { back?: boolean }) {
  return (
    <svg className={`q-long-arrow${back ? " back" : ""}`} width="34" height="14" viewBox="0 0 34 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M1 7h31M26 1.5 32 7l-6 5.5" />
    </svg>
  );
}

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
  return (
    <section ref={props.panelRef} tabIndex={-1} role="group" aria-label={tx("سؤال من الوكيل", "Question from the agent")} className="q-dock sw-bidi" data-arming={props.arming ? "" : undefined}>
      {props.source}
      <div className="q-dock-body" key={page}>{props.children}</div>
      {props.note}
      {(total > 1 || props.showSend) && (
        <footer className="q-dock-foot">
          {total > 1 && (
            <button type="button" className="q-arrow" disabled={page === 0} title={tx("رجوع", "Back")} aria-label={tx("رجوع", "Back")} onClick={() => props.onPage(page - 1)}>
              <LongArrow back />
            </button>
          )}
          <span className="q-dock-gap">
            {total > 1 && <span aria-live="polite">{tx(`${page + 1} من ${total}`, `${page + 1} of ${total}`)}</span>}
            {last && total > 1 && missing >= 0 && missing !== page && (
              <button type="button" className={`q-missing ${SW_LABEL}`} onClick={() => props.onPage(missing)}>{tx(`باقي السؤال ${missing + 1}`, `Question ${missing + 1} is unanswered`)}</button>
            )}
          </span>
          {!last ? (
            <button type="button" className="q-arrow" title={tx("التالي", "Next")} aria-label={tx("التالي", "Next")} onClick={() => props.onPage(page + 1)}>
              <LongArrow />
            </button>
          ) : props.showSend ? (
            <button type="button" className={SW_BTN_PRIMARY} disabled={!props.canSend} onClick={props.onSend}>{tx("إرسال", "Send")}</button>
          ) : null}
        </footer>
      )}
    </section>
  );
}
