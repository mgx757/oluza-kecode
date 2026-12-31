/**
 * المشاريع (docs/seework-design/stitch/seework_3): بطاقات المشاريع الحقيقية من الجلسات.
 * قسم «مستودعات حساب GitHub» ما ينعرض: SeeWork ما يعرف حسابك في GitHub (بيانات غير متوفرة).
 */
import { useContext, useMemo, useState } from "react";
import type { SessionInfo } from "@seework/shared";
import type { TasksInfo } from "../useServer";
import { groupProjects, isScratch, projectKey, type Project } from "../sidebarModel";
import { avatarColors, initials, LOOSE_KEY } from "./artk3Projects";
import { Ms } from "./Ms";
import { L } from "./strings";
import { ArtkUi } from "./design";
import { GithubMark } from "../icons";
import { GithubAdd, type CloneTools } from "./GithubAdd";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const ICON_BTN = `inline-flex size-8 items-center justify-center rounded ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface transition-colors duration-state-change`;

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
  /** استيراد محادثات Claude Code وCodex (على الكمبيوتر بس) */
  onImport?: () => void;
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
  // نفس ألوان الشريط الجانبي: من كل المشاريع، فالتصفية ما تغيّر لون مشروع
  const colors = avatarColors([...projects.map((p) => p.key), ...(props.sessions.some((s) => isScratch(s)) ? [LOOSE_KEY] : [])]);
  if (artk) return <ArtkProjects shown={shown} colors={colors} tab={tab} tasksFor={tasksFor} isPinned={isPinned} {...props} />;
  return (
    <main className="flex-1 min-w-0 overflow-y-auto px-gutter-xl py-gutter-lg bg-light-surface dark:bg-dark-surface">
      <div className="max-w-6xl mx-auto space-y-gutter-lg">
        <div className="flex flex-wrap items-center justify-between gap-gutter-md border-b border-light-outline-variant dark:border-dark-outline-variant pb-gutter-sm">
          <div className="sw-ring-tabs flex flex-wrap items-center gap-gutter-xs" role="tablist" aria-label={L.filterProjects}>
            {tab("all", L.all)}
            {tab("local", L.local)}
            {tab("github", "GitHub")}
            {tab("imported", L.imported)}
          </div>
          <div className="flex flex-wrap items-center gap-gutter-xs">
            {props.onImport && (
              <button type="button" title={L.importChats} aria-label={L.importChats} onClick={props.onImport} className="gh-connect">
                <span className="gh-connect-in"><Ms n="download" className="text-icon-lg" /><span>{L.importShort}</span></span>
              </button>
            )}
            {props.clone ? <GithubAdd {...props.clone} /> : (
              <button type="button" title={L.githubLink} aria-label={L.githubLink} onClick={props.onClone} className={ICON_BTN}>
                <Ms n="link" className="text-icon-md" />
              </button>
            )}
            <button type="button" title={L.cloneRepo} aria-label={L.cloneRepo} onClick={props.onClone} className={ICON_BTN}>
              <Ms n="cloud_download" className="text-icon-md" />
            </button>
            <button type="button" title={L.addLocalFolder} aria-label={L.addLocalFolder} onClick={props.onAddFolder} className="inline-flex size-8 items-center justify-center rounded text-light-primary dark:text-dark-primary hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high transition-colors duration-state-change">
              <Ms n="create_new_folder" className="text-icon-md" />
            </button>
          </div>
        </div>

        <section aria-label={L.projectList} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-gutter-md">
          {shown.map((p) => <ProjectCard key={p.key} {...props} project={p} color={colors[p.key]!} tasks={tasksFor(p)} pinned={isPinned(p)} />)}
        </section>
      </div>
    </main>
  );
}

/** بطاقة المشروع بشكل بطاقات «المكونات الإضافية»: صورته بلونه، واسمه، وأيقوناته. الضغط على البطاقة يفتحه، ومساره وفرعه بالتمرير */
function ProjectCard(props: { project: Project; color: string; tasks: number | undefined; pinned: boolean; active?: boolean; onStart: (dir: string) => void; onSettings: (dir: string) => void; onPin: (key: string) => void }) {
  const { project: p, tasks, active } = props;
  const branch = p.sessions.find((s) => s.workspace?.branch)?.workspace?.branch;
  const github = kindOf(p) === "github";
  return (
    <article data-sw-glass="tint" title={[p.dir, branch].filter(Boolean).join("\n")} className={`group relative flex items-center gap-gutter-md rounded-xl border ${active ? "border-light-primary/60 dark:border-dark-primary/60" : "border-light-outline-variant dark:border-dark-outline-variant"} bg-light-surface-container-low dark:bg-dark-surface-container-low px-gutter-md py-3 min-h-[76px] hover:bg-light-surface-container dark:hover:bg-dark-surface-container transition-colors duration-state-change`}>
      <span className="relative shrink-0 inline-flex size-11 items-center justify-center rounded-xl font-title text-title-md text-white" style={{ background: props.color }} aria-hidden="true">
        <bdi>{initials(p.name)}</bdi>
        {github && <span className={`absolute -bottom-1 -end-1 inline-flex size-5 items-center justify-center rounded-full border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface ${TS}`}><GithubMark size={12} /></span>}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-gutter-xs">
          <h2 className="m-0 min-w-0 flex"><button type="button" dir="auto" aria-label={`${L.openProject}: ${p.name}`} onClick={() => props.onStart(p.dir)} className={`min-w-0 truncate font-title text-title-md ${TS} text-start after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-light-primary dark:focus-visible:after:outline-dark-primary`}>{p.name}</button></h2>
          {active && <span className="size-1.5 rounded-full bg-success shrink-0" title={L.activeProject} />}
        </div>
        <p className={`m-0 mt-0.5 truncate font-label text-label-md ${TV}`}>{L.chatCount(p.sessions.length)}{tasks ? ` · ${L.taskCount(tasks)}` : ""}{github ? <span className="sr-only"> · GitHub</span> : null}</p>
      </div>
      <div className="relative z-raised flex shrink-0 items-center gap-gutter-xs">
        <PinButton pinned={props.pinned} onClick={() => props.onPin(p.key)} className={CARD_BTN} iconClass="text-icon-lg" />
        <button type="button" title={L.projectSettings} aria-label={L.projectSettings} onClick={() => props.onSettings(p.dir)} className={`inline-flex items-center justify-center ${CARD_BTN} ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface`}>
          <Ms n="settings" className="text-icon-lg" />
        </button>
      </div>
    </article>
  );
}
const CARD_BTN = "size-9 rounded-lg border border-light-outline-variant dark:border-dark-outline-variant";

/** زر الدبوس جنب قائمة المشروع: مضاء لما يكون مثبّتاً */
export function PinButton(props: { pinned: boolean; onClick: () => void; className: string; iconClass?: string }) {
  const label = props.pinned ? L.unpinProject : L.pinProject;
  // المثبّت: خلفية فاتحة بإطار وأيقونة بلون النص (بدل الأيقونة البيضاء على الأساس الغامق)
  const tone = props.pinned
    ? "bg-light-surface-container-high dark:bg-dark-surface-container-high border border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container-highest dark:hover:bg-dark-surface-container-highest"
    : `${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface`;
  return (
    <button type="button" aria-pressed={props.pinned} title={label} aria-label={label} onClick={props.onClick} className={`inline-flex items-center justify-center ${props.className} ${tone} transition-colors duration-state-change`}>
      <Ms n="push_pin" className={props.iconClass ?? "text-icon-sm"} />
    </button>
  );
}

/* ===== ARTK1 (stitch_/_2): أزرار بنص، وبطاقات أعرض بأيقونة في صندوق، وإطار على المشروع النشط ===== */
const PRIMARY_BTN = "size-8 inline-flex items-center justify-center rounded-lg bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90 transition-opacity duration-state-change";

function ArtkProjects(props: {
  shown: Project[];
  colors: Record<string, string>;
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
  /** استيراد محادثات Claude Code وCodex (على الكمبيوتر بس) */
  onImport?: () => void;
}) {
  const activeKey = props.activeDir ? projectKey(props.activeDir) : null;
  return (
    <main className="flex-1 min-w-0 overflow-y-auto px-gutter-xl py-gutter-lg bg-light-surface dark:bg-dark-surface">
      <div className="mx-auto max-w-[1160px] space-y-gutter-lg">
        <div className="flex flex-wrap items-center justify-between gap-gutter-md border-b border-light-outline-variant/70 dark:border-dark-outline-variant/70 pb-gutter-sm">
          <div className="sw-ring-tabs flex flex-wrap items-center gap-1" role="tablist" aria-label={L.filterProjects}>
            {props.tab("all", L.all)}
            {props.tab("local", L.local)}
            {props.tab("github", "GitHub")}
            {props.tab("imported", L.imported)}
          </div>
          <div className="flex flex-wrap items-center gap-gutter-xs">
            {props.onImport && (
              <button type="button" title={L.importChats} aria-label={L.importChats} onClick={props.onImport} className="gh-connect">
                <span className="gh-connect-in"><Ms n="download" className="text-icon-lg" /><span>{L.importShort}</span></span>
              </button>
            )}
            {props.clone ? <GithubAdd {...props.clone} /> : (
              <button type="button" title={L.connectGithub} aria-label={L.connectGithub} onClick={props.onClone} className="gh-connect">
                <span className="gh-connect-in"><GithubMark size={17} /><span>{L.connectGithub}</span></span>
              </button>
            )}
            <button type="button" title={L.newProject} aria-label={L.newProject} onClick={props.onAddFolder} className={PRIMARY_BTN}>
              <Ms n="create_new_folder" className="text-icon-md" />
            </button>
          </div>
        </div>

        <section aria-label={L.projectList} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-gutter-md">
          {props.shown.map((p) => <ProjectCard key={p.key} {...props} project={p} color={props.colors[p.key]!} tasks={props.tasksFor(p)} pinned={props.isPinned(p)} active={p.key === activeKey} />)}
        </section>
      </div>
    </main>
  );
}
