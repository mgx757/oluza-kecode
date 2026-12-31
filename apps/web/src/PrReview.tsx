import { createContext, useContext, useState } from "react";
import type { ClientCommand, Engine } from "@seework/shared";
import { composerText as tx, isEnglish, serverText } from "./composerLocale";
import { Modal } from "./Modal";
import { EngineIcon } from "./icons";
import { engineLabel } from "./Review";
import { EXTERNAL_REL, externalHref } from "./safeUrl";

/** نفس شكل الرابط اللي يقبله الخادم (prReview.ts) */
export const isPrUrl = (s: string) => /^\s*(?:https?:\/\/)?(?:www\.)?github\.com\/[A-Za-z0-9][\w-]*\/[\w.-]+\/pull\/\d{1,10}(?:[/?#]\S*)?\s*$/i.test(s);

export type PrCommentResult = { ok: boolean; url?: string; error?: string; at: number };

/** نتائج التعليق لكل مراجعة، للبطاقات جوّا المحادثة */
export const NO_PR_COMMENTS: Record<string, PrCommentResult> = {};
export const PrComments = createContext(NO_PR_COMMENTS);

/** «/pr»: رابط الطلب والمحرّك المراجِع */
export function PrReviewDialog(props: { sessionId: string; engines: Engine[]; blocked: string | null; send: (cmd: ClientCommand) => boolean; onClose: () => void }) {
  const [url, setUrl] = useState("");
  const [focus, setFocus] = useState("");
  const [engine, setEngine] = useState<Engine | undefined>(props.engines[0]);
  const bad = !!url.trim() && !isPrUrl(url);
  return (
    <Modal title={tx("راجع طلب دمج", "Review a pull request")} onClose={props.onClose} className="review-dialog">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (engine && isPrUrl(url) && props.send({ type: "delegate", sessionId: props.sessionId, engine, mode: "review", pr: url.trim(), lang: isEnglish() ? "en" : "ar", ...(focus.trim() ? { task: focus.trim() } : {}) })) props.onClose();
        }}
      >
        <div className="modal-body">
          <p className="muted">
            {tx(
              "يقرأ المحرّك تغييرات الطلب ويكتب ملاحظاته هنا، دون أن يعدّل ملفات أو يشغّل أوامر. لا يُرسل شيء إلى GitHub إلا إذا علّقت بنفسك بعد ذلك.",
              "The engine reads the pull request's changes and writes its findings here. It edits no files and runs no commands. Nothing is sent to GitHub unless you post a comment yourself afterwards.",
            )}
          </p>
          <label className="pr-review-field">
            {tx("رابط الطلب", "Pull request link")}
            <input type="url" dir="ltr" autoFocus required value={url} placeholder="https://github.com/owner/repo/pull/12" aria-invalid={bad} onChange={(e) => setUrl(e.target.value)} />
          </label>
          {bad && <p className="error-text" role="alert">{tx("هذا ليس رابط طلب دمج من GitHub.", "This isn't a GitHub pull request link.")}</p>}
          <label className="pr-review-field">
            {tx("ركّز على (اختياري)", "Focus on (optional)")}
            <input type="text" dir="auto" maxLength={2000} value={focus} onChange={(e) => setFocus(e.target.value)} />
          </label>
          <fieldset className="review-choices">
            <legend>{tx("المحرّك المراجِع", "Reviewer")}</legend>
            {props.engines.map((id) => (
              <label key={id}>
                <input type="radio" name="pr-review-engine" checked={engine === id} onChange={() => setEngine(id)} /> <EngineIcon engine={id} size={16} /> {engineLabel(id)}
              </label>
            ))}
          </fieldset>
          {props.blocked && <p className="muted" role="status">{props.blocked}</p>}
        </div>
        <footer className="modal-foot">
          <button type="button" className="btn" onClick={props.onClose}>{tx("إلغاء", "Cancel")}</button>
          <button type="submit" className="btn primary" disabled={!engine || !isPrUrl(url) || !!props.blocked}>{tx("راجع", "Review")}</button>
        </footer>
      </form>
    </Modal>
  );
}

/** تحت مراجعة الطلب: رابطه، وزر التعليق. النص ينعرض للتعديل، وما ينرسل إلا بضغطة ثانية */
export function PrReviewFoot(props: { sessionId: string; id: string; url: string; text?: string; disabled: string | null; send: (cmd: ClientCommand) => boolean | void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [sentAt, setSentAt] = useState(0);
  const last = useContext(PrComments)[props.id];
  const result = last && last.at >= sentAt ? last : undefined;
  const sending = !!sentAt && !result && !props.disabled;
  const name = props.url.replace(/^https:\/\/github\.com\//, "").replace("/pull/", "#");
  return (
    <div className="pr-review-foot">
      <a href={externalHref(props.url)} target="_blank" rel={EXTERNAL_REL}><bdi dir="ltr">{name}</bdi></a>
      {props.text && !result?.ok && draft === null && (
        <button type="button" className="btn small" disabled={!!props.disabled} title={props.disabled ?? undefined} onClick={() => setDraft(props.text!)}>
          {tx("علّق على GitHub…", "Comment on GitHub…")}
        </button>
      )}
      {result?.ok && <span className="muted" role="status">{tx("أُرسل التعليق.", "Comment posted.")}</span>}
      {draft !== null && !result?.ok && (
        <div className="pr-comment">
          <label>
            {tx("نص التعليق (يظهر باسمك لكل من يرى الطلب)", "Comment text (posted under your name, visible to everyone who can see the pull request)")}
            <textarea dir="auto" rows={8} value={draft} disabled={sending} onChange={(e) => setDraft(e.target.value)} />
          </label>
          {result?.error && <p className="error-text" role="alert">{serverText(result.error)}</p>}
          <div className="pr-comment-actions">
            <button type="button" className="btn small" disabled={sending} onClick={() => setDraft(null)}>{tx("إلغاء", "Cancel")}</button>
            <button
              type="button"
              className="btn small primary"
              disabled={!!props.disabled || sending || !draft.trim()}
              onClick={() => {
                if (props.send({ type: "comment-pr", sessionId: props.sessionId, id: props.id, text: draft }) !== false) setSentAt(Date.now());
              }}
            >
              {sending ? tx("جارٍ الإرسال…", "Posting…") : tx("أرسل التعليق", "Post comment")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
