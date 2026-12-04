import { useEffect, useState } from "react";
import type { ClientCommand, MemoryEntry, MemoryKind } from "@kecode/shared";
import { Modal } from "./Modal";
import { IconRename, IconTrash } from "./icons";
import { composerText as tx, serverText } from "./composerLocale";
import type { MemoryInfo } from "./useServer";

/** أنواع الملاحظات اللي يكتبها المستخدم (الملخص يكتبه Kecode) */
export const NOTE_KINDS = ["decision", "convention", "note"] as const satisfies readonly MemoryKind[];

export const kindLabel = (kind: MemoryKind): string =>
  kind === "decision" ? tx("قرار", "Decision") : kind === "convention" ? tx("عُرف", "Convention") : kind === "note" ? tx("ملاحظة", "Note") : tx("ملخص جلسة", "Session summary");

const sectionTitle = (kind: MemoryKind): string =>
  kind === "decision" ? tx("القرارات", "Decisions") : kind === "convention" ? tx("الأعراف", "Conventions") : kind === "note" ? tx("ملاحظات", "Notes") : tx("ملخصات الجلسات", "Session summaries");

/** المدخلات مجمّعة بالنوع (القرارات أولاً، والملخصات آخراً) والأحدث أولاً في كل قسم، مع فلترة البحث */
export function groupMemory(entries: readonly MemoryEntry[], query = ""): { kind: MemoryKind; items: MemoryEntry[] }[] {
  const q = query.trim().toLowerCase();
  const match = (e: MemoryEntry) => !q || e.text.toLowerCase().includes(q);
  return (["decision", "convention", "note", "summary"] as const)
    .map((kind) => ({ kind, items: entries.filter((e) => e.kind === kind && match(e)).sort((a, b) => b.at - a.at) }))
    .filter((g) => g.items.length);
}

const formatDate = (at: number) => new Date(at).toLocaleString(document.documentElement.lang === "en" ? "en" : "ar", { dateStyle: "medium", timeStyle: "short" });

/**
 * نافذة ذاكرة المشروع: عرض وإضافة وتعديل وحذف القرارات والأعراف والملاحظات، وملخصات الجلسات اللي يكتبها Kecode
 * بعد كل دور. كل هذا ينضاف لتعليمات المحرّك في كل جلسة جديدة على نفس المشروع.
 * draft = نص جاهز للإضافة (من زر «تذكّر هذا» على رد).
 */
export function MemoryDialog(props: {
  sessionId: string;
  scratch: boolean;
  memory?: MemoryInfo;
  connected: boolean;
  draft?: string;
  send: (cmd: ClientCommand) => boolean;
  onClose: () => void;
}) {
  const { sessionId, send } = props;
  const [text, setText] = useState(props.draft ?? "");
  const [kind, setKind] = useState<MemoryKind>("note");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  useEffect(() => {
    send({ type: "get-memory", sessionId });
  }, [sessionId]); // eslint-disable-line react-hooks/exhaustive-deps
  const entries = props.memory?.entries;
  const groups = groupMemory(entries ?? [], query);
  const offline = !props.connected;

  const add = () => {
    if (!text.trim()) return;
    if (send({ type: "add-memory", sessionId, kind, text })) setText("");
  };

  return (
    <Modal title={tx("ذاكرة المشروع", "Project memory")} onClose={props.onClose} className="memory-dialog">
      <div className="modal-body">
        <p className="muted">
          {props.scratch
            ? tx("ذاكرة مشتركة بين المحادثات السريعة. تنضاف لتعليمات المحرّك في كل محادثة جديدة.", "Shared by quick chats. It is added to the engine's instructions in every new chat.")
            : tx("تنضاف لتعليمات أي محرّك في كل جلسة جديدة على هذا المشروع. تنحفظ في مجلد بيانات Kecode، مو في المستودع.", "Added to any engine's instructions in every new session on this project. Stored in Kecode's data folder, not in the repository.")}
        </p>
        {props.memory?.dir && (
          <p className="muted small-text">
            <bdi dir="ltr" className="mono">{props.memory.dir}</bdi>
          </p>
        )}

        <form
          className="memory-add"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <label className="memory-kind">
            {tx("النوع", "Type")}{" "}
            <select value={kind} onChange={(e) => setKind(e.target.value as MemoryKind)}>
              {NOTE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {kindLabel(k)}
                </option>
              ))}
            </select>
          </label>
          <textarea
            dir="auto"
            rows={3}
            value={text}
            aria-label={tx("نص جديد للذاكرة", "New memory text")}
            placeholder={tx("مثال: نستخدم pnpm فقط، والرسائل في الواجهة بالعربي.", "Example: we only use pnpm, and UI text is in Arabic.")}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="modal-actions">
            <button type="submit" className="btn primary" disabled={offline || !text.trim()}>
              {tx("أضف للذاكرة", "Add to memory")}
            </button>
            <button type="button" className="btn" disabled={offline} title={tx("يكتب ملخص هذي الجلسة الحين (يتحدّث تلقائياً بعد كل دور)", "Writes this session's summary now (it also updates after every turn)")} onClick={() => send({ type: "save-summary", sessionId })}>
              {tx("احفظ ملخص الجلسة", "Save session summary")}
            </button>
          </div>
        </form>

        {props.memory?.error && (
          <p className="error-text" role="alert">
            {serverText(props.memory.error)}
          </p>
        )}

        {entries && entries.length > 0 && (
          <input type="search" className="memory-search" dir="auto" value={query} placeholder={tx("ابحث في الذاكرة…", "Search memory…")} aria-label={tx("بحث في الذاكرة", "Search memory")} onChange={(e) => setQuery(e.target.value)} />
        )}
        {!entries && <p className="muted">{tx("جاري التحميل…", "Loading…")}</p>}
        {entries && entries.length === 0 && <p className="muted">{tx("الذاكرة فاضية. ملخص الجلسة ينكتب تلقائياً بعد أول دور.", "Memory is empty. The session summary is written automatically after the first turn.")}</p>}
        {entries && entries.length > 0 && groups.length === 0 && <p className="muted">{tx("ما فيه نتائج.", "No matches.")}</p>}

        {groups.map((g) => (
          <section key={g.kind} aria-label={sectionTitle(g.kind)} className="memory-section">
            <h3>{sectionTitle(g.kind)}</h3>
            <ul className="memory-list">
              {g.items.map((e) => (
                <li key={e.id} className="memory-item">
                  {editing?.id === e.id ? (
                    <form
                      onSubmit={(ev) => {
                        ev.preventDefault();
                        if (editing.text.trim() && send({ type: "update-memory", sessionId, id: e.id, text: editing.text })) setEditing(null);
                      }}
                    >
                      <textarea dir="auto" rows={e.kind === "summary" ? 6 : 3} value={editing.text} aria-label={tx("تعديل النص", "Edit text")} onChange={(ev) => setEditing({ id: e.id, text: ev.target.value })} />
                      <div className="modal-actions">
                        <button type="submit" className="btn small primary" disabled={offline || !editing.text.trim()}>
                          {tx("حفظ", "Save")}
                        </button>
                        <button type="button" className="btn small" onClick={() => setEditing(null)}>
                          {tx("إلغاء", "Cancel")}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <>
                      <div className="memory-text" dir="auto">
                        {e.text}
                      </div>
                      <div className="memory-meta">
                        <span className="muted small-text">
                          {formatDate(e.at)}
                          {e.sessionId === sessionId ? ` · ${tx("هذي الجلسة", "this session")}` : ""}
                          {e.kind === "summary" && e.edited ? ` · ${tx("معدّل يدوياً", "edited by hand")}` : ""}
                        </span>
                        <button type="button" className="icon-btn small" aria-label={tx("تعديل", "Edit")} title={tx("تعديل", "Edit")} disabled={offline} onClick={() => setEditing({ id: e.id, text: e.text })}>
                          <IconRename size={16} />
                        </button>
                        <button type="button" className="icon-btn small" aria-label={tx("حذف", "Delete")} title={tx("حذف", "Delete")} disabled={offline} onClick={() => send({ type: "delete-memory", sessionId, id: e.id })}>
                          <IconTrash size={16} />
                        </button>
                      </div>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Modal>
  );
}
