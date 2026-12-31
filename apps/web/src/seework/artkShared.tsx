/** أجزاء مشتركة بين هياكل ARTK1 وARTK2 وARTK3: السلوك هنا، والشكل من كلاسات كل تصميم */
import { useEffect, useLayoutEffect, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { SessionInfo } from "@seework/shared";
import { activeLang, selectLang } from "../locale";
import { groupProjects, projectKey } from "../sidebarModel";
import { Ms } from "./Ms";
import type { MsName } from "./icons.gen";
import { shareChat } from "../shareChat";
import { L } from "./strings";
import { ariaShortcut, isSearchKey, shortcutLabel } from "../shortcuts";
import { DEFAULT_DESIGN } from "./design";
import { DesignRow } from "./DesignRow";
import { HOVER, INK, LINE, MUTED } from "./artkClasses";
import { HIDDEN_PAGES, MENU_ROW, Notifications, openNotice, useRowMenu, type ShellProps, type SwPage } from "./Shell";

export { HOVER, INK, LINE, MUTED };

export interface NavItem { page: SwPage; icon: MsName; label: string }
export const ARTK_NAV: NavItem[] = [
  { page: "chats", icon: "forum", get label() { return L.chats; } },
  { page: "projects", icon: "folder_open", get label() { return L.projects; } },
  { page: "tasks", icon: "checklist", get label() { return L.tasks; } },
  { page: "toolkit", icon: "tune", get label() { return L.toolkit; } },
  { page: "usage", icon: "data_usage", get label() { return L.envUsage; } },
  { page: "settings", icon: "settings", get label() { return L.settings; } },
];

/**
 * أقسام مخفية مؤقتاً من ARTK1 (المحادثات، ومساحة العمل، والمراجعة وGit): الصفحات نفسها باقية،
 * تشيلها من هنا وترجع للقائمة والبحث. المحادثة نفسها تنفتح من المثبّتة والمحادثات والبحث.
 */
export const ARTK_HIDDEN_PAGES: readonly SwPage[] = ["chat", "workspace", "git"];
/** ظاهرة في ARTK1: مو مخفية هنا ولا مخفية مؤقتاً في كل الواجهات (HIDDEN_PAGES). دالة مو ثابت: Shell وهياكل ARTK يستوردون بعض */
export const artkShown = (page: SwPage) => !ARTK_HIDDEN_PAGES.includes(page) && !HIDDEN_PAGES.includes(page);

export const fmtTokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));

/** Ctrl+K يفتح البحث السريع */
export function useSearchKey(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isSearchKey(e)) {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return [open, setOpen];
}

/** زر التنبيهات وقائمته (الثلاثة تصاميم). iconClass مقاس الأيقونة، وبدونه text-icon-lg */
export function NoticeBell(props: ShellProps & { className: string; iconClass?: string }) {
  const [open, setOpen] = useState(false);
  const [readIds, setReadIds] = useState<string[]>([]);
  const unread = props.notices.some((n) => !readIds.includes(n.id));
  return (
    <div className="relative">
      <button type="button" title={L.notifications} aria-label={L.notifications} aria-expanded={open} className={props.className} onClick={() => setOpen((v) => !v)}>
        <span className="relative inline-flex">
          <Ms n="notifications" className={props.iconClass ?? "text-icon-lg"} />
          {/* برا رسمة الجرس في زاويتها الفاضية، عشان ما تغطيها */}
          {unread && <span data-unread="" className="absolute -top-1 -end-1 size-2 rounded-full bg-warning" aria-hidden="true" />}
        </span>
      </button>
      {open && (
        <Notifications
          notices={props.notices}
          readIds={readIds}
          onReadAll={() => setReadIds(props.notices.map((n) => n.id))}
          onOpen={(n) => {
            setOpen(false);
            setReadIds((ids) => [...ids, n.id]);
            openNotice(props, n);
            props.onPage("chat");
          }}
          onActivity={() => {
            setOpen(false);
            props.onPage("activity");
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

const MENU_BOX = `absolute z-modal w-56 rounded-md border ${LINE} bg-light-surface-container-lowest dark:bg-dark-surface-container-low shadow-lg p-gutter-xs`;
const MENU_ICON = `text-icon-md ${MUTED}`;

/** إصدار جديد: يطلع فوق «المزيد»، وبعد التحديث يرجع سطر داخله */
export function UpdateButton(props: Pick<ShellProps, "update"> & { className: string; wide?: boolean }) {
  const u = props.update;
  if (!u) return null;
  const label = L.updateButton(u.version, u.percent);
  return (
    <button type="button" title={label} aria-label={label} className={`sw-update ${props.className}`} onClick={u.run}>
      <Ms n="download" className={`text-icon-lg${u.percent === null ? "" : " motion-safe:animate-pulse"}`} />
      {props.wide && <span className="font-label text-label-lg">{label}</span>}
    </button>
  );
}

/** «المزيد»: حول، وسجل النشاط، والتصميم، واللغة. beside = تنفتح جنب الزر لفوق (الشريط الجانبي في ARTK2) */
export function MoreMenu(props: ShellProps & { className: string; beside?: boolean; children: ReactNode }) {
  const { menu, setMenu, wrap, trigger, choose } = useRowMenu();
  const side = (text: string) => <span className={`ms-auto font-label text-label-sm ${MUTED}`}>{text}</span>;
  return (
    <div ref={wrap} className="relative">
      <button ref={trigger} type="button" title={L.more} aria-label={L.more} aria-haspopup="menu" aria-expanded={menu} className={props.className} onClick={() => setMenu((v) => !v)}>
        {props.children}
      </button>
      {menu && (
        <div role="menu" aria-label={L.more} className={`${MENU_BOX} ${props.beside ? "start-full bottom-0 ms-gutter-md" : "end-0 top-full mt-gutter-xs"}`}>
          {!props.update && (
            <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(() => props.onPage("about"))}>
              <Ms n="download" className={MENU_ICON} /> {L.updatesRow}
            </button>
          )}
          <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(() => props.onPage("about"))}>
            <Ms n="info" className={MENU_ICON} /> {L.about}
          </button>
          <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(() => props.onPage("activity"))}>
            <Ms n="history" className={MENU_ICON} /> {L.activityLog}
          </button>
          {props.onDesign && <DesignRow design={props.design ?? DEFAULT_DESIGN} onDesign={(d) => choose(() => props.onDesign!(d))} />}
          <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(() => selectLang(activeLang() === "ar" ? "en" : "ar"))}>
            <Ms n="forum" className={MENU_ICON} /> {L.interfaceLanguage} {side(L.langName)}
          </button>
        </div>
      )}
    </div>
  );
}

interface MenuPoint { session: SessionInfo; x: number; y: number; from: HTMLElement | null }

/** قائمة المحادثة بالزر الأيمن على تبويبها (ومن الكيبورد Shift+F10): on = للتبويب، وmenu = ترسم المفتوحة */
export function useChatMenu(props: ShellProps, onRename: (id: string) => void) {
  const [point, setPoint] = useState<MenuPoint | null>(null);
  const on = (session: SessionInfo) => (e: ReactMouseEvent<HTMLElement>) => {
    // حقل إعادة التسمية له قائمة النسخ واللصق العادية
    if ((e.target as HTMLElement).closest("input")) return;
    e.preventDefault();
    setPoint({ session, x: e.clientX, y: e.clientY, from: e.currentTarget.querySelector<HTMLElement>("[data-session]") });
  };
  const live = point && props.sessions.find((s) => s.id === point.session.id);
  const menu = point && live && <ChatMenu key={`${live.id}:${point.x}:${point.y}`} {...props} session={live} className="" onRename={() => onRename(live.id)} point={point} onClose={() => setPoint(null)} />;
  return { on, menu };
}

/**
 * ⋯ خيارات محادثة: تثبيت، وإعادة تسمية، ونقل لمشروع ثاني، وحذف (الحذف يمر بنافذة التأكيد المعتادة).
 * layer = ارسم القائمة فوق هذا العنصر: داخل قائمة تتمرر تنقص حوافها.
 * point = مفتوحة بدون زر عند مكان الماوس (useChatMenu)، وonClose لما تنقفل.
 */
export function ChatMenu(props: ShellProps & { session: SessionInfo; className: string; onRename: () => void; onMove?: (dir: string, name: string) => void; layer?: RefObject<HTMLElement | null>; point?: MenuPoint; onClose?: () => void }) {
  const { point, onClose } = props;
  const { menu, setMenu, wrap, trigger, box, choose } = useRowMenu(!!point);
  const [moving, setMoving] = useState(false);
  const [at, setAt] = useState<CSSProperties>();
  const s = props.session;
  const title = props.titleOf(s);
  const pinned = !!props.sessionPreferences[s.id]?.pinned;
  // ما تنحذف ولا تنتقل وهي تبدّل محرّكها أو فيه عملية على نسختها
  const locked = !!s.workspaceOp || !!s.switchingEngine;
  const layer = props.layer;
  useEffect(() => {
    if (!menu) setMoving(false);
  }, [menu]);
  useEffect(() => {
    if (point && !menu) onClose?.();
  }, [menu]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = box.current;
    if (!point || !menu || !el) return;
    // Esc يرجّع التركيز للتبويب
    (trigger as { current: HTMLElement | null }).current = point.from;
    const x = getComputedStyle(el).direction === "rtl" ? point.x - el.offsetWidth : point.x;
    const fit = (v: number, size: number, space: number) => Math.max(8, Math.min(v, space - size - 8));
    setAt({ position: "fixed", left: fit(x, el.offsetWidth, innerWidth), top: fit(point.y, el.offsetHeight, innerHeight) });
  }, [menu, moving, point]);
  useLayoutEffect(() => {
    const host = layer?.current;
    if (!menu || !host || !trigger.current) return;
    const t = trigger.current.getBoundingClientRect();
    const h = host.getBoundingClientRect();
    const rtl = getComputedStyle(host).direction === "rtl";
    // آخر الصفوف: تنفتح لفوق بدل ما تطلع برا الشاشة
    const up = h.bottom - t.bottom < 280 && t.top - h.top > h.bottom - t.bottom;
    setAt({ insetInlineEnd: rtl ? t.left - h.left : h.right - t.right, ...(up ? { bottom: h.bottom - t.top + 4 } : { top: t.bottom - h.top + 4 }) });
    const scrolled = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setMenu(false);
    };
    host.addEventListener("scroll", scrolled, true);
    return () => host.removeEventListener("scroll", scrolled, true);
  }, [menu, layer]);
  useEffect(() => {
    if (moving) (box.current?.querySelector<HTMLButtonElement>("[data-project]") ?? box.current?.querySelector<HTMLButtonElement>("[role=menuitem]"))?.focus();
  }, [moving]);
  const own = s.workspace?.scratch ? null : projectKey(s.workspace?.originalDir ?? s.cwd);
  const projects = moving ? groupProjects(props.sessions).filter((p) => p.key !== own) : [];
  const move = props.onMove ?? ((dir: string) => void props.onMoveSession?.(s, dir, true));
  const list = (
    <div ref={box} role="menu" aria-label={moving ? L.chooseProject : L.optionsFor(title)} data-chat-menu="" style={layer || point ? at : undefined} className={`${MENU_BOX} ${layer || point ? "" : "end-0 top-full mt-gutter-xs"}`}>
      {moving ? (
        <>
          <button type="button" role="menuitem" className={MENU_ROW} onClick={() => setMoving(false)}>
            <Ms n="chevron_right" className={`${MENU_ICON} ms-flip`} /> {L.chooseProject}
          </button>
          <div className={`mt-gutter-xs pt-gutter-xs border-t ${LINE} max-h-52 overflow-y-auto`}>
            {projects.length === 0 && <p className={`px-gutter-sm py-gutter-xs font-body text-body-sm ${MUTED}`}>{L.noOtherProject}</p>}
            {projects.map((p) => {
              const name = props.projectPreferences[p.key]?.name ?? p.name;
              return (
                <button key={p.key} type="button" role="menuitem" data-project="" title={p.dir} className={MENU_ROW} onClick={() => choose(() => move(p.dir, name))}>
                  <Ms n="folder_open" className={`${MENU_ICON} shrink-0`} /> <span className="min-w-0 truncate" dir="auto">{name}</span>
                </button>
              );
            })}
          </div>
        </>
      ) : (
        <>
          <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(() => props.onSessionPreference(s.id, { pinned: !pinned }))}>
            <Ms n="push_pin" className={MENU_ICON} /> {pinned ? L.unpin : L.pinChat}
          </button>
          <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(props.onRename)}>
            <Ms n="edit" className={MENU_ICON} /> {L.rename}
          </button>
          <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(() => shareChat(s.id))}>
            <Ms n="send" className={MENU_ICON} /> {L.shareChat}
          </button>
          {props.onMoveSession && (
            <button type="button" role="menuitem" disabled={locked} className={`${MENU_ROW} disabled:opacity-50 disabled:cursor-not-allowed`} onClick={() => setMoving(true)}>
              <Ms n="folder_open" className={MENU_ICON} /> {L.moveToProject}
            </button>
          )}
          <button type="button" role="menuitem" disabled={locked} className={`${MENU_ROW} !text-light-error dark:!text-dark-error disabled:opacity-50 disabled:cursor-not-allowed`} onClick={() => choose(() => props.onDeleteSession(s))}>
            <Ms n="delete" className="text-icon-md" /> {L.deleteChat}
          </button>
        </>
      )}
    </div>
  );
  if (point) return <span ref={wrap} hidden>{menu && createPortal(list, document.querySelector("[data-sw-canvas]") ?? document.body)}</span>;
  return (
    <div ref={wrap} className="relative shrink-0">
      <button ref={trigger} type="button" title={L.optionsFor(title)} aria-label={L.optionsFor(title)} aria-haspopup="menu" aria-expanded={menu} className={props.className} onClick={() => setMenu((v) => !v)}>
        <Ms n="more_horiz" className="text-icon-md" />
      </button>
      {menu && (layer?.current ? createPortal(list, layer.current) : list)}
    </div>
  );
}

/** حقل إعادة التسمية مكان العنوان: Enter يحفظ، وEsc أو الخروج يلغي */
export function RenameField(props: { title: string; className: string; onSave: (name: string) => void; onDone: () => void }) {
  return (
    <form
      className="min-w-0 flex-1 flex"
      onSubmit={(e) => {
        e.preventDefault();
        const v = new FormData(e.currentTarget).get("name")?.toString().trim();
        if (v) props.onSave(v);
        props.onDone();
      }}
    >
      <input name="name" aria-label={L.chatName(props.title)} defaultValue={props.title} maxLength={96} dir="auto" autoFocus onFocus={(e) => e.currentTarget.select()} onBlur={props.onDone} onKeyDown={(e) => e.key === "Escape" && props.onDone()} className={props.className} />
    </form>
  );
}

/** زر الطرفية في الشريط العلوي: التلميح فيه الاختصار، أو سبب إنها ما تنفتح */
export function terminalButton(t: NonNullable<ShellProps["chatTools"]>["terminal"]) {
  const blocked = t.off !== null && !t.open;
  return { label: L.terminal, title: blocked ? t.off || L.terminal : `${L.terminal} (${shortcutLabel("terminal")})`, on: t.open, disabled: blocked, onClick: t.toggle, "aria-keyshortcuts": ariaShortcut("terminal") };
}
