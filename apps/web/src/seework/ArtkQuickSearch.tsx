/**
 * البحث السريع (Ctrl+K) المشترك بين ARTK1 وARTK2 وARTK3: نفس النافذة والسلوك في الثلاثة.
 * كان داخل ArtkShell.tsx، وARTK2 وARTK3 يستوردونه من هيكل ARTK1 كامل؛ الحين ملف لحاله.
 */
import { useEffect, useRef, useState } from "react";
import type { SessionInfo } from "@seework/shared";
import { groupProjects } from "../sidebarModel";
import { serverText } from "../composerLocale";
import { Ms } from "./Ms";
import type { MsName } from "./icons.gen";
import { L } from "./strings";
import { searchPages, type ShellProps } from "./Shell";
import { artkShown, ChatMenu, RenameField } from "./artkShared";

const HAIR = "border-light-outline-variant/60 dark:border-dark-outline-variant/60";

type SearchKind = "all" | "chat" | "project" | "page";

/** البحث السريع (Ctrl+K) بشكل ARTK1: تصفية حسب النوع، وأيقونة ونوع لكل نتيجة، والأسهم وEnter للاختيار */
export function ArtkQuickSearch(props: ShellProps & { onClose: () => void }) {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<SearchKind>("all");
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  /** نتيجة نقل محادثة، تحت صفها */
  const [note, setNote] = useState<{ id: string; text: string; bad?: true } | null>(null);
  useEffect(() => input.current?.focus(), []);
  const move = async (s: SessionInfo, dir: string, name: string) => {
    setNote(null);
    const error = await props.onMoveSession?.(s, dir);
    setNote(error ? { id: s.id, text: error, bad: true } : { id: s.id, text: L.movedTo(name) });
  };
  const term = q.trim().toLowerCase();
  const pinned = (s: SessionInfo) => !!props.sessionPreferences[s.id]?.pinned;
  const all = [
    ...props.sessions.map((s) => ({ key: `s:${s.id}`, session: s, kind: "chat" as const, icon: (pinned(s) ? "push_pin" : "chat_bubble") as MsName, title: props.titleOf(s), sub: s.workspace?.scratch ? L.chat : (s.workspace?.originalDir ?? s.cwd).split(/[\\/]/).filter(Boolean).pop() ?? "", ltr: false, run: () => { props.onSelectSession(s.id); props.onPage("chat"); } })),
    ...groupProjects(props.sessions).map((p) => ({ key: `p:${p.key}`, session: null, kind: "project" as const, icon: "folder_open" as MsName, title: props.projectPreferences[p.key]?.name ?? p.name, sub: p.dir, ltr: true, run: () => { const first = p.sessions[0]; if (first) props.onSelectSession(first.id); props.onPage("chat"); } })),
    ...searchPages().filter((p) => artkShown(p.page)).map((p) => ({ key: `g:${p.page}`, session: null, kind: "page" as const, icon: "view_quilt" as MsName, title: p.title, sub: p.sub, ltr: false, run: () => props.onPage(p.page) })),
  ];
  const items = all.filter((i) => (kind === "all" || i.kind === kind) && (!term || i.title.toLowerCase().includes(term) || i.sub.toLowerCase().includes(term))).slice(0, 40);
  const current = Math.min(sel, Math.max(0, items.length - 1));
  const pick = (i: (typeof items)[number] | undefined) => {
    if (!i) return;
    i.run();
    props.onClose();
  };
  const kindLabel = { chat: L.chatKind, project: L.projectKind, page: L.pageKind } as const;
  const filters: Array<[SearchKind, string]> = [["all", L.all], ["chat", L.chats], ["project", L.projects], ["page", L.pagesLabel]];
  return (
    <div className="fixed inset-0 z-modal bg-black/50 flex items-start justify-center pt-20 p-gutter-md" ref={layer} onMouseDown={(e) => e.target === e.currentTarget && props.onClose()} onKeyDown={(e) => {
      // Esc يقفل القائمة أو حقل الاسم أول، وبعدها النافذة
      if (e.key === "Escape" && !renaming && !e.currentTarget.querySelector("[data-chat-menu]")) props.onClose();
    }}>
      <div role="dialog" aria-modal="true" aria-label={L.quickSearch} className="w-full max-w-xl max-h-[min(804px,calc(100dvh-6rem))] flex flex-col rounded-xl border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low overflow-hidden shadow-xl">
        <div className="px-gutter-md py-gutter-sm border-b border-light-outline-variant dark:border-dark-outline-variant flex items-center gap-gutter-sm bg-light-surface dark:bg-dark-surface">
          <Ms n="search" className="text-icon-lg text-light-primary dark:text-dark-primary shrink-0" />
          <input
            ref={input}
            type="text"
            value={q}
            onChange={(e) => { setQ(e.target.value); setSel(0); setNote(null); }}
            onKeyDown={(e) => {
              if (e.key === "Enter") pick(items[current]);
              else if (e.key === "ArrowDown") { e.preventDefault(); setSel((current + 1) % Math.max(1, items.length)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setSel((current - 1 + items.length) % Math.max(1, items.length)); }
            }}
            placeholder={L.searchPlaceholder}
            aria-label={L.quickSearch}
            style={{ outline: "none" }}
            className="flex-1 bg-transparent border-0 p-0 font-body text-body-md text-light-on-surface dark:text-dark-on-surface placeholder:text-light-on-surface-variant dark:placeholder:text-dark-on-surface-variant focus:outline-none"
          />
          <button type="button" onClick={props.onClose} className="rounded-md border border-light-outline-variant dark:border-dark-outline-variant px-2 py-0.5 font-mono text-mono-xs text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container" dir="ltr">ESC</button>
        </div>
        <div className={`px-gutter-md py-gutter-xs border-b ${HAIR} flex items-center gap-1 flex-wrap`}>
          {filters.map(([k, label]) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => { setKind(k); setSel(0); input.current?.focus(); }} className={kind === k ? "rounded-md bg-light-surface dark:bg-dark-surface border border-light-outline-variant dark:border-dark-outline-variant px-2.5 py-1 font-label text-label-sm text-light-on-surface dark:text-dark-on-surface shadow-sm" : "rounded-md border border-transparent px-2.5 py-1 font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-on-surface dark:hover:text-dark-on-surface"}>{label}</button>
          ))}
        </div>
        <div className="flex-1 min-h-0 p-gutter-sm space-y-1 overflow-y-auto">
          {items.length === 0 && <p className="px-gutter-sm py-2 font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{L.noResults}</p>}
          {items.map((i, n) => {
            const s = i.session;
            const icon = <Ms n={i.icon} className={`text-icon-md shrink-0 ${i.kind === "chat" && i.icon === "chat_bubble" ? "text-light-primary dark:text-dark-primary" : "text-light-on-surface-variant dark:text-dark-on-surface-variant"}`} />;
            return (
              <div key={i.key} onMouseEnter={() => setSel(n)} className={`rounded-lg transition-colors ${n === current ? "bg-light-surface-container-high dark:bg-dark-surface-container" : ""}`}>
                <div className="flex items-center">
                  {s && renaming === s.id ? (
                    <span className="flex-1 min-w-0 flex items-center gap-gutter-sm px-gutter-sm py-2">
                      {icon}
                      <RenameField title={i.title} onSave={(name) => props.onSessionPreference(s.id, { name })} onDone={() => { setRenaming(null); input.current?.focus(); }} className="w-full h-8 rounded-md border border-light-primary dark:border-dark-primary bg-light-surface dark:bg-dark-surface px-gutter-sm font-label text-label-lg text-light-on-surface dark:text-dark-on-surface focus:outline-none" />
                    </span>
                  ) : (
                    <button type="button" onClick={() => pick(i)} className="flex-1 min-w-0 text-start flex items-center justify-between gap-gutter-sm rounded-lg px-gutter-sm py-2">
                      <span className="flex items-center gap-gutter-sm min-w-0">
                        {icon}
                        <span className="min-w-0">
                          <span className="block truncate font-label text-label-lg text-light-on-surface dark:text-dark-on-surface" dir="auto">{i.title}</span>
                          <span className={`block truncate ${i.ltr ? "font-mono text-mono-sm" : "font-body text-body-sm"} text-light-on-surface-variant dark:text-dark-on-surface-variant`} dir={i.ltr ? "ltr" : "auto"}>{s?.workspaceOp === "moving" ? L.movingChat : i.sub}</span>
                        </span>
                      </span>
                      <span className="rounded-md bg-light-surface-container dark:bg-dark-surface-container px-2 py-0.5 font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant shrink-0">{kindLabel[i.kind]}</span>
                    </button>
                  )}
                  {s && <ChatMenu {...props} session={s} layer={layer} onRename={() => setRenaming(s.id)} onMove={(dir, name) => void move(s, dir, name)} className="me-gutter-xs size-8 inline-flex items-center justify-center rounded-md text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-highest dark:hover:bg-dark-surface-container-highest hover:text-light-on-surface dark:hover:text-dark-on-surface" />}
                </div>
                {s && note?.id === s.id && <p role={note.bad ? "alert" : "status"} className={`ps-8 pe-gutter-sm pb-2 font-body text-body-sm ${note.bad ? "text-light-error dark:text-dark-error" : "text-light-on-surface-variant dark:text-dark-on-surface-variant"}`}>{note.bad ? serverText(note.text) : note.text}</p>}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
