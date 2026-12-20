/**
 * صفحة المشروع: تنفتح من «بدء العمل» في صفحة المشاريع أو من مشروع مثبّت في القائمة الجانبية.
 * تعرض محادثات المشروع (الأحدث نشاطاً أولاً) مع وقت البدء وآخر نشاط، ولكل محادثة قائمة (تثبيت، إعادة تسمية، حذف).
 * تحت: مربع الكتابة الفعلي نفسه اللي في المحادثة (يجي من App)؛ أول رسالة تبدأ محادثة جديدة في المشروع وتنرسل لها.
 */
import { useContext, useMemo, useState, type ReactNode } from "react";
import type { SessionInfo } from "@kecode/shared";
import { groupProjects, projectKey, relTime } from "../sidebarModel";
import { EngineIcon } from "../icons";
import { dateLocale } from "../composerLocale";
import { Ms } from "./Ms";
import { L } from "./strings";
import { ArtkUi } from "./design";
import { PinButton } from "./Projects";
import { MENU_ROW, useRowMenu } from "./Shell";
import { SeeworkUi } from "./ui";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const OK = "bg-success-container text-on-success-container";
const WARN = "bg-warning-container text-on-warning-container";
const MUTED = "bg-light-surface-container dark:bg-dark-surface-container text-light-on-surface-variant dark:text-dark-on-surface-variant";
const MENU_ICON = `text-[14px] ${TV}`;

const baseName = (dir: string) => dir.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || dir;
const fullDate = (t: number) => new Date(t).toLocaleString(dateLocale(), { dateStyle: "medium", timeStyle: "short" });

function statusBadge(s: SessionInfo, lost: boolean): { text: string; cls: string } {
  if (lost) return { text: L.unavailable, cls: MUTED };
  if (s.status === "running") return { text: L.running, cls: OK };
  if (s.status === "awaiting-approval" || s.status === "awaiting-answer") return { text: L.awaitingApproval, cls: WARN };
  return { text: L.completed, cls: MUTED };
}

export function SwProjectPage(props: {
  dir: string;
  sessions: SessionInfo[];
  name?: string;
  pinned: boolean;
  lost: Record<string, boolean | undefined>;
  activeId?: string | null;
  titleOf: (s: SessionInfo) => string;
  chatPinned: (s: SessionInfo) => boolean;
  onOpenSession: (id: string) => void;
  /** مربع الكتابة (Composer المحادثة) */
  composer: ReactNode;
  onPinChat: (s: SessionInfo) => void;
  onRenameChat: (s: SessionInfo, name: string) => void;
  onDeleteChat: (s: SessionInfo) => void;
  onPin: () => void;
  onSettings: () => void;
}) {
  const artk = useContext(ArtkUi);
  const key = projectKey(props.dir);
  const chats = useMemo(() => groupProjects(props.sessions).find((p) => p.key === key)?.sessions ?? [], [props.sessions, key]);
  const name = props.name ?? baseName(props.dir);
  const round = artk ? "rounded-lg" : "rounded-sm";
  const card = artk ? "rounded-xl" : "rounded-md";
  const width = artk ? "max-w-[880px]" : "max-w-6xl";

  return (
    <main className="flex-1 min-w-0 flex flex-col bg-light-surface dark:bg-dark-surface">
      <div className="flex-1 min-h-0 overflow-y-auto px-gutter-xl py-gutter-lg">
        <div className={`mx-auto ${width} space-y-gutter-lg`}>
          <header className="flex flex-wrap items-start justify-between gap-gutter-md border-b border-light-outline-variant dark:border-dark-outline-variant pb-gutter-md">
            <div className="flex items-center gap-gutter-sm min-w-0">
              <span className={`inline-flex size-10 shrink-0 items-center justify-center ${round} bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant ${TS}`}>
                <Ms n="folder_open" className="text-[18px]" />
              </span>
              <div className="min-w-0">
                <h1 className={`font-headline text-headline-md ${TS} truncate`} dir="auto">{name}</h1>
                <p dir="ltr" className={`font-mono text-mono-sm ${TV} truncate`} title={props.dir}>{props.dir}</p>
              </div>
            </div>
            <div className="flex items-center gap-gutter-xs">
              <PinButton pinned={props.pinned} onClick={props.onPin} className={`size-8 ${round}`} />
              <button type="button" title={L.projectSettings} aria-label={L.projectSettings} onClick={props.onSettings} className={`inline-flex size-8 items-center justify-center ${round} ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface`}>
                <Ms n="settings" className="text-[15px]" />
              </button>
            </div>
          </header>

          <section aria-label={L.projectChats} className="space-y-gutter-sm">
            <h2 className={`font-label text-label-lg ${TV}`}>{L.projectChats} ({chats.length})</h2>
            {chats.length === 0 ? (
              <div className={`${card} border border-dashed border-light-outline-variant dark:border-dark-outline-variant p-gutter-lg text-center`}>
                <p className={`font-body text-body-md ${TV}`}>{L.noProjectChats}</p>
              </div>
            ) : (
              // بدون overflow-hidden: قائمة المحادثة تطلع برّا الصندوق
              <ul className={`${card} border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low divide-y divide-light-outline-variant dark:divide-dark-outline-variant`} data-sw-glass="tint">
                {chats.map((s) => (
                  <ProjectChatRow
                    key={s.id}
                    session={s}
                    title={props.titleOf(s)}
                    pinned={props.chatPinned(s)}
                    lost={!!props.lost[s.id]}
                    active={s.id === props.activeId}
                    onOpen={() => props.onOpenSession(s.id)}
                    onPin={() => props.onPinChat(s)}
                    onRename={(n) => props.onRenameChat(s, n)}
                    onDelete={() => props.onDeleteChat(s)}
                  />
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>

      {/* نفس أغلفة صفحة المحادثة (sw-chat وfooter.composer) عشان المربع يطلع بنفس شكله، بدون ما يتمدد */}
      <SeeworkUi.Provider value>
        <div className="sw-chat" style={{ flex: "none" }}>
          <footer className="composer">{props.composer}</footer>
        </div>
      </SeeworkUi.Provider>
    </main>
  );
}

/** صف محادثة في صفحة المشروع: الضغط يفتحها، وزر ⋯ فيه تثبيت وإعادة تسمية وحذف */
function ProjectChatRow(props: {
  session: SessionInfo;
  title: string;
  pinned: boolean;
  lost: boolean;
  active: boolean;
  onOpen: () => void;
  onPin: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}) {
  const { menu, setMenu, wrap, trigger, choose } = useRowMenu();
  const [renaming, setRenaming] = useState(false);
  const s = props.session;
  const badge = statusBadge(s, props.lost);
  // ما تنحذف وهي تبدّل محرّكها أو فيه عملية على نسختها
  const deleteDisabled = !!s.workspaceOp || !!s.switchingEngine;
  return (
    <li className={`group relative flex items-center first:rounded-t-[inherit] last:rounded-b-[inherit] hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high transition-colors duration-state-change ${props.active ? "bg-light-surface-container dark:bg-dark-surface-container" : ""}`}>
      <div ref={wrap} className="contents">
        {renaming ? (
          <form
            className="flex-1 min-w-0 flex items-center gap-gutter-sm px-gutter-md py-gutter-sm"
            onSubmit={(e) => {
              e.preventDefault();
              const v = new FormData(e.currentTarget).get("name")?.toString().trim();
              if (v) props.onRename(v);
              setRenaming(false);
            }}
          >
            <span className="shrink-0"><EngineIcon engine={s.engine} size={16} /></span>
            <input
              name="name"
              aria-label={L.chatName(props.title)}
              defaultValue={props.title}
              maxLength={96}
              dir="auto"
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              onBlur={() => setRenaming(false)}
              onKeyDown={(e) => e.key === "Escape" && setRenaming(false)}
              className="min-w-0 flex-1 h-8 rounded-md border border-light-outline dark:border-dark-outline bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest px-gutter-sm font-body text-body-md text-light-on-surface dark:text-dark-on-surface focus:outline-none"
            />
          </form>
        ) : (
          <button type="button" onClick={props.onOpen} aria-current={props.active ? "true" : undefined} className="flex-1 min-w-0 flex items-center gap-gutter-sm ps-gutter-md pe-gutter-xs py-gutter-sm text-start">
            <span className="shrink-0"><EngineIcon engine={s.engine} size={16} /></span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-gutter-xs min-w-0">
                {props.pinned && <Ms n="push_pin" className={`text-[11px] shrink-0 ${TV}`} />}
                <span className={`font-body text-body-md ${TS} truncate`} dir="auto">{props.title}</span>
              </span>
              <span className={`block font-label text-label-sm ${TV} truncate`}>{L.startedAtLabel} {fullDate(s.createdAt)}</span>
            </span>
            <span className={`shrink-0 rounded-sm px-gutter-sm py-0.5 font-label text-label-sm ${badge.cls}`}>{badge.text}</span>
            <span className={`shrink-0 inline-flex items-center gap-gutter-xs font-label text-label-sm ${TV} min-w-[4.5rem] justify-end`} title={`${L.lastActive}: ${fullDate(s.lastActivity)}`}>
              <Ms n="schedule" className="text-[13px]" />
              {relTime(s.lastActivity)}
            </span>
          </button>
        )}
        {!renaming && (
          <button ref={trigger} type="button" title={L.optionsFor(props.title)} aria-label={L.optionsFor(props.title)} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)} className={`${menu ? "opacity-100 bg-light-surface-container-highest dark:bg-dark-surface-container-highest" : "opacity-0 group-hover:opacity-100 focus:opacity-100"} me-gutter-sm shrink-0 inline-flex size-7 items-center justify-center rounded-md ${TV} hover:bg-light-surface-container-highest dark:hover:bg-dark-surface-container-highest hover:text-light-on-surface dark:hover:text-dark-on-surface transition-all`}>
            <Ms n="more_horiz" className="text-[15px]" />
          </button>
        )}
        {menu && (
          <div role="menu" aria-label={L.optionsFor(props.title)} className="absolute top-full end-gutter-sm -mt-1 z-50 w-48 rounded-lg border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low shadow-lg p-gutter-xs">
            <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(props.onPin)}>
              <Ms n="push_pin" className={MENU_ICON} /> {props.pinned ? L.unpin : L.pinChat}
            </button>
            <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(() => setRenaming(true))}>
              <Ms n="edit" className={MENU_ICON} /> {L.rename}
            </button>
            <button type="button" role="menuitem" disabled={deleteDisabled} className={`${MENU_ROW} !text-light-error dark:!text-dark-error disabled:opacity-50 disabled:cursor-not-allowed`} onClick={() => choose(props.onDelete)}>
              <Ms n="delete" className="text-[14px]" /> {L.deleteChat}
            </button>
          </div>
        )}
      </div>
    </li>
  );
}
