import { useEffect, useRef, useState } from "react";
import type { ClientCommand } from "@seework/shared";
import { Modal } from "./Modal";
import { CodeList } from "./CodeList";
import { PackageList } from "./PackageList";
import { SecretList } from "./SecretList";
import { composerText as tx, serverText } from "./composerLocale";
import type { PrDraft, PrResult } from "./useServer";
import { EXTERNAL_REL, externalHref } from "./safeUrl";

export const PR_TITLE_MAX = 256;

/** سبب الرفض يطلع تحت النموذج، فنمرّر له */
const reveal = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: "nearest" });

/**
 * نافذة «افتح طلب دمج (PR)»: تطلب التجهيز لما تنفتح، وتعرض المستودع والفرع والأساس للتأكيد،
 * والعنوان والوصف يتعدّلون. ما يصير commit ولا push ولا طلب إلا بزر «افتح الطلب».
 */
export function PrDialog(props: {
  sessionId: string;
  /** وقت فتح النافذة: الردود الأقدم منها ما تنحسب */
  openedAt: number;
  draft?: PrDraft;
  result?: PrResult;
  /** سبب تعطيل الفتح (الجلسة شغّالة، بدون اتصال…)؛ null = متاح */
  blocked: string | null;
  send: (cmd: ClientCommand) => boolean | void;
  onClose: () => void;
}) {
  const { sessionId, send } = props;
  const [title, setTitle] = useState<string | null>(null);
  const [body, setBody] = useState<string | null>(null);
  /** وقت آخر ضغطة «افتح الطلب» (0 = ما انضغط) */
  const [submittedAt, setSubmittedAt] = useState(0);
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    send({ type: "prepare-pr", sessionId });
  }, [send, sessionId]);
  const draft = props.draft && props.draft.at >= props.openedAt ? props.draft : undefined;
  const fresh = props.result && props.result.at >= props.openedAt ? props.result : undefined;
  // نتيجة الفتح = بعد الضغطة؛ غيرها نتيجة التجهيز (فشل قبل ما يجي التجهيز)
  const opened = fresh && submittedAt && fresh.at >= submittedAt ? fresh : undefined;
  const prepareFailed = !draft && fresh && !fresh.ok ? fresh : undefined;
  const pending = submittedAt > 0 && !opened;
  const t = title ?? draft?.title ?? "";
  const b = body ?? draft?.body ?? "";

  /** allow = بصمة الأسرار المعروضة، لو المستخدم اختار يرفع رغمها */
  const submit = (allow?: string) => {
    if (!draft || !t.trim() || props.blocked || pending) return;
    const at = Date.now();
    if (send({ type: "create-pr", sessionId, draftId: draft.draftId, title: t, body: b, ...(allow ? { allow } : {}) }) !== false) setSubmittedAt(at);
  };

  const openedHref = opened?.ok ? externalHref(opened.url) : undefined;
  if (opened?.ok && opened.url) {
    return (
      <Modal title={tx("طلب الدمج", "Pull request")} onClose={props.onClose} className="pr-dialog">
        <div className="modal-body">
          <p role="status">{opened.existed ? tx("يوجد طلب دمج مفتوح من قبل لهذا الفرع، ورُفعت آخر تغييراته:", "A pull request was already open for this branch, and its latest changes were pushed:") : tx("فُتح طلب الدمج:", "The pull request is open:")}</p>
          <p>
            {openedHref ? (
              <a href={openedHref} target="_blank" rel={EXTERNAL_REL} dir="ltr">
                {opened.url}
              </a>
            ) : (
              <bdi dir="ltr">{opened.url}</bdi>
            )}
          </p>
        </div>
        <footer className="modal-foot">
          <button type="button" className="btn primary" onClick={props.onClose}>
            {tx("تم", "Done")}
          </button>
        </footer>
      </Modal>
    );
  }

  return (
    <Modal title={tx("افتح طلب دمج (PR)", "Open a pull request")} onClose={props.onClose} className="pr-dialog">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="modal-body">
          {prepareFailed ? (
            <p className="form-error" role="alert">{serverText(prepareFailed.error)}</p>
          ) : !draft ? (
            <p className="muted" role="status">{tx("جارٍ التجهيز (gh والمستودع)…", "Preparing (gh and the repository)…")}</p>
          ) : (
            <>
              <dl className="pr-facts">
                <dt>{tx("المستودع", "Repository")}</dt>
                <dd><bdi dir="ltr" className="mono">{draft.repo}</bdi></dd>
                <dt>{tx("من الفرع", "From branch")}</dt>
                <dd><bdi dir="ltr" className="mono">{draft.head}</bdi></dd>
                <dt>{tx("إلى", "Into")}</dt>
                <dd><bdi dir="ltr" className="mono">{draft.base}</bdi></dd>
                <dt>{tx("الملفات", "Files")}</dt>
                <dd>{draft.files}</dd>
              </dl>
              <label className="field">
                <span className="field-label">{tx("العنوان", "Title")}</span>
                <input type="text" dir="auto" value={t} maxLength={PR_TITLE_MAX} onChange={(e) => setTitle(e.target.value)} disabled={pending} />
              </label>
              <label className="field">
                <span className="field-label">{tx("الوصف", "Description")}</span>
                <textarea dir="auto" rows={8} value={b} onChange={(e) => setBody(e.target.value)} disabled={pending} />
              </label>
              <p className="muted small-text">
                {tx(
                  `عند التأكيد: تُحفظ التغييرات غير المحفوظة في النسخة في commit بالعنوان على الفرع ${draft.branch}، ويُرفع الفرع إلى origin، ويُفتح الطلب بأداة gh الخاصة بك (بتسجيل دخولك أنت). لا يتغيّر مجلدك الأصلي.`,
                  `On confirm: uncommitted changes in the copy are committed with the title on branch ${draft.branch}, the branch is pushed to origin, and the pull request is opened with your own gh (your sign-in). Your original folder is not changed.`,
                )}
              </p>
              {opened && !opened.ok && (
                <div ref={reveal}>
                  <p className="form-error" role="alert">{serverText(opened.error)}</p>
                  {!!opened.secrets?.length && <SecretList secrets={opened.secrets} />}
                  {!!opened.packages?.length && <PackageList packages={opened.packages} />}
                  {!!opened.code?.length && <CodeList code={opened.code} />}
                </div>
              )}
              {props.blocked && !pending && <p className="form-error">{props.blocked}</p>}
            </>
          )}
        </div>
        <footer className="modal-foot">
          <button type="button" className="btn" onClick={props.onClose}>
            {tx("إلغاء", "Cancel")}
          </button>
          {draft && !!(opened?.secrets?.length || opened?.packages?.length || opened?.code?.length) && opened.fingerprint && (
            <button type="button" className="btn danger" disabled={!t.trim() || !!props.blocked} onClick={() => submit(opened.fingerprint)}>
              {tx("ارفع رغم ذلك", "Push anyway")}
            </button>
          )}
          {draft && (
            <button type="submit" className="btn primary" disabled={!t.trim() || !!props.blocked || pending}>
              {pending ? tx("جارٍ الفتح…", "Opening…") : opened && !opened.ok ? tx("حاول مرة أخرى", "Try again") : tx("افتح الطلب", "Open pull request")}
            </button>
          )}
        </footer>
      </form>
    </Modal>
  );
}
