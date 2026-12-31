import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ClientCommand, MemoryEntry, MemoryKind } from "@seework/shared";
import { Modal } from "./Modal";
import { Ms } from "./seework/Ms";
import { composerText as tx, serverText } from "./composerLocale";
import { summaryStore } from "./summaryStore";
import type { MemoryInfo } from "./useServer";

/** أنواع الملاحظات اللي يكتبها المستخدم (الملخص يكتبه SeeWork) */
export const NOTE_KINDS = ["decision", "convention", "note"] as const satisfies readonly MemoryKind[];

const KIND_ICON = { decision: "task_alt", convention: "checklist", note: "lightbulb", summary: "history" } as const satisfies Record<MemoryKind, string>;

export const kindLabel = (kind: MemoryKind): string =>
  kind === "decision" ? tx("قرار", "Decision") : kind === "convention" ? tx("قاعدة", "Convention") : kind === "note" ? tx("ملاحظة", "Note") : tx("ملخص جلسة", "Session summary");

const sectionTitle = (kind: MemoryKind): string =>
  kind === "decision" ? tx("القرارات", "Decisions") : kind === "convention" ? tx("القواعد", "Conventions") : kind === "note" ? tx("ملاحظات", "Notes") : tx("ملخصات الجلسات", "Session summaries");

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
 * نافذة ذاكرة المشروع: عرض وإضافة وتعديل وحذف القرارات والقواعد والملاحظات، وملخصات الجلسات اللي يكتبها SeeWork
 * بعد كل دور. كل هذا ينضاف لتعليمات المحرّك في كل جلسة جديدة على نفس المشروع.
 * تبويب «عنك»: الذاكرة العامة، توصل لكل المحادثات وما فيها ملخصات.
 * draft = نص جاهز للإضافة (من زر «تذكّر هذا» على رد).
 */
export function MemoryDialog(props: {
  sessionId: string;
  scratch: boolean;
  memory?: MemoryInfo;
  /** الذاكرة العامة */
  general?: MemoryInfo;
  /** التبويب اللي تنفتح عليه */
  about?: "project" | "user";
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
  const [about, setAbout] = useState(props.about ?? "project");
  const user = about === "user";
  // الأمر نفسه لأي ذاكرة، والعامة لها علامتها
  const g = user ? { general: true as const } : {};
  useEffect(() => {
    send({ type: "get-memory", sessionId });
    send({ type: "get-memory", sessionId, general: true });
  }, [sessionId]); // eslint-disable-line react-hooks/exhaustive-deps
  // النافذة تركّز أول زر، وهنا المستخدم فتحها يكتب
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus(), []);
  const writing = useSyncExternalStore(summaryStore.subscribe, () => summaryStore.get(sessionId), () => summaryStore.get(sessionId));
  const memory = user ? props.general : props.memory;
  const entries = memory?.entries;
  const tabs = [
    ["project", props.scratch ? tx("هذه المحادثة", "This chat") : tx("هذا المشروع", "This project"), props.memory],
    ["user", tx("عنك، لكل المحادثات", "About you, for all chats"), props.general],
  ] as const;
  const groups = groupMemory(entries ?? [], query);
  const offline = !props.connected;

  const add = () => {
    if (!text.trim()) return;
    if (send({ type: "add-memory", sessionId, ...g, kind, text })) setText("");
  };

  return (
    <Modal title={user ? tx("الذاكرة العامة", "General memory") : props.scratch ? tx("ذاكرة المحادثة", "Chat memory") : tx("ذاكرة المشروع", "Project memory")} onClose={props.onClose} className="memory-dialog">
      <div className="modal-body">
        <div role="tablist" aria-label={tx("أي ذاكرة", "Which memory")} className="memory-kinds memory-tabs">
          {tabs.map(([id, label, info]) => (
            <button key={id} type="button" role="tab" aria-selected={about === id} onClick={() => { setAbout(id); setEditing(null); setQuery(""); }}>
              {label}{info?.entries.length ? <small>{info.entries.length}</small> : null}
            </button>
          ))}
        </div>
        <p className="muted">
          {user
            ? tx("أسلوبك وتفضيلاتك وقراراتك. تُضاف إلى تعليمات أي محرّك في كل محادثاتك وكل مشاريعك، بدءاً من المحادثة التالية.", "How you like to work, your preferences and your decisions. Added to any engine's instructions in all your chats and projects, from the next chat on.")
            : props.scratch
            ? tx("تخص هذه المحادثة وحدها، وتبقى معها حتى لو بدّلت المحرّك.", "Belongs to this chat only, and stays with it even if you switch engines.")
            : tx("تُضاف إلى تعليمات أي محرّك في كل جلسة جديدة على هذا المشروع. تُحفظ في مجلد بيانات SeeWork، وليس في المستودع.", "Added to any engine's instructions in every new session on this project. Stored in SeeWork's data folder, not in the repository.")}
        </p>
        <form
          className="memory-add"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <textarea
            ref={field}
            dir={text ? "auto" : undefined}
            rows={3}
            value={text}
            aria-label={tx("نص جديد للذاكرة", "New memory text")}
            placeholder={user ? tx("مثال: أجبني بالعربية وباختصار، وأخبرني برأيك بصراحة.", "Example: keep replies short, and tell me when you disagree.") : props.scratch ? tx("مثال: ردودك هنا بالعربية ومختصرة.", "Example: keep replies here short.") : tx("مثال: نستخدم pnpm فقط، والرسائل في الواجهة بالعربية.", "Example: we only use pnpm, and UI text is in Arabic.")}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="memory-add-row">
            <div role="radiogroup" aria-label={tx("النوع", "Type")} className="memory-kinds">
              {NOTE_KINDS.map((k) => (
                <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)}>
                  <Ms n={KIND_ICON[k]} className="text-icon-lg" />
                  {kindLabel(k)}
                </button>
              ))}
            </div>
            <button type="submit" className="btn primary small" disabled={offline || !text.trim()}>
              {tx("أضف", "Add")}
            </button>
          </div>
        </form>

        {memory?.error && (
          <p className="error-text" role="alert">
            {serverText(memory.error)}
          </p>
        )}

        {entries && entries.length > 0 && (
          <input type="search" className="memory-search" dir="auto" value={query} placeholder={tx("ابحث في الذاكرة…", "Search memory…")} aria-label={tx("بحث في الذاكرة", "Search memory")} onChange={(e) => setQuery(e.target.value)} />
        )}
        {!entries && <p className="muted">{tx("جارٍ التحميل…", "Loading…")}</p>}
        {entries && entries.length === 0 && <p className="muted">{user ? tx("لا يوجد شيء حتى الآن. اكتب أول شيء تريد أن يعرفه كل وكيل عنك.", "Nothing here yet. Write the first thing every agent should know about you.") : tx("الذاكرة فارغة. يُكتب ملخص الجلسة تلقائياً بعد أول دور.", "Memory is empty. The session summary is written automatically after the first turn.")}</p>}
        {entries && entries.length > 0 && groups.length === 0 && <p className="muted">{tx("لا توجد نتائج.", "No matches.")}</p>}

        {groups.map((group) => (
          <section key={group.kind} aria-label={sectionTitle(group.kind)} className="memory-section">
            <h3><Ms n={KIND_ICON[group.kind]} className="text-icon-lg" />{sectionTitle(group.kind)}<small>{group.items.length}</small></h3>
            <ul className="memory-list">
              {group.items.map((e) => (
                <li key={e.id} className="memory-item">
                  {editing?.id === e.id ? (
                    <form
                      onSubmit={(ev) => {
                        ev.preventDefault();
                        if (editing.text.trim() && send({ type: "update-memory", sessionId, ...g, id: e.id, text: editing.text })) setEditing(null);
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
                          {e.sessionId === sessionId ? ` · ${tx("هذه الجلسة", "this session")}` : ""}
                          {e.kind === "summary" && e.edited ? ` · ${tx("معدّل يدوياً", "edited by hand")}` : e.agent ? ` · ${tx("كتبه الوكيل", "written by the agent")}` : ""}
                        </span>
                        <button type="button" className="icon-btn small" aria-label={tx("تعديل", "Edit")} title={tx("تعديل", "Edit")} disabled={offline} onClick={() => setEditing({ id: e.id, text: e.text })}>
                          <Ms n="edit" className="text-icon-lg" />
                        </button>
                        <button type="button" className="icon-btn small" aria-label={tx("حذف", "Delete")} title={tx("حذف", "Delete")} disabled={offline} onClick={() => send({ type: "delete-memory", sessionId, ...g, id: e.id })}>
                          <Ms n="delete" className="text-icon-lg" />
                        </button>
                      </div>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))}
        {!user && writing.error && <p className="error-text" role="alert">{serverText(writing.error)}</p>}
        {!user && <footer className="memory-foot">
          <button type="button" className="btn small" disabled={offline || writing.running} title={tx("الوكيل يقرأ المحادثة ويكتب ملخصها. يستهلك من اشتراكك", "The agent reads the chat and writes its summary. It uses your plan")} onClick={() => send({ type: "write-summary", sessionId })}>
            {writing.running ? tx("الوكيل يكتب الملخص…", "The agent is writing…") : tx("دع الوكيل يكتب الملخص", "Let the agent write the summary")}
          </button>
          <button type="button" className="btn small" disabled={offline} title={tx("ملخص سريع بدون وكيل: أول طلب والملفات وآخر رد. يستبدل الملخص الحالي، ويتحدّث تلقائياً بعد كل دور", "A quick summary without an agent: first request, files and last reply. It replaces the current one and updates after every turn")} onClick={() => send({ type: "save-summary", sessionId })}>
            {tx("احفظ ملخص الجلسة", "Save session summary")}
          </button>
          {props.memory?.dir && <bdi dir="ltr" className="mono muted small-text" title={props.memory.dir}>{props.memory.dir}</bdi>}
        </footer>}
      </div>
    </Modal>
  );
}
