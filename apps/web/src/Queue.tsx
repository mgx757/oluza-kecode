import { useState } from "react";
import { MAX_QUEUED_CHARS, modelLabel, type ClientCommand, type ModelChoice, type QueuedPrompt } from "@kecode/shared";
import { IconClose, IconRename, IconTrash } from "./icons";
import { localModelLabel } from "./models";
import { composerText as tx } from "./composerLocale";

/**
 * رسائل تنتظر دورها فوق مربع الكتابة: كل رسالة بنصها والنموذج اللي بتنرسل به، وتتعدّل أو تنحذف.
 * الخادم يرسلها بالترتيب بعد كل دور؛ لو توقفت (خطأ أو إيقاف) يظهر «كمّل»، و«امسح الكل» يفضيها.
 */
export function QueueList(props: {
  sessionId: string;
  queue: QueuedPrompt[];
  paused?: boolean;
  /** نموذج الجلسة الحالي (للرسائل اللي ما لها نموذج محدد) */
  model?: string;
  models: ModelChoice[];
  /** المحرّك يدعم اختيار النموذج */
  modelSupported: boolean;
  /** سبب تعطيل الأزرار (بدون اتصال…)؛ null = متاحة */
  disabled: string | null;
  /** ليش الرسائل منتظرة الحين (الوكيل شغّال، جاري الدمج…) */
  waitingFor?: string | null;
  send: (cmd: ClientCommand) => boolean | void;
}) {
  const [editing, setEditing] = useState<{ id: string; text: string; model: string } | null>(null);
  const off = !!props.disabled;
  const label = (m?: string) => localModelLabel(m ?? "", modelLabel(m, props.models));
  if (!props.queue.length) return null;
  return (
    <section className="queue" aria-label={tx("رسائل في الانتظار", "Queued messages")}>
      <div className="queue-head">
        <strong>{tx(`في الانتظار · ${props.queue.length}`, `Queued · ${props.queue.length}`)}</strong>
        <span className="muted small-text">
          {props.paused ? tx("متوقفة؛ ما تنرسل لين تضغط «كمّل».", "Paused; nothing is sent until you press Resume.") : props.waitingFor ?? tx("تنرسل بالترتيب بعد ما يخلص الدور.", "Sent in order when the current turn ends.")}
        </span>
        {props.paused && (
          <button type="button" className="btn small primary" disabled={off} title={props.disabled ?? undefined} onClick={() => props.send({ type: "queue-resume", sessionId: props.sessionId })}>
            {tx("كمّل", "Resume")}
          </button>
        )}
        <button type="button" className="btn small" disabled={off} onClick={() => props.send({ type: "queue-clear", sessionId: props.sessionId })}>
          {tx("امسح الكل", "Clear queue")}
        </button>
      </div>
      <ol className="queue-list">
        {props.queue.map((q, i) =>
          editing?.id === q.id ? (
            <li key={q.id} className="queue-item editing">
              <form
                className="queue-edit"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!editing.text.trim()) return;
                  const sent = props.send({ type: "queue-update", sessionId: props.sessionId, id: q.id, text: editing.text, ...(props.modelSupported ? { model: editing.model } : {}) });
                  if (sent !== false) setEditing(null);
                }}
              >
                <textarea dir="auto" aria-label={tx("نص الرسالة", "Message text")} value={editing.text} maxLength={MAX_QUEUED_CHARS} rows={3} onChange={(e) => setEditing({ ...editing, text: e.target.value })} />
                <div className="queue-edit-actions">
                  {props.modelSupported && props.models.length > 0 && (
                    <select aria-label={tx("النموذج", "Model")} value={editing.model} onChange={(e) => setEditing({ ...editing, model: e.target.value })}>
                      {props.models.map((m) => (
                        <option key={m.value} value={m.value}>{label(m.value)}</option>
                      ))}
                    </select>
                  )}
                  <button type="submit" className="btn small primary" disabled={off || !editing.text.trim()}>{tx("حفظ", "Save")}</button>
                  <button type="button" className="btn small" onClick={() => setEditing(null)}>{tx("تجاهل", "Discard")}</button>
                </div>
              </form>
            </li>
          ) : (
            <li key={q.id} className="queue-item">
              <span className="queue-n mono">{i + 1}</span>
              <span className="queue-text" dir="auto" title={q.text}>{q.from && <small className="muted">{tx(`من وكيل «${q.from.title}»: `, `From agent “${q.from.title}”: `)}</small>}{q.text}</span>
              {q.files?.length ? <span className="queue-files muted small-text" title={q.files.map((f) => f.name).join(tx("، ", ", "))} aria-label={tx(`مرفقات: ${q.files.length}`, `Attachments: ${q.files.length}`)}>📎 {q.files.length}</span> : null}
              {props.modelSupported && <span className="queue-model muted small-text" title={tx("النموذج اللي بتنرسل به", "The model it will be sent with")}>{label(q.model ?? props.model)}</span>}
              <button type="button" className="icon-btn small" aria-label={tx(`تعديل: ${q.text.slice(0, 40)}`, `Edit: ${q.text.slice(0, 40)}`)} disabled={off} onClick={() => setEditing({ id: q.id, text: q.text, model: q.model ?? props.model ?? props.models[0]?.value ?? "" })}>
                <IconRename size={15} />
              </button>
              <button type="button" className="icon-btn small" aria-label={tx(`إزالة: ${q.text.slice(0, 40)}`, `Remove: ${q.text.slice(0, 40)}`)} disabled={off} onClick={() => props.send({ type: "queue-remove", sessionId: props.sessionId, id: q.id })}>
                <IconTrash size={15} />
              </button>
            </li>
          ),
        )}
      </ol>
      {editing && !props.queue.some((q) => q.id === editing.id) && (
        <p className="muted small-text">
          {tx("الرسالة اللي تعدّلها انرسلت.", "The message you were editing was already sent.")}
          <button type="button" className="icon-btn small" aria-label={tx("إغلاق", "Close")} onClick={() => setEditing(null)}><IconClose size={14} /></button>
        </p>
      )}
    </section>
  );
}
