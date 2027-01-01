/**
 * صفحة المشروع: تنفتح من «بدء العمل» في صفحة المشاريع أو من مشروع مثبّت في القائمة الجانبية.
 * تعرض محادثات المشروع (الأحدث نشاطاً أولاً) مع وقت البدء وآخر نشاط، ولكل محادثة قائمة (تثبيت، إعادة تسمية، حذف).
 * تحت: مربع الكتابة الفعلي نفسه اللي في المحادثة (يجي من App)؛ أول رسالة تبدأ محادثة جديدة في المشروع وتنرسل لها.
 * phone: على الجوال كل صف سطرين (العنوان وآخر نشاط، ثم الحالة ووقت البدء)، وزر ⋯ ظاهر دائماً (ما فيه hover)، والأزرار 44px.
 */
import { useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { SessionInfo } from "@seework/shared";
import { groupProjects, projectKey, relTime } from "../sidebarModel";
import { hasUnmerged, UnmergedMark } from "../UnmergedBar";
import { EngineIcon } from "../icons";
import { dateLocale } from "../composerLocale";
import { Ms } from "./Ms";
import { shareChat } from "../shareChat";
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
const MENU_ICON = `text-icon-sm ${TV}`;

const baseName = (dir: string) => dir.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || dir;
const fullDate = (t: number) => new Date(t).toLocaleString(dateLocale(), { dateStyle: "medium", timeStyle: "short" });

/** بدون علامة لو خلص الرد عادي */
function statusBadge(s: SessionInfo, lost: boolean): { text: string; cls: string } | null {
  if (lost) return { text: L.unavailable, cls: MUTED };
  if (s.status === "running") return { text: L.running, cls: OK };
  if (s.status === "awaiting-approval" || s.status === "awaiting-answer") return { text: L.awaitingApproval, cls: WARN };
  return s.status === "error" || s.turnFailed ? { text: L.todayError, cls: WARN } : null;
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
  /** قائمة مهام المشروع، وعددها (بعد ما توصل) */
  tasks?: ReactNode;
  taskCount?: number | undefined;
  loadTasks?: (sessionId: string) => void;
  /** تبويب Git: يقرأ مستودع المشروع عن طريق محادثة فيه */
  git?: (sessionId: string) => ReactNode;
  /** تبويب الخريطة المعمارية */
  arch?: (sessionId: string) => ReactNode;
  /** تبويب الأمان */
  safety?: (sessionId: string) => ReactNode;
  /** تبويب المشاريع المربوطة، وعددها */
  links?: (sessionId: string) => ReactNode;
  linkCount?: number | undefined;
  /** مربع الكتابة (Composer المحادثة) */
  composer: ReactNode;
  onPinChat: (s: SessionInfo) => void;
  onRenameChat: (s: SessionInfo, name: string) => void;
  onDeleteChat: (s: SessionInfo) => void;
  onPin: () => void;
  onSettings: () => void;
  /** يفتح مجلد المشروع في مستكشف الملفات، من بيانات محادثة فيه. الكمبيوتر بس */
  onOpenFolder?: (sessionId: string) => void;
  /** هيكل الجوال (تحت 760px) */
  phone?: boolean;
}) {
  const artk = useContext(ArtkUi);
  const phone = !!props.phone;
  // أزرار الرأس: 44px على الجوال (عناصر اللمس)
  const headBtn = phone ? "size-11" : "size-10";
  const key = projectKey(props.dir);
  const chats = useMemo(() => groupProjects(props.sessions).find((p) => p.key === key)?.sessions ?? [], [props.sessions, key]);
  const [tab, setTab] = useState<"chats" | "tasks" | "git" | "links" | "arch" | "safety">("chats");
  const { loadTasks } = props;
  const anchor = chats.find((s) => !props.lost[s.id])?.id;
  // محادثة وحدة تكفي لقراءة المستودع: ما نبدّلها مع كل رسالة جديدة، وإلا التبويب يعيد التحميل
  const [gitChat, setGitChat] = useState(anchor);
  const gitId = chats.some((s) => s.id === gitChat && !props.lost[s.id]) ? gitChat : anchor;
  if (gitId !== gitChat) setGitChat(gitId);
  const git = props.git && gitId ? props.git : undefined;
  useEffect(() => {
    if (anchor) loadTasks?.(anchor);
  }, [anchor, loadTasks]);
  const tabButton = (id: "chats" | "tasks" | "git" | "links" | "arch" | "safety", label: string, count: number | undefined) => (
    <button type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`${phone ? "h-11" : "h-8"} ${round} px-gutter-md font-label text-label-lg ${tab === id ? `bg-light-surface-container-high dark:bg-dark-surface-container-high ${TS}` : `${TV} hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low`}`}>
      {label}{count !== undefined && ` (${count})`}
    </button>
  );
  const name = props.name ?? baseName(props.dir);
  const round = artk ? "rounded-lg" : "rounded-sm";
  const card = artk ? "rounded-xl" : "rounded-md";
  const width = "max-w-[1160px]";

  return (
    <main className="flex-1 min-w-0 min-h-0 flex flex-col bg-light-surface dark:bg-dark-surface">
      <div className={`flex-1 min-h-0 overflow-y-auto ${phone ? "px-gutter-md py-gutter-md" : "px-gutter-xl py-gutter-lg"}`}>
        <div className={`mx-auto ${width} space-y-gutter-lg`}>
          <header className="flex flex-wrap items-center justify-between gap-gutter-md border-b border-light-outline-variant dark:border-dark-outline-variant pb-gutter-md">
            {props.tasks || git ? (
              <div role="tablist" aria-label={name} className="sw-ring-tabs flex w-fit max-w-full items-center gap-gutter-xs">
                {tabButton("chats", L.projectChats, chats.length)}
                {props.tasks && tabButton("tasks", L.projectTasks, props.taskCount)}
                {git && tabButton("git", "Git", undefined)}
                {props.arch && gitId && tabButton("arch", L.archMap, undefined)}
                {props.safety && anchor && tabButton("safety", L.safety, undefined)}
                {props.links && anchor && tabButton("links", L.linkedProjects, props.linkCount || undefined)}
              </div>
            ) : <h2 className={`m-0 font-label text-label-lg ${TV}`}>{L.projectChats} ({chats.length})</h2>}
            <div className={`flex min-w-0 items-center gap-gutter-xs${phone ? " w-full" : ""}`}>
              <h1 className={`m-0 min-w-0 truncate font-headline text-headline-md ${TS} ${phone ? "flex-1" : "me-gutter-xs max-w-[320px]"}`} dir="auto" title={props.dir}>{name}</h1>
              {props.onOpenFolder && (
                <button type="button" title={L.openProjectFolder} aria-label={L.openProjectFolder} disabled={!anchor} onClick={() => anchor && props.onOpenFolder!(anchor)} className={`inline-flex shrink-0 ${headBtn} items-center justify-center ${round} ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface disabled:opacity-40`}>
                  <Ms n="folder_open" className="text-icon-2xl" />
                </button>
              )}
              <PinButton pinned={props.pinned} onClick={props.onPin} className={`shrink-0 ${headBtn} ${round}`} iconClass="text-icon-xl" />
              <button type="button" title={L.projectSettings} aria-label={L.projectSettings} onClick={props.onSettings} className={`inline-flex shrink-0 ${headBtn} items-center justify-center ${round} ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface`}>
                <Ms n="settings" className="text-icon-2xl" />
              </button>
            </div>
          </header>

          <section aria-label={tab === "tasks" ? L.projectTasks : tab === "git" && git ? "Git" : tab === "links" ? L.linkedProjects : tab === "arch" ? L.archMap : tab === "safety" ? L.safety : L.projectChats} className="space-y-gutter-sm">
            {tab === "safety" && props.safety && anchor ? props.safety(anchor) : tab === "arch" && props.arch && gitId ? props.arch(gitId) : tab === "links" && props.links && anchor ? props.links(anchor) : tab === "git" && git ? git(gitId!) : tab === "tasks" ? props.tasks : chats.length === 0 ? (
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
                    phone={phone}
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
export function ProjectChatRow(props: {
  session: SessionInfo;
  title: string;
  /** اسم المشروع بدل وقت البدء (صفحة المحادثات) */
  sub?: string;
  /** سبب الانتظار بدل الحالة */
  note?: string | null;
  pinned: boolean;
  lost: boolean;
  active: boolean;
  phone: boolean;
  onOpen: () => void;
  onPin: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}) {
  const { menu, setMenu, wrap, trigger, choose } = useRowMenu();
  const [renaming, setRenaming] = useState(false);
  const s = props.session;
  const badge = props.note && !props.lost ? { text: props.note, cls: WARN } : statusBadge(s, props.lost);
  // ما تنحذف وهي تبدّل محرّكها أو فيه عملية على نسختها
  const deleteDisabled = !!s.workspaceOp || !!s.switchingEngine;
  const statusChip = badge && <span className={`shrink-0 rounded-sm px-gutter-sm py-0.5 font-label text-label-sm ${badge.cls}`}>{badge.text}</span>;
  const lastActive = (
    <span className={`shrink-0 inline-flex items-center gap-gutter-xs font-label text-label-sm ${TV} ${props.phone ? "" : "min-w-[4.5rem] justify-end"}`} title={`${L.lastActive}: ${fullDate(s.lastActivity)}`}>
      <Ms n="schedule" className="text-icon-sm" />
      {relTime(s.lastActivity)}
    </span>
  );
  return (
    <li onContextMenu={(e) => {
      if ((e.target as HTMLElement).closest("input")) return;
      e.preventDefault();
      setMenu(true);
    }} className={`group relative flex items-center first:rounded-t-[inherit] last:rounded-b-[inherit] hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high transition-colors duration-state-change ${props.active ? "bg-light-surface-container dark:bg-dark-surface-container" : ""}`}>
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
          <button type="button" onClick={props.onOpen} aria-current={props.active ? "true" : undefined} className={`flex-1 min-w-0 flex items-center gap-gutter-sm ps-gutter-md pe-gutter-xs text-start ${props.phone ? "py-gutter-sm min-h-14" : "py-gutter-sm"}`}>
            <span className="shrink-0"><EngineIcon engine={s.engine} size={16} /></span>
            {props.phone ? (
              // الجوال: سطرين بدل أعمدة جنب العنوان (ما يتقص العنوان ولا وقت البدء)
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className="flex items-center gap-gutter-xs min-w-0">
                  {props.pinned && <Ms n="push_pin" className={`text-icon-xs shrink-0 ${TV}`} />}
                  <span className={`flex-1 min-w-0 font-body text-body-md ${TS} truncate`} dir="auto">{props.title}</span>
                  {hasUnmerged(s) && <UnmergedMark />}
                  {lastActive}
                </span>
                <span className="flex items-center gap-gutter-xs min-w-0">
                  {statusChip}
                  <span className={`min-w-0 font-label text-label-sm ${TV} truncate`}>{props.sub ? <bdi>{props.sub}</bdi> : <>{L.startedAtLabel} {fullDate(s.createdAt)}</>}</span>
                </span>
              </span>
            ) : (
              <>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-gutter-xs min-w-0">
                    {props.pinned && <Ms n="push_pin" className={`text-icon-xs shrink-0 ${TV}`} />}
                    <span className={`font-body text-body-md ${TS} truncate`} dir="auto">{props.title}</span>
                    {hasUnmerged(s) && <UnmergedMark />}
                  </span>
                  <span className={`block font-label text-label-sm ${TV} truncate`}>{props.sub ? <bdi>{props.sub}</bdi> : <>{L.startedAtLabel} {fullDate(s.createdAt)}</>}</span>
                </span>
                {statusChip}
                {lastActive}
              </>
            )}
          </button>
        )}
        {!renaming && (
          <button ref={trigger} type="button" title={L.optionsFor(props.title)} aria-label={L.optionsFor(props.title)} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)} className={`${menu ? "opacity-100 bg-light-surface-container-highest dark:bg-dark-surface-container-highest" : props.phone ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus:opacity-100"} me-gutter-sm shrink-0 inline-flex ${props.phone ? "size-11" : "size-7"} items-center justify-center rounded-md ${TV} hover:bg-light-surface-container-highest dark:hover:bg-dark-surface-container-highest hover:text-light-on-surface dark:hover:text-dark-on-surface transition-all`}>
            <Ms n="more_horiz" className="text-icon-md" />
          </button>
        )}
        {menu && (
          <div role="menu" aria-label={L.optionsFor(props.title)} className="absolute top-full end-gutter-sm -mt-1 z-modal w-48 rounded-lg border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low shadow-lg p-gutter-xs">
            <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(props.onPin)}>
              <Ms n="push_pin" className={MENU_ICON} /> {props.pinned ? L.unpin : L.pinChat}
            </button>
            <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(() => setRenaming(true))}>
              <Ms n="edit" className={MENU_ICON} /> {L.rename}
            </button>
            <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(() => shareChat(s.id))}>
              <Ms n="send" className={MENU_ICON} /> {L.shareChat}
            </button>
            <button type="button" role="menuitem" disabled={deleteDisabled} className={`${MENU_ROW} !text-light-error dark:!text-dark-error disabled:opacity-50 disabled:cursor-not-allowed`} onClick={() => choose(props.onDelete)}>
              <Ms n="delete" className="text-icon-sm" /> {L.deleteChat}
            </button>
          </div>
        )}
      </div>
    </li>
  );
}
