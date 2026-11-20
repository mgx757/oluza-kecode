import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ClientCommand, Engine, SessionInfo } from "@kecode/shared";
import { CARD_STATUS_LABEL, CARD_STATUS_TONE, cardStatus, pendingItems, type CardStatus } from "./parallelModel";
import { DATE_GROUP_LABEL, LIST_DEFAULT, clampListWidth, groupByDate, matches } from "./chatsModel";
import { EngineLogo } from "./engineLogos";
import { IconChatPlus, IconChevron, IconChevronStart, IconFolder, IconPencil, IconSearch, IconSidebarCollapse, IconSidebarExpand, IconTrash, IconUsage } from "./icons";
import { InlineRename, ItemMenu, KebabButton, SessionUsageDialog, useItemMenu } from "./SessionMenu";
import { engineName, lsGet, lsSet, num } from "./sessionUi";
import { folderName, projectDir, projectKey } from "./sidebarModel";
import type { ChangesInfo, FeedItem } from "./useServer";
import "./chats.css";

const OPEN_KEY = "kecode.chats.list";
const WIDTH_KEY = "kecode.chats.listW";

interface Row {
  session: SessionInfo;
  status: CardStatus;
  waiting: number;
  title: string;
  project?: string;
}

/** «المحادثات»: قائمة المحادثات من جهة البداية (تنطوي لشريط، وعرضها محفوظ) ومنطقة المحادثة، شفافة فوق خلفية التطبيق */
export function ChatsPage(props: {
  sessions: SessionInfo[];
  feeds: Record<string, FeedItem[]>;
  lost: Record<string, true>;
  changes: Record<string, ChangesInfo>;
  titleOf: (s: SessionInfo) => string;
  /** مفتاح مجلد الدردشات المنفصلة (محادثاته بدون شريحة مشروع) */
  chatsKey: string | null;
  activeId?: string;
  onPick: (id: string) => void;
  onNew: () => void;
  onDelete: (s: SessionInfo) => void;
  send: (cmd: ClientCommand) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => lsGet(OPEN_KEY) !== "0");
  const [width, setWidth] = useState(() => clampListWidth(Number(lsGet(WIDTH_KEY)) || LIST_DEFAULT));
  const [q, setQ] = useState("");
  const [projOpen, setProjOpen] = useState(false);
  /** مشروع مختار: تُعرض محادثاته فقط */
  const [projSel, setProjSel] = useState<string | null>(null);
  const [usageFor, setUsageFor] = useState<SessionInfo | null>(null);
  const listRef = useRef<HTMLElement>(null);

  const toggle = () =>
    setOpen((v) => {
      lsSet(OPEN_KEY, v ? "0" : "1");
      return !v;
    });

  // Ctrl+Shift+N: محادثة جديدة
  const onNewRef = useRef(props.onNew);
  onNewRef.current = props.onNew;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey || e.code !== "KeyN") return;
      e.preventDefault();
      onNewRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const rows: Row[] = useMemo(
    () =>
      props.sessions.map((s) => {
        const feed = props.feeds[s.id];
        const dir = projectDir(s);
        return {
          session: s,
          status: cardStatus(s, feed, !!props.lost[s.id]),
          waiting: pendingItems(feed).length || (s.status === "awaiting-approval" || s.status === "awaiting-answer" ? 1 : 0),
          title: props.titleOf(s),
          project: props.chatsKey && projectKey(dir) === props.chatsKey ? undefined : folderName(dir),
        };
      }),
    [props.sessions, props.feeds, props.lost, props.titleOf, props.chatsKey],
  );
  const projectList = useMemo(() => {
    const m = new Map<string, { key: string; name: string; n: number }>();
    for (const r of rows) {
      if (!r.project) continue;
      const key = projectKey(projectDir(r.session));
      const e = m.get(key) ?? { key, name: r.project, n: 0 };
      e.n++;
      m.set(key, e);
    }
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [rows]);
  // المشروع المختار انحذفت محادثاته كلها: نرجع لكل المحادثات
  useEffect(() => {
    if (projSel && !projectList.some((p) => p.key === projSel)) setProjSel(null);
  }, [projSel, projectList]);
  const shown = rows.filter((r) => (!projSel || projectKey(projectDir(r.session)) === projSel) && matches(q, r.title, r.project, engineName(r.session.engine)));
  const groups = groupByDate(shown, (r) => r.session.lastActivity);

  /** سحب الحافة: العرض من بداية القائمة لمكان المؤشر (يمين في RTL) */
  const startResize = (e: React.PointerEvent) => {
    const el = listRef.current;
    if (!el) return;
    e.preventDefault();
    const rect = el.getBoundingClientRect();
    const rtl = getComputedStyle(el).direction === "rtl";
    let last = width;
    const move = (ev: PointerEvent) => {
      last = clampListWidth(rtl ? rect.right - ev.clientX : ev.clientX - rect.left);
      setWidth(last);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("ch-resizing");
      lsSet(WIDTH_KEY, String(last));
    };
    document.body.classList.add("ch-resizing");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const resizeByKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const rtl = listRef.current ? getComputedStyle(listRef.current).direction === "rtl" : true;
    const grow = (e.key === "ArrowLeft") === rtl;
    const w = clampListWidth(width + (grow ? 16 : -16));
    setWidth(w);
    lsSet(WIDTH_KEY, String(w));
  };

  const usageSession = usageFor && props.sessions.find((x) => x.id === usageFor.id);

  return (
    <div className={`ch-page ${open ? "" : "list-closed"}`} style={{ "--ch-list-w": `${width}px` } as React.CSSProperties}>
      <nav ref={listRef} className={`ch-list ${open ? "" : "closed"}`} aria-label="المحادثات">
        <div className="ch-list-head">
          {open ? (
            <label className="ch-search">
              <IconSearch size={14} />
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="ابحث في المحادثات…" aria-label="ابحث في المحادثات" dir="auto" onKeyDown={(e) => e.key === "Escape" && setQ("")} />
            </label>
          ) : (
            <button type="button" className="icon-btn small" onClick={props.onNew} aria-label="محادثة جديدة" title="محادثة جديدة (Ctrl+Shift+N)">
              <IconChatPlus size={16} />
            </button>
          )}
          <button type="button" className="icon-btn small ch-toggle" aria-expanded={open} aria-label={open ? "طي قائمة المحادثات" : "فتح قائمة المحادثات"} title={open ? "طي القائمة" : "فتح القائمة"} onClick={toggle}>
            {open ? <IconSidebarCollapse size={15} /> : <IconSidebarExpand size={15} />}
          </button>
        </div>
        {open && (
          <button type="button" className="ch-new" onClick={props.onNew} title="محادثة جديدة (Ctrl+Shift+N)" aria-keyshortcuts="Control+Shift+N">
            <IconChatPlus size={16} />
            <span>محادثة جديدة</span>
            <kbd className="ch-kbd" dir="ltr">
              Ctrl+Shift+N
            </kbd>
          </button>
        )}
        <div className="ch-groups">
          {open && projectList.length > 0 && (
            <div className="ch-projects">
              {projSel ? (
                <button type="button" className="ch-back" onClick={() => setProjSel(null)}>
                  <IconChevronStart size={13} />
                  كل المحادثات
                </button>
              ) : null}
              <button type="button" className="ch-projects-head" aria-expanded={projOpen} aria-controls="ch-projects-list" onClick={() => setProjOpen((v) => !v)}>
                <IconFolder size={15} />
                <span className="ch-title">{projSel ? (projectList.find((p) => p.key === projSel)?.name ?? "المشاريع") : "المشاريع"}</span>
                <span className="ch-projects-chev" aria-hidden="true"><IconChevron size={13} /></span>
              </button>
              {projOpen && (
                <ul id="ch-projects-list" className="ch-projects-list">
                  {projectList.map((p) => (
                    <li key={p.key}>
                      <button type="button" className="ch-proj" aria-current={p.key === projSel ? "true" : undefined} onClick={() => setProjSel(p.key === projSel ? null : p.key)}>
                        <bdi dir="ltr" className="mono">
                          {p.name}
                        </bdi>
                        <span className="ch-proj-n">{num(p.n)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {groups.map((g) => (
            <section key={g.group} className="ch-group" aria-label={DATE_GROUP_LABEL[g.group]}>
              {open && <h3 className="ch-group-title">{DATE_GROUP_LABEL[g.group]}</h3>}
              <ul className="ch-items">
                {g.items.map((r) => (
                  <ChatItem key={r.session.id} row={r} open={open} active={r.session.id === props.activeId} send={props.send} onPick={props.onPick} onUsage={() => setUsageFor(r.session)} onDelete={() => props.onDelete(r.session)} />
                ))}
              </ul>
            </section>
          ))}
          {open && !shown.length && <p className="ch-none muted">{rows.length ? "ما فيه محادثة تطابق البحث." : "ما فيه محادثات بعد."}</p>}
        </div>
        {open && <div className="ch-resize" role="separator" aria-orientation="vertical" aria-label="عرض قائمة المحادثات" aria-valuenow={width} tabIndex={0} onPointerDown={startResize} onKeyDown={resizeByKey} onDoubleClick={() => (setWidth(LIST_DEFAULT), lsSet(WIDTH_KEY, String(LIST_DEFAULT)))} title="اسحب لتغيير العرض · نقرتان للإعادة" />}
      </nav>
      <div className="ch-main">{props.children}</div>
      {usageSession && <SessionUsageDialog session={usageSession} title={props.titleOf(usageSession)} feed={props.feeds[usageSession.id]} changedFiles={props.changes[usageSession.id] && !props.changes[usageSession.id].error ? props.changes[usageSession.id].files.length : undefined} onClose={() => setUsageFor(null)} />}
    </div>
  );
}

/** عنصر محادثة: نقطة الحالة (تنبض أثناء العمل)، أيقونة المحرّك، العنوان بسطر، شريحة المشروع، وعدد ما ينتظرك، وقائمة ⋮ (أو الزر الأيمن) */
function ChatItem(props: { row: Row; open: boolean; active: boolean; send: (c: ClientCommand) => void; onPick: (id: string) => void; onUsage: () => void; onDelete: () => void }) {
  const r = props.row;
  const menu = useItemMenu();
  const [renaming, setRenaming] = useState(false);
  return (
    <li className={`ch-row ${props.open ? "has-kebab" : ""}`} onContextMenu={menu.handlers.onContextMenu} onKeyDown={(e) => void menu.handlers.onKeyDown(e)}>
      {renaming ? (
        <InlineRename
          value={r.title}
          onSave={(t) => {
            setRenaming(false);
            props.send({ type: "rename-session", sessionId: r.session.id, title: t, from: r.title });
          }}
          onCancel={() => setRenaming(false)}
        />
      ) : (
        <button type="button" className="ch-item" data-sid={r.session.id} aria-current={props.active ? "true" : undefined} title={`${r.title} · ${CARD_STATUS_LABEL[r.status]}`} onClick={() => props.onPick(r.session.id)}>
          <span className={`pr-mini-dot tone-${CARD_STATUS_TONE[r.status]} st-${r.status}`} role="img" aria-label={CARD_STATUS_LABEL[r.status]} />
          {props.open ? (
            <>
              <span className="ch-engine" title={engineName(r.session.engine)}>
                <EngineLogo engine={r.session.engine} size={13} />
              </span>
              <span className="ch-title" dir="auto">
                {r.title}
              </span>
              {r.project && (
                <bdi dir="ltr" className="ch-chip mono">
                  {r.project}
                </bdi>
              )}
            </>
          ) : (
            <span className="sr-only">{r.title}</span>
          )}
          {r.waiting > 0 && <span className="badge tone-warning ch-wait">{props.open ? `تنتظرك ${num(r.waiting)}` : num(r.waiting)}</span>}
        </button>
      )}
      {props.open && !renaming && <KebabButton menu={menu} />}
      <ItemMenu
        menu={menu}
        actions={[
          { id: "rename", label: "إعادة تسمية", icon: <IconPencil size={15} />, onSelect: () => setRenaming(true) },
          { id: "usage", label: "الاستهلاك", icon: <IconUsage size={15} />, onSelect: props.onUsage },
          { id: "delete", label: "حذف", icon: <IconTrash size={15} />, danger: true, divider: true, onSelect: props.onDelete },
        ]}
      />
    </li>
  );
}

/** اقتراحات البداية: عنوان قصير، وصف، والنص اللي يُرسل */
export const PROJECT_SUGGESTIONS = [
  { title: "اشرح المشروع", hint: "بنية الملفات والأجزاء الرئيسية", prompt: "اشرح لي بنية هذا المشروع وأهم أجزائه باختصار." },
  { title: "ابحث عن أخطاء", hint: "مشاكل محتملة في الكود", prompt: "راجع الكود وابحث عن أخطاء أو مشاكل محتملة، ورتّبها حسب الأهمية." },
  { title: "اكتب اختبارات", hint: "للأجزاء الأهم", prompt: "اقترح اختبارات للأجزاء الأهم في المشروع واكتبها." },
  { title: "حسّن الأداء", hint: "نقاط البطء الواضحة", prompt: "حلّل المشروع واقترح تحسينات أداء مع شرح كل واحد." },
];
export const CHAT_SUGGESTIONS = [
  { title: "خطّط لمشروع", hint: "من الفكرة للخطوات", prompt: "ساعدني أخطّط لمشروع جديد: اسألني عن الفكرة ثم اقترح الخطوات." },
  { title: "اشرح لي مفهوماً", hint: "بأمثلة بسيطة", prompt: "اشرح لي مفهوماً برمجياً أختاره بعد قليل، بأمثلة بسيطة." },
  { title: "اكتب سكربت", hint: "لمهمة صغيرة", prompt: "ساعدني أكتب سكربت صغير: اسألني أولاً عن المطلوب." },
  { title: "راجع فكرتي", hint: "نقاط القوة والضعف", prompt: "أريد أن تراجع فكرة عندي وتقول لي نقاط القوة والضعف." },
];

/** تحية حسب الوقت */
function greeting(name?: string): string {
  const h = new Date().getHours();
  const base = h >= 4 && h < 12 ? "صباح الخير" : "مساء الخير";
  return name?.trim() ? `${base}، ${name.trim()}` : base;
}

/**
 * محادثة جديدة: تحية باسم المستخدم، 4 اقتراحات، واختيار المشروع (بدون مشروع = دردشة منفصلة).
 * الاقتراح يُرسل (أو يُدرج) عبر onSuggest، وتغيير المشروع عبر onDir.
 */
export function ChatEmpty(props: {
  name?: string;
  engine?: Engine;
  /** المجلد المختار الآن */
  dir: string | null;
  /** مجلد الدردشات المنفصلة (خيار «بدون مشروع») */
  chatsDir: string | null;
  projects: { dir: string; label: string }[];
  onDir: (dir: string) => void;
  onSuggest: (prompt: string) => void;
  /** سبب تعطيل الاقتراحات (منقطع، بلا اتصال…) */
  disabled?: string | null;
  children?: ReactNode;
}) {
  const isChat = !props.dir || (!!props.chatsDir && projectKey(props.dir) === projectKey(props.chatsDir));
  const known = props.dir && !isChat && !props.projects.some((p) => projectKey(p.dir) === projectKey(props.dir!));
  const options = [...(props.chatsDir ? [{ dir: props.chatsDir, label: "بدون مشروع (دردشة)" }] : []), ...(known ? [{ dir: props.dir!, label: folderName(props.dir!) }] : []), ...props.projects];
  const value = props.dir ?? props.chatsDir ?? "";
  return (
    <div className="ch-empty">
      <span className="ch-empty-logo" aria-hidden="true">
        <EngineLogo engine={props.engine ?? "claude-code"} size={28} />
      </span>
      <h2 className="ch-empty-hi" dir="auto">
        {greeting(props.name)}
      </h2>
      <p className="muted">{isChat ? "اسألني أي شي، أو ابدأ بفكرة." : "جاهز للعمل على مشروعك. اكتب طلبك أو جرّب أحد الاقتراحات."}</p>
      {options.length > 0 && (
        <label className="ch-empty-project">
          <IconFolder size={14} />
          <span className="sr-only">المشروع</span>
          <select value={value} onChange={(e) => props.onDir(e.target.value)} aria-label="المشروع">
            {options.map((o) => (
              <option key={o.dir} value={o.dir}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="suggest ch-suggest" role="group" aria-label="اقتراحات للبدء">
        {(isChat ? CHAT_SUGGESTIONS : PROJECT_SUGGESTIONS).map((s) => (
          <button key={s.title} type="button" className="suggest-chip" disabled={!!props.disabled} title={props.disabled ?? undefined} onClick={() => props.onSuggest(s.prompt)}>
            <strong>{s.title}</strong>
            <span>{s.hint}</span>
          </button>
        ))}
      </div>
      {props.children}
    </div>
  );
}
