import { useContext, useState } from "react";
import { ENGINES, type ClientCommand, type DelegationRunning, type Engine, type EngineStatus, type ReviewScope } from "@kecode/shared";
import { ActionLock } from "./Chat";
import { Modal } from "./Modal";
import { RichText } from "./RichText";
import { EngineIcon, IconClose } from "./icons";
import { composerText as tx, serverText } from "./composerLocale";
import { isEnglish } from "./composerLocale";
import type { FeedItem } from "./useServer";

const engineLabel = (engine: Engine) => ENGINES.find((e) => e.id === engine)?.label ?? engine;

/** محرّكات تقدر تراجع: متاحة، غير محرّك الجلسة، وما ثبت إنها غير جاهزة (المحرّك اللي يحتاج فحص جاهز لازم يكون ready) */
export function reviewEngines(current: Engine, statuses: readonly EngineStatus[] | undefined): Engine[] {
  return ENGINES.filter((e) => {
    if (!e.available || e.id === current) return false;
    const st = statuses?.find((s) => s.engine === e.id)?.state;
    if (st === "not-installed" || st === "needs-login" || st === "unsupported" || st === "needs-api-key") return false;
    return e.requiresReady ? st === "ready" : true;
  }).map((e) => e.id);
}

/** نص «أرسل الملاحظات للوكيل» */
export function findingsPrompt(engine: Engine, text: string): string {
  const who = engineLabel(engine);
  return `${tx(`راجع ${who} تغييراتك وهذي ملاحظاته. صلّح اللي تشوفه صحيح منها، وقل لي لو ما توافق على شي ولماذا:`, `${who} reviewed your changes and these are its findings. Fix the ones you agree with, and tell me if you disagree with any and why:`)}\n\n${text}`;
}

/** بطاقة نتيجة المراجعة بمحرّك ثاني، وزر يرسل الملاحظات لوكيل الجلسة */
export function ReviewCard({ item, sessionId, running, send }: { item: Extract<FeedItem, { kind: "review" }>; sessionId: string; running?: boolean; send: (cmd: ClientCommand) => boolean | void }) {
  const lock = useContext(ActionLock);
  const [sent, setSent] = useState(false);
  const who = engineLabel(item.engine);
  const scope = item.scope === "turn" ? tx("آخر دور", "latest turn") : tx("كل الجلسة", "whole session");
  const title = item.ok ? tx(`مراجعة ${who}`, `Review by ${who}`) : item.cancelled ? tx(`أُلغيت مراجعة ${who}`, `${who} review cancelled`) : tx(`تعذّرت مراجعة ${who}`, `${who} review failed`);
  return (
    <article className={`edit-card review ${item.ok ? "approved" : "rejected"}`}>
      <header className="edit-head">
        <span className="muted">
          <EngineIcon engine={item.engine} size={16} />
        </span>
        <strong className="edit-path">{title}</strong>
        <span className="muted small-text">
          {scope} · {tx(`${item.files} ملف`, `${item.files} file${item.files === 1 ? "" : "s"}`)} · {tx("قراءة فقط", "read-only")}
        </span>
      </header>
      {item.error && !item.cancelled && <div className="card-note">{serverText(item.error)}</div>}
      {item.text && (
        <div className="review-body">
          <RichText text={item.text} />
        </div>
      )}
      {item.ok && item.text && (
        <footer className="checks-foot">
          <button
            type="button"
            className="btn small"
            disabled={!!lock || running || sent}
            title={lock ?? (running ? tx("انتظر نهاية الدور", "Wait for the turn to end") : undefined)}
            onClick={() => {
              if (send({ type: "prompt", sessionId, text: findingsPrompt(item.engine, item.text) }) !== false) setSent(true);
            }}
          >
            {sent ? tx("انرسلت للوكيل", "Sent to the agent") : tx("أرسل الملاحظات للوكيل", "Send findings to the agent")}
          </button>
        </footer>
      )}
    </article>
  );
}

/** زر «راجعها بـ…» تحت آخر دور، ووقت المراجعة: المحرّك وزر الإلغاء. المراجعة تفويض بوضع review (قراءة فقط) */
export function ReviewBar(props: { running?: DelegationRunning; disabled: string | null; onOpen: () => void; onCancel: () => void }) {
  const lock = useContext(ActionLock);
  // تفويض تنفيذ شغّال: كتلته في المحادثة فيها الإلغاء
  if (props.running && props.running.mode !== "review") return null;
  if (props.running) {
    return (
      <span className="checks-bar" role="status">
        <span className="muted small-text">{tx(`يراجع ${engineLabel(props.running.engine)}…`, `${engineLabel(props.running.engine)} is reviewing…`)}</span>
        <button type="button" className="icon-btn small" aria-label={tx("ألغِ المراجعة", "Cancel review")} title={tx("ألغِ المراجعة", "Cancel review")} onClick={props.onCancel}>
          <IconClose size={14} />
        </button>
      </span>
    );
  }
  const why = lock ?? props.disabled;
  return (
    <button type="button" className="btn small" disabled={!!why} title={why ?? tx("مراجعة التغييرات بمحرّك ثاني (قراءة فقط)", "Review the changes with another engine (read-only)")} onClick={props.onOpen}>
      {tx("راجعها بـ…", "Review with…")}
    </button>
  );
}

/** نافذة اختيار المحرّك المراجِع والنطاق */
export function ReviewDialog(props: { sessionId: string; engines: Engine[]; worktree: boolean; send: (cmd: ClientCommand) => boolean; onClose: () => void }) {
  const [engine, setEngine] = useState<Engine | undefined>(props.engines[0]);
  const [scope, setScope] = useState<ReviewScope>("turn");
  return (
    <Modal title={tx("راجعها بـ…", "Review with…")} onClose={props.onClose} className="review-dialog">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (engine && props.send({ type: "delegate", sessionId: props.sessionId, engine, mode: "review", scope, lang: isEnglish() ? "en" : "ar" })) props.onClose();
        }}
      >
        <div className="modal-body">
          <p className="muted">
            {tx(
              "محرّك ثاني يقرأ التغييرات ويكتب ملاحظاته بوضع قراءة فقط: ما يعدّل ملفات ولا يشغّل أوامر. الملاحظات تطلع بطاقة وتقدر ترسلها لوكيل الجلسة.",
              "Another engine reads the changes and writes its findings in read-only mode: it edits no files and runs no commands. The findings show up as a card you can send to the session's agent.",
            )}
          </p>
          {props.engines.length === 0 ? (
            <p className="error-text" role="alert">
              {tx("ما فيه محرّك ثاني جاهز. ثبّت أو سجّل دخول محرّك ثاني من الإعدادات.", "No other engine is ready. Install or sign in to another engine from Settings.")}
            </p>
          ) : (
            <fieldset className="review-choices">
              <legend>{tx("المحرّك المراجِع", "Reviewer")}</legend>
              {props.engines.map((id) => (
                <label key={id}>
                  <input type="radio" name="review-engine" checked={engine === id} onChange={() => setEngine(id)} /> <EngineIcon engine={id} size={16} /> {engineLabel(id)}
                </label>
              ))}
            </fieldset>
          )}
          <fieldset className="review-choices">
            <legend>{tx("ماذا يراجع", "What to review")}</legend>
            <label>
              <input type="radio" name="review-scope" checked={scope === "turn"} onChange={() => setScope("turn")} /> {tx("تغييرات آخر دور", "Changes from the latest turn")}
            </label>
            <label>
              <input type="radio" name="review-scope" checked={scope === "session"} onChange={() => setScope("session")} />{" "}
              {props.worktree ? tx("كل تغييرات النسخة (مقارنة بنقطة البداية)", "All changes in the session copy (since it started)") : tx("كل تغييرات الجلسة", "All changes in the session")}
            </label>
          </fieldset>
        </div>
        <footer className="modal-foot">
          <button type="button" className="btn" onClick={props.onClose}>
            {tx("إلغاء", "Cancel")}
          </button>
          <button type="submit" className="btn primary" disabled={!engine}>
            {tx("ابدأ المراجعة", "Start review")}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
