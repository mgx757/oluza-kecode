import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ENGINES, type ClientCommand, type ProjectEntry, type SessionInfo } from "@seework/shared";
import { CodePanel, CodeToggleContext, OpenFileContext, useCodeKeys, type CodePanelState } from "./CodePanel";
import { COST_SUBSCRIPTION } from "./cost";
import { EngineLogo } from "./engineLogos";
import { IconClose, IconFolder, IconPencil, IconPlay, IconPlus, IconSearch, IconSidebarCollapse, IconSidebarExpand, IconTrash, IconUsage } from "./icons";
import { inTerminal } from "./keys";
import { CARD_STATUS_LABEL, CARD_STATUS_TONE, pendingItems, activeFilters, cardStatus, sortSessions, todayCost, type CardStatus, type ParallelQuery } from "./parallelModel";
import { AddProjectPopover, MoveToProjectPopover } from "./NewSessionPopover";
import { chatContext } from "./moveChat";
import { OFFLINE_MESSAGE } from "./promptAck";
import { addRailProject, expandRailProject, removeRailProject, toggleRailProject, useRail } from "./railProjects";
import { norm } from "./searchModel";
import { InlineRename, ItemMenu, KebabButton, SessionUsageDialog, useItemMenu } from "./SessionMenu";
import { isBusy, lsGet, lsSet, num } from "./sessionUi";
import { folderName, isChatsKey, projectDir, projectKey } from "./sidebarModel";
import type { ChangesInfo, FeedItem, TasksState } from "./useServer";

export interface Row {
  session: SessionInfo;
  status: CardStatus;
  feed: FeedItem[] | undefined;
}

/** صفوف الجلسات بحالتها، مرتبة (تنتظرك ← تعمل ← جاهزة ← اكتملت ← فشلت) ومصفّاة بمرشّحات الرابط */
export function useRows(sessions: SessionInfo[], feeds: Record<string, FeedItem[]>, lost: Record<string, true>, q: ParallelQuery) {
  return useMemo(() => {
    const all = sortSessions(sessions.map((s) => ({ session: s, status: cardStatus(s, feeds[s.id], !!lost[s.id]), feed: feeds[s.id] })));
    const shown = all.filter(
      (r) =>
        (!q.project || projectKey(projectDir(r.session)) === q.project) &&
        (!q.engine || r.session.engine === q.engine) &&
        (!q.status || r.status === q.status) &&
        (!q.mode || (r.session.approvalMode ?? "manual") === q.mode),
    );
    return { all, shown };
  }, [sessions, feeds, lost, q.project, q.engine, q.status, q.mode]);
}

const lastKey = (project: string) => `seework.pr.last.${project}`;

/** الجلسة المختارة تلقائياً: آخر جلسة اخترتها في المشروع (لو الرابط يحدّد مشروعاً)، وإلا أول جلسة تنتظرك، وإلا أول جلسة تعمل، وإلا الأحدث نشاطاً */
export function autoSelect(shown: Row[], project?: string): string | undefined {
  const remembered = project ? lsGet(lastKey(project)) : null;
  if (remembered && shown.some((r) => r.session.id === remembered)) return remembered;
  return (shown.find((r) => r.status === "wait") ?? shown.find((r) => r.status === "run") ?? [...shown].sort((a, b) => b.session.lastActivity - a.session.lastActivity)[0])?.session.id;
}

/** مشروع في الشريط: اسمه وجلساته الظاهرة (بعد مرشّحات الرابط) وعدد كل جلساته */
interface RailGroup {
  key: string;
  dir: string;
  name: string;
  entry?: ProjectEntry;
  rows: Row[];
  total: number;
}

const isChat = (r: Row, chatsKey?: string | null) => isChatsKey(projectKey(projectDir(r.session)), chatsKey);

/** مشاريع الشريط (بدون الدردشات المنفصلة): اللي أضافها المستخدم بترتيبها، ثم بقية المشاريع اللي فيها جلسات بالاسم (ترتيب ثابت ما يتغيّر مع النشاط) */
function railGroups(added: string[], all: Row[], shown: Row[], projects: ProjectEntry[], chatsKey?: string | null): RailGroup[] {
  const entries = new Map(projects.map((p) => [projectKey(p.dir), p]));
  const groups = new Map<string, RailGroup>();
  const ensure = (key: string, dir: string) => {
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { key, dir, name: folderName(dir), entry: entries.get(key), rows: [], total: 0 }));
    return g;
  };
  for (const r of all) if (!isChat(r, chatsKey)) ensure(projectKey(projectDir(r.session)), projectDir(r.session)).total++;
  for (const r of shown) groups.get(projectKey(projectDir(r.session)))?.rows.push(r);
  for (const k of added) {
    const p = entries.get(k);
    if (p && !isChatsKey(k, chatsKey)) ensure(k, p.dir);
  }
  const at = (k: string) => (added.includes(k) ? added.indexOf(k) : added.length);
  return [...groups.values()].sort((a, b) => at(a.key) - at(b.key) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}

/** العرض الضيق: الشريط مطوي دايماً */
const NARROW = "(max-width: 899px)";
export function useNarrow() {
  const [narrow, setNarrow] = useState(() => !!globalThis.matchMedia?.(NARROW).matches);
  useEffect(() => {
    const m = globalThis.matchMedia?.(NARROW);
    if (!m) return;
    const on = () => setNarrow(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return narrow;
}

/** «الجلسات»: شريط الجلسات (ملخص وتصفية وجلسة جديدة) والجلسة المختارة بعرض كامل */
export function ParallelRoom(props: {
  /** قائمة الجلسات وصلت كاملة من الخادم */
  synced?: boolean;
  sessions: SessionInfo[];
  feeds: Record<string, FeedItem[]>;
  lost: Record<string, true>;
  loaded: Record<string, true>;
  changes: Record<string, ChangesInfo>;
  projects: ProjectEntry[];
  titleOf: (s: SessionInfo) => string;
  connected: boolean;
  send: (cmd: ClientCommand) => void;
  loadHistory: (id: string) => void;
  q: ParallelQuery;
  onQuery: (q: ParallelQuery) => void;
  onNew: () => void;
  /** «+» في رأس الشريط: دردشة منفصلة جديدة مباشرة */
  onNewChat: () => void;
  /** نقل دردشة منفصلة إلى مشروع (جلسة جديدة فيه بسياقها) */
  onMoveChat: (s: SessionInfo, dir: string) => void;
  /** جلسة جديدة داخل مجلد مشروع معيّن (لما يكون الرابط مقيّداً بمشروع) */
  onNewIn?: (dir: string) => void;
  /** «فتح في المشاريع» من قائمة المشروع */
  onOpenProjects: () => void;
  /** مفتاح مجلد الدردشات المنفصلة */
  chatsKey?: string | null;
  /** حذف جلسة بمسار الحذف المحروس (تأكيد وعدّ الملفات) */
  onDelete: (s: SessionInfo) => void;
  /** مهام المشاريع (الحالة الفاضية تقترح «جديدة» منها) */
  tasks: Record<string, TasksState>;
  /** المحادثة والموافقات والتغييرات للجلسة المختارة */
  focusView?: React.ReactNode;
  /** لوحة الكود جنب المحادثة */
  code?: CodePanelState;
}) {
  const { q } = props;
  // مشروع الرابط يحدّد الجلسة المختارة تلقائياً فقط؛ الشريط يعرض كل المشاريع
  const { all, shown } = useRows(props.sessions, props.feeds, props.lost, { ...q, project: undefined });
  const filtered = activeFilters({ ...q, project: undefined }) > 0;
  const rail = useRail();
  const groups = useMemo(() => railGroups(rail.projects, all, shown, props.projects, props.chatsKey), [rail.projects, all, shown, props.projects, props.chatsKey]);
  const narrow = useNarrow();
  const [railOpen, setRailOpen] = useState(() => lsGet("seework.pr.rail") !== "0");
  // لوحة الكود مفتوحة: الشريط ينطوي تلقائياً عشان المحادثة والكود ياخذون الصفحة كلها.
  // تفضيلك المحفوظ ما يتغيّر؛ وزر الشريط وقتها يفتحه مؤقتاً بس (railPeek)
  const [railPeek, setRailPeek] = useState(false);
  const codeOn = !!props.code?.open && shown.length > 0;
  const open = !narrow && (codeOn ? railPeek : railOpen);
  // الدردشات المنفصلة: صفوف عادية بعد المشاريع، بدون مجلد
  const chats = shown.filter((r) => isChat(r, props.chatsKey));
  // ترتيب الجلسات كما يظهر في الشريط
  const ordered = open ? [...groups.flatMap((g) => g.rows), ...chats] : shown;
  const [usageFor, setUsageFor] = useState<SessionInfo | null>(null);
  // بعد الحذف: التركيز يروح للجلسة التالية في الشريط (أو السابقة لو كانت الأخيرة)
  const afterDelete = useRef<{ id: string; next?: string } | null>(null);
  const requestDelete = (s: SessionInfo) => {
    const i = ordered.findIndex((r) => r.session.id === s.id);
    afterDelete.current = { id: s.id, next: (ordered[i + 1] ?? ordered[i - 1])?.session.id };
    props.onDelete(s);
  };
  // سجل كل جلسة ظاهرة (يحدّد حالتها: تنتظرك، اكتملت…)؛ loadHistory يتجاهل المطلوب قبل
  useEffect(() => {
    if (!props.connected) return;
    for (const r of shown) if (!props.loaded[r.session.id]) props.loadHistory(r.session.id);
  }, [props.connected, shown, props.loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const focus = (id: string) => props.onQuery({ ...q, project: undefined, s: id });
  // المختارة: من الرابط لو ظاهرة، وإلا اختيار تلقائي
  // الجلسة اللي في الرابط تبقى المختارة: لو للحين ما وصلت (بعد التحديث تجي الجلسات وحدة وحدة) ننتظر،
  // وما نختار غيرها تلقائياً ونكتبها في الرابط إلا لو القائمة وصلت كاملة وهي فعلاً مو موجودة (انحذفت)
  const inList = !!q.s && shown.some((r) => r.session.id === q.s);
  const waitForLink = !!q.s && !inList && !props.synced;
  const focusId = inList ? q.s : waitForLink ? undefined : autoSelect(q.project ? shown.filter((r) => projectKey(projectDir(r.session)) === q.project) : shown, q.project);
  useEffect(() => {
    if (focusId && focusId !== q.s) props.onQuery({ ...q, s: focusId });
  }, [focusId]); // eslint-disable-line react-hooks/exhaustive-deps
  // نتذكّر آخر جلسة مختارة لكل مشروع
  const focusRow = shown.find((r) => r.session.id === focusId);
  useEffect(() => {
    if (focusRow) lsSet(lastKey(projectKey(projectDir(focusRow.session))), focusRow.session.id);
  }, [focusRow?.session.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // مشروع الجلسة المختارة ينفتح (مرة عند اختيارها، وبعدها الطي بيد المستخدم)
  useEffect(() => {
    if (focusRow && !isChat(focusRow, props.chatsKey)) expandRailProject(projectKey(projectDir(focusRow.session)));
  }, [focusRow?.session.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // مشروع ظهر لأول مرة بجلسة جديدة ينفتح
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!all.length) return;
    const keys = all.filter((r) => !isChat(r, props.chatsKey)).map((r) => projectKey(projectDir(r.session)));
    const prev = known.current;
    known.current = new Set([...(prev ?? []), ...rail.projects, ...keys]);
    if (prev) for (const k of keys) if (!prev.has(k)) expandRailProject(k);
  }, [all, rail.projects, props.chatsKey]);
  useEffect(() => {
    const d = afterDelete.current;
    if (!d || props.sessions.some((x) => x.id === d.id)) return;
    afterDelete.current = null;
    if (!d.next) return;
    if (focusId === d.id || q.s === d.id) focus(d.next);
    const next = d.next;
    requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLElement>(`.pr-mini[data-sid="${next}"]`)?.focus()));
  }, [props.sessions]); // eslint-disable-line react-hooks/exhaustive-deps
  // [ و ] تنتقل بين الجلسات (برا حقول الكتابة والطرفية)
  useEffect(() => {
    if (!focusId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || (e.code !== "BracketLeft" && e.code !== "BracketRight")) return;
      const t = e.target as HTMLElement | null;
      if (inTerminal(t) || t?.closest?.("input, textarea, select, [contenteditable='true']")) return;
      const i = ordered.findIndex((r) => r.session.id === focusId);
      const next = ordered[(i + (e.code === "BracketRight" ? 1 : -1) + ordered.length) % ordered.length];
      if (!next || next.session.id === focusId) return;
      e.preventDefault();
      focus(next.session.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focusId, shown, groups, open]); // eslint-disable-line react-hooks/exhaustive-deps
  // Ctrl+Shift+N: دردشة جديدة
  const onNewChat = useRef(props.onNewChat);
  onNewChat.current = props.onNewChat;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey || e.code !== "KeyN") return;
      e.preventDefault();
      onNewChat.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // ── لوحة الكود ──
  const code = props.code;
  const focusSession = focusRow?.session;
  const codeOpen = !!code?.open && !!focusSession;
  const codeBody = useRef<HTMLDivElement>(null);
  const codeToggle = useRef<HTMLButtonElement>(null);
  const setCode = (v: boolean) => {
    if (!code) return;
    const panel = document.getElementById("kc-code");
    const inside = !!panel?.contains(document.activeElement);
    code.setOpen(v);
    // الفتح يودّي التركيز للمحرر، والقفل يرجّعه للزر لو كان داخل اللوحة
    if (v) setTimeout(() => panel?.querySelector<HTMLElement>(".ed-cm-wrap:not([hidden]) .cm-content")?.focus({ preventScroll: true }), 50);
    else if (inside) codeToggle.current?.focus();
  };
  useCodeKeys(!!code && !!focusSession, codeOpen, setCode);
  // لوحة الكود مفتوحة: نخفي زر الـ AI العائم عشان ما يغطي المحرر
  useEffect(() => {
    const root = document.documentElement;
    if (codeOpen) root.setAttribute("data-kc-code", "");
    else root.removeAttribute("data-kc-code");
    return () => root.removeAttribute("data-kc-code");
  }, [codeOpen]);
  // وضع التركيز: يخفي شريط التطبيق العلوي والجانبي وقت ما أنت في Kecode (Ctrl+Shift+F، وEsc يطلع منه)
  const [focusMode, setFocusMode] = useState(() => {
    try {
      return sessionStorage.getItem("seework.kc.focus") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    const root = document.documentElement;
    if (focusMode) root.setAttribute("data-kc-focus", "");
    else root.removeAttribute("data-kc-focus");
    try {
      sessionStorage.setItem("seework.kc.focus", focusMode ? "1" : "0");
    } catch {
      /* التخزين ممنوع */
    }
    return () => root.removeAttribute("data-kc-focus");
  }, [focusMode]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === "KeyF") {
        e.preventDefault();
        setFocusMode((v) => !v);
        return;
      }
      if (e.key !== "Escape" || !focusMode || codeOpen || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, [contenteditable], [role='dialog'], [role='menu'], [role='listbox']")) return;
      setFocusMode(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focusMode, codeOpen]);
  useEffect(() => setRailPeek(false), [codeOpen]);
  const toggleRail = () =>
    codeOpen
      ? setRailPeek((v) => !v)
      : setRailOpen((v) => {
      lsSet("seework.pr.rail", v ? "0" : "1");
      return !v;
    });
  // إعلان القارئ: فقط لما جلسة تبدأ تنتظرك (مو كل تغيّر حالة)
  const prevStatus = useRef<Map<string, CardStatus> | null>(null);
  const [announce, setAnnounce] = useState("");
  useEffect(() => {
    const prev = prevStatus.current;
    prevStatus.current = new Map(all.map((r) => [r.session.id, r.status]));
    if (!prev) return;
    const started = all.filter((r) => r.status === "wait" && prev.has(r.session.id) && prev.get(r.session.id) !== "wait");
    if (started.length) setAnnounce(started.map((r) => `«${props.titleOf(r.session)}» تنتظرك`).join("، "));
  }, [all]); // eslint-disable-line react-hooks/exhaustive-deps

  // الرابط يحدّد مشروعاً بدون جلسات: نعرض «جلسة جديدة» فيه
  const scopedDir = q.project ? groups.find((g) => g.key === q.project)?.dir ?? props.projects.find((p) => projectKey(p.dir) === q.project)?.dir : undefined;

  return (
    <div className="page-fill pr-room" role="tabpanel" id="ws-panel-sessions" aria-labelledby="ws-tab-sessions">
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announce}
      </div>
      <div className={`pr-focus ${open ? "" : "rail-closed"} ${codeOpen ? "code-on" : ""}`}>
        <FocusRail all={all} rows={shown} groups={groups} chats={chats} expanded={rail.expanded} filtered={filtered} send={props.send} onClearFilter={() => props.onQuery({ s: q.s })} connected={props.connected} loaded={props.loaded} onNewChat={props.onNewChat} onMoveChat={props.onMoveChat} onNewIn={(d) => (props.onNewIn ?? props.onNew)(d)} onOpenProjects={props.onOpenProjects} allProjects={props.projects} onUsage={setUsageFor} onDelete={requestDelete} activeId={focusId} open={open} titleOf={props.titleOf} onToggle={toggleRail} onPick={focus} />
        <div className="pr-focus-main">
          {!all.length ? (
            <EmptyRoom projects={props.projects} tasks={props.tasks} connected={props.connected} send={props.send} onNew={props.onNew} />
          ) : focusId ? (
            code && focusSession ? (
              <>
                <div className="kc-body" ref={codeBody}>
                  <div className="kc-chat">
                    <CodeToggleContext.Provider value={{ open: codeOpen, onToggle: () => setCode(!codeOpen), ref: codeToggle, focus: focusMode, onFocus: () => setFocusMode((v) => !v), title: props.titleOf(focusSession), branch: focusSession.workspace.branch }}>
                      <OpenFileContext.Provider value={(p) => code.openFile(focusSession, p)}>{props.focusView}</OpenFileContext.Provider>
                    </CodeToggleContext.Provider>
                  </div>
                  <CodePanel state={code} session={focusSession} sessions={props.sessions} feed={props.feeds[focusSession.id]} title={props.titleOf(focusSession)} body={codeBody} onClose={() => setCode(false)} />
                </div>
              </>
            ) : (
              props.focusView
            )
          ) : scopedDir && !filtered ? (
            <div className="pr-none">
              <div className="empty-state" role="status">
                <span className="empty-state-ico" aria-hidden="true">
                  <IconFolder size={22} />
                </span>
                <p className="empty-state-line">
                  ما فيه جلسات في <bdi>{folderName(scopedDir)}</bdi>
                </p>
                <button type="button" className="ov-btn pri" onClick={() => (props.onNewIn ?? props.onNew)(scopedDir)}>
                  <IconPlus size={14} />
                  جلسة جديدة
                </button>
              </div>
            </div>
          ) : (
            <div className="pr-none">
              <div className="empty-state" role="status">
                <span className="empty-state-ico" aria-hidden="true">
                  <IconSearch size={22} />
                </span>
                <p className="empty-state-line">ما فيه جلسات تطابق التصفية</p>
                <button type="button" className="ov-btn pri" onClick={() => props.onQuery({})}>
                  مسح التصفية
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      {usageFor && props.sessions.some((x) => x.id === usageFor.id) && (
        <SessionUsageDialog session={props.sessions.find((x) => x.id === usageFor.id) ?? usageFor} title={props.titleOf(usageFor)} feed={props.feeds[usageFor.id]} changedFiles={props.changes[usageFor.id] && !props.changes[usageFor.id].error ? props.changes[usageFor.id].files.length : undefined} onClose={() => setUsageFor(null)} />
      )}
    </div>
  );
}

/** ما فيه جلسات: شرح قصير، «جلسة جديدة»، وحتى 5 مهام «جديدة» من المهام مع «تشغيل» (نفس أمر task-run) */
function EmptyRoom(props: { projects: ProjectEntry[]; tasks: Record<string, TasksState>; connected: boolean; send: (cmd: ClientCommand) => void; onNew: () => void }) {
  const projects = props.projects.filter((p) => p.exists);
  // نجيب مهام المشاريع اللي ما وصلت مهامها بعد
  useEffect(() => {
    if (!props.connected) return;
    for (const p of projects) if (!props.tasks[projectKey(p.dir)]) props.send({ type: "tasks-get", path: p.dir });
  }, [props.connected, projects.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const fresh = projects
    .flatMap((p) => (props.tasks[projectKey(p.dir)]?.tasks ?? []).filter((t) => t.status === "new").map((t) => ({ task: t, project: p })))
    .slice(0, 5);
  return (
    <div className="pr-empty">
      <div className="empty-state">
        <span className="empty-state-ico" aria-hidden="true">
          <IconPlay size={20} />
        </span>
        <h2 className="empty-state-line">ما فيه جلسات تشتغل</h2>
        <button type="button" className="ov-btn pri" onClick={props.onNew}>
          <IconPlus size={14} />
          جلسة جديدة
        </button>
      </div>
      {fresh.length > 0 && (
        <section className="pr-empty-tasks ov-card" aria-labelledby="pr-empty-tasks-h">
          <div className="ov-head">
            <h2 id="pr-empty-tasks-h">مهام جديدة جاهزة للتشغيل</h2>
            <span className="ov-pill ov-num">{num(fresh.length)}</span>
          </div>
          <ul className="ov-rows ov-rows-tight">
            {fresh.map(({ task, project }) => (
              <li key={task.id} className="ov-row pr-task">
                <span className="pr-task-title" dir="auto" title={task.title}>
                  {task.title}
                </span>
                <span className="ov-pill">{folderName(project.dir)}</span>
                <button type="button" className="ov-btn sm" disabled={!props.connected} onClick={() => props.send({ type: "task-run", path: project.dir, taskId: task.id })}>
                  <IconPlay size={13} />
                  تشغيل
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** شريط الجلسات (من جهة البداية، ينطوي): بحث وإضافة مشروع وجلسة جديدة، ثم شجرة المشاريع وجلساتها، والملخص ثابت بالأسفل */
function FocusRail(props: {
  all: Row[];
  rows: Row[];
  groups: RailGroup[];
  expanded: string[];
  filtered: boolean;
  /** الدردشات المنفصلة (بدون مشروع) */
  chats: Row[];
  send: (c: ClientCommand) => void;
  onClearFilter: () => void;
  connected: boolean;
  loaded: Record<string, true>;
  onNewChat: () => void;
  onMoveChat: (s: SessionInfo, dir: string) => void;
  onNewIn: (dir: string) => void;
  onOpenProjects: () => void;
  allProjects: ProjectEntry[];
  onUsage: (s: SessionInfo) => void;
  onDelete: (s: SessionInfo) => void;
  activeId?: string;
  open: boolean;
  titleOf: (s: SessionInfo) => string;
  onToggle: () => void;
  onPick: (id: string) => void;
}) {
  const running = props.all.filter((r) => r.status === "run").length;
  const waiting = props.all.filter((r) => r.status === "wait").length;
  const cost = todayCost(props.all.map((r) => r.session));
  const groups = props.groups.filter((g) => !props.filtered || g.rows.length);
  const chats = props.chats;
  // كل فتح جلسة من الشريط أو البحث ينسجّل في «آخر ما تم فتحه»
  const pick = (id: string) => (pushRecent(id), props.onPick(id));
  const inRail = new Set(props.groups.map((g) => g.key));
  /** سبب تعطيل «نقل إلى مشروع» */
  const moveBlock = (r: Row) => (!props.connected ? OFFLINE_MESSAGE : isBusy(r.session.status) ? "الدردشة تعمل الحين" : !props.loaded[r.session.id] ? "سجل الدردشة ما وصل بعد" : !chatContext(r.feed) ? "الدردشة فاضية" : undefined);
  const item = (r: Row) => <RailItem key={r.session.id} row={r} active={r.session.id === props.activeId} open={props.open} title={props.titleOf(r.session)} send={props.send} onPick={pick} onUsage={() => props.onUsage(r.session)} onDelete={() => props.onDelete(r.session)} move={chats.includes(r) ? { projects: props.allProjects, blocked: moveBlock(r), onPick: (dir) => props.onMoveChat(r.session, dir) } : undefined} />;
  const newChat = (
    <button type="button" className={props.open ? "icon-btn pr-rail-btn" : "icon-btn small pr-rail-new-ico"} aria-label="دردشة جديدة" title="دردشة جديدة (Ctrl+Shift+N)" aria-keyshortcuts="Control+Shift+N" disabled={!props.connected} onClick={props.onNewChat}>
      <IconPlus size={15} />
    </button>
  );
  return (
    <nav className={`pr-rail ui-panel ${props.open ? "" : "closed"}`} aria-label="جلسات Kecode">
      <div className="pr-rail-head">
        {props.open && (
          <strong className="pr-rail-title">
            <bdi dir="ltr">Kecode</bdi>
            <span className="ui-count" title="كل الجلسات">
              {num(props.all.length)}
            </span>
          </strong>
        )}
        {props.open && (
          <>
            <SessionSearchPopover rows={props.all} titleOf={props.titleOf} onPick={pick} />
            <AddProjectPopover projects={props.allProjects.filter((p) => !inRail.has(projectKey(p.dir)))} onPick={(p) => addRailProject(projectKey(p.dir))} />
            {newChat}
          </>
        )}
        <button type="button" className="icon-btn small pr-rail-toggle" aria-expanded={props.open} aria-label={props.open ? "طي شريط الجلسات" : "فتح شريط الجلسات"} title="[ و ] للتنقّل بين الجلسات" onClick={props.onToggle}>
          {props.open ? <IconSidebarCollapse size={15} /> : <IconSidebarExpand size={15} />}
        </button>
      </div>
      {!props.open && newChat}
      {props.open && props.filtered && (
        <button type="button" className="link-btn pr-rail-clear" onClick={props.onClearFilter}>
          مسح التصفية
        </button>
      )}
      <ul className="pr-rail-list">
        {!props.open
          ? props.rows.map(item)
          : groups.map((g) => (
              <ProjectItem
                key={g.key}
                group={g}
                expanded={props.expanded.includes(g.key)}
                searching={false}
                onNew={() => props.onNewIn(g.dir)}
                onOpenProjects={props.onOpenProjects}
                onRemove={() => removeRailProject(g.key)}
              >
                {g.rows.map(item)}
              </ProjectItem>
            ))}
        {props.open &&
          chatGroups(chats).map((g) => [
            <li key={`cg-${g.id}`} className="pr-chat-group" role="presentation">
              {g.label}
            </li>,
            ...g.rows.map(item),
          ])}
        {props.open && !groups.length && !chats.length && <li className="pr-rail-empty muted">ما فيه مشاريع في القائمة.</li>}
      </ul>
      {props.open && (
        <div className="pr-chips" role="status">
          <span className="badge tone-accent">
            <span className="dot" aria-hidden="true" />
            {num(running)} تعمل
          </span>
          <span className={`badge ${waiting ? "tone-warning" : "tone-neutral"}`}>
            <span className="dot" aria-hidden="true" />
            {num(waiting)} تنتظرك
          </span>
          <span className="badge tone-neutral" title={cost.subscription ? `تكلفة Claude اليوم · Codex ${COST_SUBSCRIPTION}` : "تكلفة Claude اليوم"}>
            ${cost.usd.toFixed(2)} اليوم
          </span>
        </div>
      )}
    </nav>
  );
}

// ---------------------------------------------------------------- بحث الجلسات

const RECENT_KEY = "seework.rail.recent";
const RECENT_MAX = 6;
function readRecent(): string[] {
  try {
    const v = JSON.parse(lsGet(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function pushRecent(id: string) {
  lsSet(RECENT_KEY, JSON.stringify([id, ...readRecent().filter((x) => x !== id)].slice(0, RECENT_MAX)));
}

/** زر بحث (أيقونة) يفتح نافذة: حقل «ابحث»، ثم «آخر ما تم فتحه»، ثم «الجلسات». مع الكتابة تصير قائمة نتائج وحدة */
function SessionSearchPopover(props: { rows: Row[]; titleOf: (s: SessionInfo) => string; onPick: (id: string) => void }) {
  const [show, setShow] = useState(false);
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId().replace(/:/g, "");
  const n = norm(q);
  const sections = useMemo(() => {
    if (!show) return [];
    const byId = new Map(props.rows.map((r) => [r.session.id, r]));
    const match = (r: Row) => !n || norm(props.titleOf(r.session)).includes(n) || norm(folderName(projectDir(r.session))).includes(n) || norm(r.session.workspace?.branch ?? "").includes(n);
    if (n) return [{ id: "results", label: "النتائج", rows: props.rows.filter(match) }];
    const recent = readRecent().flatMap((id) => byId.get(id) ?? []);
    const seen = new Set(recent.map((r) => r.session.id));
    return [
      { id: "recent", label: "آخر ما تم فتحه", rows: recent },
      { id: "all", label: "الجلسات", rows: props.rows.filter((r) => !seen.has(r.session.id)) },
    ].filter((g) => g.rows.length);
  }, [show, n, props.rows, props.titleOf]);
  const flat = sections.flatMap((g) => g.rows);
  const active = Math.min(index, Math.max(0, flat.length - 1));
  const close = (back = false) => {
    setShow(false);
    setQ("");
    setIndex(0);
    if (back) (root.current?.querySelector(".pr-search-btn") as HTMLElement | null)?.focus();
  };
  useEffect(() => {
    if (!show) return;
    requestAnimationFrame(() => input.current?.focus());
    const onDown = (e: MouseEvent) => !root.current?.contains(e.target as Node) && close();
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [show]);
  useEffect(() => {
    root.current?.querySelector(`#${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, listId]);
  const pick = (r: Row) => {
    close();
    props.onPick(r.session.id);
  };
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") (e.preventDefault(), close(true));
    else if (e.key === "ArrowDown") (e.preventDefault(), setIndex((active + 1) % Math.max(1, flat.length)));
    else if (e.key === "ArrowUp") (e.preventDefault(), setIndex((active - 1 + flat.length) % Math.max(1, flat.length)));
    else if (e.key === "Enter" && flat[active] && !e.nativeEvent.isComposing) (e.preventDefault(), pick(flat[active]));
  };
  let i = -1;
  return (
    <div className="pr-newwrap" ref={root}>
      <button type="button" className="icon-btn pr-rail-btn pr-search-btn" aria-label="بحث في الجلسات" title="بحث في الجلسات" aria-haspopup="dialog" aria-expanded={show} onClick={() => (show ? close() : setShow(true))}>
        <IconSearch size={15} />
      </button>
      {show && (
        <div className="pr-newpop pr-searchpop notif-pop" role="dialog" aria-label="بحث في الجلسات">
          <label className="pr-newpop-search">
            <IconSearch size={14} />
            <input
              ref={input}
              type="search"
              dir={q ? "auto" : undefined}
              placeholder="ابحث…"
              aria-label="ابحث في الجلسات"
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={flat[active] ? `${listId}-${active}` : undefined}
              value={q}
              onChange={(e) => (setQ(e.target.value), setIndex(0))}
              onKeyDown={key}
            />
          </label>
          <div className="pr-searchpop-body" id={listId} role="listbox" aria-label="الجلسات">
            {!flat.length && <p className="pr-newpop-empty muted">{n ? "ما فيه جلسة تطابق البحث." : "ما فيه جلسات بعد."}</p>}
            {sections.map((g) => (
              <div key={g.id} role="group" aria-label={g.label}>
                <div className="pr-searchpop-group" aria-hidden="true">
                  {g.label}
                </div>
                {g.rows.map((r) => {
                  const k = ++i;
                  const title = props.titleOf(r.session);
                  return (
                    <button
                      key={r.session.id}
                      type="button"
                      id={`${listId}-${k}`}
                      role="option"
                      aria-selected={k === active}
                      tabIndex={-1}
                      className={`pr-newpop-item${k === active ? " is-active" : ""}`}
                      onMouseMove={() => setIndex(k)}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pick(r)}
                    >
                      <EngineMark engine={r.session.engine} status={r.status} />
                      <span className="pr-newpop-name" dir="auto" title={title}>
                        {title}
                      </span>
                      <span className="pr-searchpop-proj" dir="auto">
                        {folderName(projectDir(r.session))}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** الدردشات المنفصلة حسب آخر نشاط: اليوم، ثم آخر 7 أيام، ثم آخر 30 يوم، ثم الأقدم (الأحدث أول في كل قسم) */
function chatGroups(rows: Row[], now = Date.now()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const today = start.getTime();
  const DAY = 86_400_000;
  const defs = [
    { id: "today", label: "محادثات اليوم", from: today },
    { id: "week", label: "محادثات الأسبوع", from: today - 6 * DAY },
    { id: "month", label: "محادثات الشهر", from: today - 29 * DAY },
    { id: "older", label: "أقدم", from: -Infinity },
  ];
  const at = (r: Row) => r.session.lastActivity ?? r.session.createdAt ?? 0;
  const sorted = [...rows].sort((a, b) => at(b) - at(a));
  return defs.map((d) => ({ ...d, rows: [] as Row[] })).map((g, i, all) => {
    g.rows = sorted.filter((r) => at(r) >= g.from && (i === 0 || at(r) < all[i - 1].from));
    return g;
  }).filter((g) => g.rows.length);
}

/** شعار المحرّك اللي اشتغل في الجلسة، وعليه نقطة الحالة بس لما تهم (تعمل، تنتظرك، فشلت) */
function EngineMark(props: { engine: SessionInfo["engine"]; status: CardStatus }) {
  const label = `${ENGINES.find((e) => e.id === props.engine)?.label ?? props.engine} · ${CARD_STATUS_LABEL[props.status]}`;
  const show = props.status === "run" || props.status === "wait" || props.status === "failed";
  return (
    <span className="pr-mini-eng" role="img" aria-label={label} title={label}>
      <EngineLogo engine={props.engine} size={16} />
      {show && <span className={`pr-mini-dot tone-${CARD_STATUS_TONE[props.status]} st-${props.status}`} aria-hidden="true" />}
    </span>
  );
}

/** صف مشروع: الاسم يفتح ويطوي جلساته، و«+» جلسة جديدة فيه، وقائمة ⋮ */
function ProjectItem(props: { group: RailGroup; expanded: boolean; searching: boolean; onNew: () => void; onOpenProjects: () => void; onRemove: () => void; children: React.ReactNode[] }) {
  const g = props.group;
  const menu = useItemMenu();
  const treeId = useId();
  const gone = g.entry?.exists === false ? "المجلد غير موجود على القرص" : undefined;
  return (
    <li className="pr-proj">
      <div className="pr-proj-row" onContextMenu={menu.handlers.onContextMenu} onKeyDown={(e) => void menu.handlers.onKeyDown(e)}>
        <button type="button" className="pr-proj-name" title={g.dir} aria-expanded={props.expanded} aria-controls={props.expanded ? treeId : undefined} aria-disabled={props.searching || undefined} onClick={() => !props.searching && toggleRailProject(g.key)}>
          <bdi>{g.name}</bdi>
        </button>
        <button type="button" className="sm-kebab" aria-label={`جلسة جديدة في ${g.name}`} title={gone ?? "جلسة جديدة"} disabled={!!gone} onClick={props.onNew}>
          <IconPlus size={14} />
        </button>
        <KebabButton menu={menu} label={`خيارات ${g.name}`} />
        <ItemMenu
          menu={menu}
          label="خيارات المشروع"
          actions={[
            { id: "new", label: "جلسة جديدة", icon: <IconPlus size={15} />, disabled: gone, onSelect: props.onNew },
            { id: "projects", label: "فتح في المشاريع", icon: <IconFolder size={15} />, onSelect: props.onOpenProjects },
            { id: "remove", label: "إزالة من القائمة", icon: <IconClose size={15} />, divider: true, disabled: g.total ? "فيه جلسات" : undefined, onSelect: props.onRemove },
          ]}
        />
      </div>
      {props.expanded && (
        <ul className="pr-tree" id={treeId} aria-label={`جلسات ${g.name}`}>
          {props.children.length ? props.children : <li className="pr-mini-row pr-rail-empty muted">ما فيه جلسات بعد.</li>}
        </ul>
      )}
    </li>
  );
}

function RailItem(props: { row: Row; active: boolean; open: boolean; title: string; send: (c: ClientCommand) => void; onPick: (id: string) => void; onUsage: () => void; onDelete: () => void; /** دردشة منفصلة: «نقل إلى مشروع» */ move?: { projects: ProjectEntry[]; blocked?: string; onPick: (dir: string) => void } }) {
  const r = props.row;
  const n = pendingItems(r.feed).length;
  const title = props.title;
  const menu = useItemMenu();
  const [renaming, setRenaming] = useState(false);
  const row = useRef<HTMLLIElement>(null);
  const [moving, setMoving] = useState(false);
  const move = props.move;
  return (
    <li ref={row} className={`pr-mini-row ${props.open ? "has-kebab" : ""}`} onContextMenu={menu.handlers.onContextMenu} onKeyDown={(e) => void menu.handlers.onKeyDown(e)}>
      {renaming ? (
        <InlineRename
          value={title}
          onSave={(t) => {
            setRenaming(false);
            props.send({ type: "rename-session", sessionId: r.session.id, title: t, from: title });
          }}
          onCancel={() => setRenaming(false)}
        />
      ) : (
        <button type="button" className="pr-mini" data-sid={r.session.id} aria-current={props.active ? "true" : undefined} title={`${title} · ${CARD_STATUS_LABEL[r.status]}`} onClick={() => props.onPick(r.session.id)}>
          <EngineMark engine={r.session.engine} status={r.status} />
          {props.open ? <span className="pr-mini-title">{title}</span> : <span className="sr-only">{title}</span>}
          {n > 0 && <span className="badge tone-warning pr-mini-wait">{props.open ? `تنتظرك ${num(n)}` : num(n)}</span>}
        </button>
      )}
      {props.open && !renaming && <KebabButton menu={menu} />}
      <ItemMenu
        menu={menu}
        actions={[
          { id: "rename", label: "إعادة تسمية", icon: <IconPencil size={15} />, onSelect: () => setRenaming(true) },
          { id: "usage", label: "الاستهلاك", icon: <IconUsage size={15} />, onSelect: props.onUsage },
          ...(move ? [{ id: "move", label: "نقل إلى مشروع", icon: <IconFolder size={15} />, disabled: move.blocked, onSelect: () => setMoving(true) }] : []),
          { id: "delete", label: "حذف", icon: <IconTrash size={15} />, danger: true, divider: true, onSelect: props.onDelete },
        ]}
      />
      {move && moving && row.current && (
        <MoveToProjectPopover
          projects={move.projects}
          anchor={row.current}
          onPick={(p) => {
            setMoving(false);
            move.onPick(p.dir);
          }}
          onClose={(byEscape) => {
            setMoving(false);
            if (byEscape) row.current?.querySelector<HTMLElement>(".pr-mini")?.focus();
          }}
        />
      )}
    </li>
  );
}
