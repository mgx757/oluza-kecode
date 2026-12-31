import { useState } from "react";
import { MAX_QUEUED_CHARS, modelLabel, type ClientCommand, type ModelChoice, type QueuedPrompt } from "@seework/shared";
import { useContext } from "react";
import { userBubble } from "./Chat";
import { IconClose, IconRename, IconTrash } from "./icons";
import { useMobile } from "./mobile";
import { ArtkUi } from "./seework/design";
import { Ms } from "./seework/Ms";
import { localModelLabel } from "./models";
import { composerText as tx } from "./composerLocale";

/**
 * رسائل تنتظر دورها آخر المحادثة: مثل أي رسالة وعليها ساعة، وتتعدّل أو تنحذف قبل ما تنرسل.
 * الخادم يرسلها بالترتيب بعد كل دور؛ لو توقفت (خطأ أو إيقاف) تصير ساعة أول رسالة زر تشغيل يكمّل الإرسال.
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
  const phone = useMobile();
  const artk = useContext(ArtkUi);
  const off = !!props.disabled;
  const why = props.paused ? null : props.waitingFor ?? null;
  const waits = why ?? tx("تنتظر دورها: تصل إلى الوكيل بعد أن ينتهي", "Waiting its turn: reaches the agent when it finishes");
  const label = (m?: string) => localModelLabel(m ?? "", modelLabel(m, props.models));
  if (!props.queue.length) return null;
  return (
    <section className="queue" aria-label={tx("رسائل في الانتظار", "Queued messages")}>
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
              <div data-sw-msg="user" className={userBubble(phone, artk)}>
                {q.from && <p className="muted small-text" dir="auto">{tx(`من وكيل محادثة «${q.from.title}»`, `From the agent of chat “${q.from.title}”`)}</p>}
                <p className="queue-text font-body text-body-md" dir="auto">{q.text}</p>
                {q.files?.length ? (
                  <p className="queue-files muted small-text">
                    {q.files.map((f, n) => <span key={n}><Ms n="attach_file" className="text-icon-sm" /> <bdi>{f.name}</bdi></span>)}
                  </p>
                ) : null}
                {props.modelSupported && q.model && q.model !== (props.model ?? "default") && <p className="muted small-text">{tx("بنموذج ", "With ")}<bdi>{label(q.model)}</bdi></p>}
              </div>
              {props.paused && i === 0 ? (
                <button type="button" className="queue-resume" disabled={off} title={props.disabled ?? tx("توقف الإرسال. اضغط للمتابعة", "Sending is paused. Select to resume")} aria-label={tx("تابع إرسال الرسائل المنتظرة", "Resume sending the waiting messages")} onClick={() => props.send({ type: "queue-resume", sessionId: props.sessionId })}>
                  <Ms n="play_arrow" className="text-icon-xl" />
                </button>
              ) : (
                <span className="queue-wait" role="img" aria-label={waits} title={waits}><Ms n="schedule" className="text-icon-lg" /></span>
              )}
              <span className="queue-tools">
              <button type="button" className="icon-btn small" aria-label={tx(`تعديل: ${q.text.slice(0, 40)}`, `Edit: ${q.text.slice(0, 40)}`)} disabled={off} onClick={() => setEditing({ id: q.id, text: q.text, model: q.model ?? props.model ?? props.models[0]?.value ?? "" })}>
                <IconRename size={15} />
              </button>
              <button type="button" className="icon-btn small" aria-label={tx(`إزالة: ${q.text.slice(0, 40)}`, `Remove: ${q.text.slice(0, 40)}`)} disabled={off} onClick={() => props.send({ type: "queue-remove", sessionId: props.sessionId, id: q.id })}>
                <IconTrash size={15} />
              </button>
              </span>
            </li>
          ),
        )}
      </ol>
      {(why || props.queue.length > 1) && (
        <div className="queue-foot">
          {why && <span className="muted small-text" role="status">{why}</span>}
          {props.queue.length > 1 && (
            <button type="button" className="btn small" disabled={off} onClick={() => props.send({ type: "queue-clear", sessionId: props.sessionId })}>
              {tx("امسح المنتظرة", "Clear waiting messages")}
            </button>
          )}
        </div>
      )}
      {editing && !props.queue.some((q) => q.id === editing.id) && (
        <p className="muted small-text">
          {tx("الرسالة التي تعدّلها أُرسلت.", "The message you were editing was already sent.")}
          <button type="button" className="icon-btn small" aria-label={tx("إغلاق", "Close")} onClick={() => setEditing(null)}><IconClose size={14} /></button>
        </p>
      )}
    </section>
  );
}
