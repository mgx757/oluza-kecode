/**
 * المشاريع (docs/seework-design/stitch/seework_3): بطاقات المشاريع الحقيقية من الجلسات.
 * قسم «مستودعات حساب GitHub» ما ينعرض: SeeWork ما يعرف حسابك في GitHub (بيانات غير متوفرة).
 */
import { useContext, useMemo, useState } from "react";
import type { SessionInfo } from "@seework/shared";
import type { TasksInfo } from "../useServer";
import { groupProjects, projectKey, type Project } from "../sidebarModel";
import { Ms } from "./Ms";
import { L } from "./strings";
import { ArtkUi } from "./design";
import { GithubMark } from "../icons";
import { GithubAdd, type CloneTools } from "./GithubAdd";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const ICON_BTN = `inline-flex size-8 items-center justify-center rounded ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface transition-colors duration-state-change`;
const GITHUB = "M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2c-3.3.7-4-1.6-4-1.6-.6-1.4-1.4-1.8-1.4-1.8-1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.8-1.6-2.7-.3-5.5-1.3-5.5-6 0-1.2.5-2.3 1.3-3.1-.1-.4-.6-1.6.1-3.2 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0c2.3-1.5 3.3-1.2 3.3-1.2.7 1.6.2 2.8.1 3.2.8.8 1.3 1.9 1.3 3.1 0 4.7-2.8 5.7-5.5 6 .4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .3z";

type Kind = "local" | "github";
type Filter = "all" | Kind | "imported";
const kindOf = (p: Project): Kind => (p.sessions.some((s) => !!s.workspace?.pr) ? "github" : "local");

export function SwProjects(props: {
  sessions: SessionInfo[];
  names: Record<string, { name?: string; pinned?: boolean } | undefined>;
  tasks: Record<string, TasksInfo | undefined>;
  onStart: (dir: string) => void;
  onSettings: (dir: string) => void;
  /** تثبيت المشروع أو إلغاؤه (نفس تفضيل التثبيت في القائمة الجانبية) */
  onPin: (key: string) => void;
  onAddFolder: () => void;
  onClone: () => void;
  /** التنزيل من خانة الرابط في الصفحة. بدونها (الجوال) زر الربط يفتح النافذة */
  clone?: CloneTools;
  /** مشروع الجلسة المفتوحة: إطار مميّز على بطاقته (ARTK1) */
  activeDir?: string;
}) {
  const artk = useContext(ArtkUi);
  // المثبّتة أولاً، والباقي بترتيبه (الأحدث نشاطاً)
  const projects = useMemo(
    () => groupProjects(props.sessions)
      .map((p) => ({ ...p, name: props.names[p.key]?.name ?? p.name }))
      .sort((a, b) => Number(!!props.names[b.key]?.pinned) - Number(!!props.names[a.key]?.pinned)),
    [props.sessions, props.names],
  );
  const isPinned = (p: Project) => !!props.names[p.key]?.pinned;
  const [filter, setFilter] = useState<Filter>("all");
  // «مستورد»: SeeWork ما يحفظ مصدر المشروع (مستنسخ أو لا)، فالعدد صفر لين يتوفر
  const count = (f: Filter) => (f === "all" ? projects.length : projects.filter((p) => kindOf(p) === f).length);
  const shown = filter === "all" ? projects : projects.filter((p) => kindOf(p) === filter);
  const tasksFor = (p: Project) => Object.values(props.tasks).find((t) => t && projectKey(t.dir) === p.key)?.tasks.filter((t) => !t.doneAt).length;
  const tab = (f: Filter, label: string) => (
    <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} className={filter === f ? `rounded-sm bg-light-surface-container-high dark:bg-dark-surface-container-high px-gutter-md py-gutter-xs font-label text-label-sm ${TS}` : `rounded-sm px-gutter-md py-gutter-xs font-label text-label-sm ${TV} hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low`}>
      {label} ({count(f)})
    </button>
  );
  if (artk) return <ArtkProjects shown={shown} tab={tab} tasksFor={tasksFor} isPinned={isPinned} {...props} />;
  return (
    <main className="flex-1 min-w-0 overflow-y-auto px-gutter-xl py-gutter-lg bg-light-surface dark:bg-dark-surface">
      <div className="max-w-6xl mx-auto space-y-gutter-lg">
        <div className="flex flex-wrap items-center justify-between gap-gutter-md border-b border-light-outline-variant dark:border-dark-outline-variant pb-gutter-sm">
          <div className="flex flex-wrap items-center gap-gutter-xs" role="tablist" aria-label={L.filterProjects}>
            {tab("all", L.all)}
            {tab("local", L.local)}
            {tab("github", "GitHub")}
            {tab("imported", L.imported)}
          </div>
          <div className="flex flex-wrap items-center gap-gutter-xs">
            {props.clone ? <GithubAdd {...props.clone} /> : (
              <button type="button" title={L.githubLink} aria-label={L.githubLink} onClick={props.onClone} className={ICON_BTN}>
                <Ms n="link" className="text-[16px]" />
              </button>
            )}
            <button type="button" title={L.cloneRepo} aria-label={L.cloneRepo} onClick={props.onClone} className={ICON_BTN}>
              <Ms n="cloud_download" className="text-[16px]" />
            </button>
            <button type="button" title={L.addLocalFolder} aria-label={L.addLocalFolder} onClick={props.onAddFolder} className="inline-flex size-8 items-center justify-center rounded text-light-primary dark:text-dark-primary hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high transition-colors duration-state-change">
              <Ms n="create_new_folder" className="text-[16px]" />
            </button>
          </div>
        </div>

        <section aria-label={L.projectList} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-gutter-md">
          {shown.map((p) => {
            const kind = kindOf(p);
            const branch = p.sessions.find((s) => s.workspace?.branch)?.workspace?.branch;
            const tasks = tasksFor(p);
            return (
              <article key={p.key} data-sw-glass="tint" className="rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low p-gutter-md flex flex-col justify-between gap-gutter-md">
                <div className="space-y-gutter-sm">
                  <div className="flex items-start justify-between gap-gutter-sm">
                    <div className="flex items-center gap-gutter-sm min-w-0">
                      {kind === "github"
                        ? <svg className={`size-3.5 shrink-0 ${TV}`} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d={GITHUB} /></svg>
                        : <Ms n="folder" className={`text-[15px] ${TV}`} />}
                      <h2 className={`font-title text-title-md ${TS} truncate`} dir="auto">{p.name}</h2>
                    </div>
                    <span className={`shrink-0 rounded-sm bg-light-surface-container dark:bg-dark-surface-container px-gutter-sm py-gutter-xs font-label text-label-sm ${TV}`}>{kind === "github" ? "GitHub" : L.local}</span>
                  </div>
                  <p dir="ltr" className={`font-mono text-mono-sm ${TV} truncate`} title={p.dir}>{p.dir}</p>
                  <div className={`flex flex-wrap items-center gap-gutter-md pt-gutter-xs font-label text-label-sm ${TV}`}>
                    <span className="inline-flex items-center gap-gutter-xs"><Ms n="chat_bubble" className="text-[13px]" /> {L.chatCount(p.sessions.length)}</span>
                    {tasks !== undefined && <span className="inline-flex items-center gap-gutter-xs"><Ms n="checklist" className="text-[13px]" /> {L.taskCount(tasks)}</span>}
                    {branch && <span className="inline-flex items-center gap-gutter-xs" dir="ltr"><Ms n="commit" className="text-[13px]" /> {branch}</span>}
                  </div>
                </div>
                <div className="pt-gutter-sm border-t border-light-outline-variant dark:border-dark-outline-variant flex items-center justify-between gap-gutter-sm">
                  <button type="button" onClick={() => props.onStart(p.dir)} className="h-7 rounded-sm bg-light-primary dark:bg-dark-primary px-gutter-md font-label text-label-sm text-light-on-primary dark:text-dark-on-primary hover:opacity-90">{L.openProject}</button>
                  <div className="flex items-center gap-gutter-xs">
                    <PinButton pinned={isPinned(p)} onClick={() => props.onPin(p.key)} className="size-7 rounded-sm" />
                    <button type="button" title={L.projectSettings} aria-label={L.projectSettings} onClick={() => props.onSettings(p.dir)} className={`inline-flex size-7 items-center justify-center rounded-sm ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high`}>
                      <Ms n="settings" className="text-[18px]" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      </div>
    </main>
  );
}

/** زر الدبوس جنب قائمة المشروع: مضاء لما يكون مثبّتاً */
export function PinButton(props: { pinned: boolean; onClick: () => void; className: string; iconClass?: string }) {
  const label = props.pinned ? L.unpinProject : L.pinProject;
  // المثبّت: خلفية فاتحة بإطار وأيقونة بلون النص (بدل الأيقونة البيضاء على الأساس الغامق)
  const tone = props.pinned
    ? "bg-light-surface-container-high dark:bg-dark-surface-container-high border border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container-highest dark:hover:bg-dark-surface-container-highest"
    : `${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface`;
  return (
    <button type="button" aria-pressed={props.pinned} title={label} aria-label={label} onClick={props.onClick} className={`inline-flex items-center justify-center ${props.className} ${tone} transition-colors duration-state-change`}>
      <Ms n="push_pin" className={props.iconClass ?? "text-[14px]"} />
    </button>
  );
}

/* ===== ARTK1 (stitch_/_2): أزرار بنص، وبطاقات أعرض بأيقونة في صندوق، وإطار على المشروع النشط ===== */
const SOFT_BTN = `size-8 inline-flex items-center justify-center rounded-lg border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low ${TS} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high transition-colors duration-state-change`;
const PRIMARY_BTN = "size-8 inline-flex items-center justify-center rounded-lg bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90 transition-opacity duration-state-change";

function ArtkProjects(props: {
  shown: Project[];
  tab: (f: Filter, label: string) => JSX.Element;
  tasksFor: (p: Project) => number | undefined;
  isPinned: (p: Project) => boolean;
  activeDir?: string;
  onStart: (dir: string) => void;
  onSettings: (dir: string) => void;
  onPin: (key: string) => void;
  onAddFolder: () => void;
  onClone: () => void;
  clone?: CloneTools;
}) {
  const activeKey = props.activeDir ? projectKey(props.activeDir) : null;
  return (
    <main className="flex-1 min-w-0 overflow-y-auto px-gutter-xl py-gutter-lg bg-light-surface dark:bg-dark-surface">
      <div className="mx-auto max-w-[1160px] space-y-gutter-lg">
        <div className="flex flex-wrap items-center justify-between gap-gutter-md border-b border-light-outline-variant/70 dark:border-dark-outline-variant/70 pb-gutter-sm">
          <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label={L.filterProjects}>
            {props.tab("all", L.all)}
            {props.tab("local", L.local)}
            {props.tab("github", "GitHub")}
            {props.tab("imported", L.imported)}
          </div>
          <div className="flex flex-wrap items-center gap-gutter-xs">
            {props.clone ? <GithubAdd {...props.clone} /> : (
              <button type="button" title={L.connectGithub} aria-label={L.connectGithub} onClick={props.onClone} className="gh-connect">
                <span className="gh-connect-in"><GithubMark size={17} /><span>{L.connectGithub}</span></span>
              </button>
            )}
            <button type="button" title={L.newProject} aria-label={L.newProject} onClick={props.onAddFolder} className={PRIMARY_BTN}>
              <Ms n="create_new_folder" className="text-[15px]" />
            </button>
          </div>
        </div>

        <section aria-label={L.projectList} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-gutter-md">
          {props.shown.map((p) => {
            const kind = kindOf(p);
            const branch = p.sessions.find((s) => s.workspace?.branch)?.workspace?.branch;
            const tasks = props.tasksFor(p);
            const active = p.key === activeKey;
            return (
              <article key={p.key} data-sw-glass="tint" className={`rounded-xl border ${active ? "border-light-primary/50 dark:border-dark-primary/50" : "border-light-outline-variant dark:border-dark-outline-variant"} bg-light-surface-container-low dark:bg-dark-surface-container-low p-gutter-md flex flex-col justify-between gap-gutter-md shadow-sm transition-colors duration-state-change`}>
                <div className="space-y-gutter-sm">
                  <div className="flex items-start justify-between gap-gutter-sm">
                    <div className="flex items-center gap-gutter-sm min-w-0">
                      <span className={`inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-light-surface dark:bg-dark-surface border border-light-outline-variant dark:border-dark-outline-variant ${TS}`}>
                        {kind === "github" ? <svg className="size-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d={GITHUB} /></svg> : <Ms n="folder" className="text-[16px]" />}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-gutter-xs">
                          <h2 className={`font-title text-title-md ${TS} truncate`} dir="auto">{p.name}</h2>
                          {active && <span className="size-1.5 rounded-full bg-success shrink-0" title={L.activeProject} />}
                        </div>
                        <p dir="ltr" className={`font-mono text-mono-sm ${TV} truncate`} title={p.dir}>{p.dir}</p>
                      </div>
                    </div>
                    <span className={`shrink-0 rounded-md bg-light-surface-container dark:bg-dark-surface-container border border-light-outline-variant/60 dark:border-dark-outline-variant/60 px-2 py-0.5 font-label text-label-sm ${TV}`}>{kind === "github" ? "GitHub" : L.local}</span>
                  </div>
                  <div className={`flex flex-wrap items-center gap-gutter-md pt-gutter-xs font-label text-label-sm ${TV}`}>
                    <span className="inline-flex items-center gap-gutter-xs"><Ms n="chat_bubble_outline" className="text-[13px]" /> {L.chatCount(p.sessions.length)}</span>
                    {tasks !== undefined && <span className="inline-flex items-center gap-gutter-xs"><Ms n="checklist" className="text-[13px]" /> {L.taskCount(tasks)}</span>}
                    {branch && <span className="inline-flex items-center gap-gutter-xs font-mono text-mono-sm" dir="ltr"><Ms n="commit" className="text-[13px]" /> {branch}</span>}
                  </div>
                </div>
                <div className="pt-gutter-sm border-t border-light-outline-variant/60 dark:border-dark-outline-variant/60 flex items-center justify-between gap-gutter-sm">
                  <button type="button" onClick={() => props.onStart(p.dir)} className="h-7 rounded-lg bg-light-primary dark:bg-dark-primary px-gutter-md font-label text-label-sm text-light-on-primary dark:text-dark-on-primary hover:opacity-90 transition-opacity">{L.openProject}</button>
                  <div className="flex items-center gap-gutter-xs">
                    <PinButton pinned={props.isPinned(p)} onClick={() => props.onPin(p.key)} className="size-7 rounded-md" />
                    <button type="button" title={L.projectSettings} aria-label={L.projectSettings} onClick={() => props.onSettings(p.dir)} className={`inline-flex size-7 items-center justify-center rounded-md ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface`}>
                      <Ms n="settings" className="text-[18px]" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      </div>
    </main>
  );
}
