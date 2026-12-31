/** القائمة اليسار في ARTK1: تبويبات فوق (الرئيسية، والصفحات المفتوحة، و+)، والرئيسية فيها كل الصفحات */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { viewType, type ChangedFile, type ClientCommand, type PrFailure, type SessionInfo } from "@seework/shared";
import { composerText as tx, serverText } from "./composerLocale";
import { DiffStats, DiffView } from "./DiffView";
import { diffCounts } from "./diffModel";
import { FileContent } from "./DocView";
import { IconClose, IconGlobe, IconPullRequest } from "./icons";
import { PrChecks } from "./PrChecks";
import { externalHref, EXTERNAL_REL } from "./safeUrl";
import { gitStore } from "./seework/gitStore";
import { Ms } from "./seework/Ms";
import { PullRow } from "./seework/ProjectGit";
import { fileTree, filesStore, PANEL_PAGES, sidePanelStore, type PanelPage, type TreeNode, type PanelTab } from "./sidePanelStore";
import { projectDir, projectKey } from "./sidebarModel";
import type { ChangesInfo } from "./useServer";
import { statusLetter, statusName } from "./Workspace";

type Send = (cmd: ClientCommand) => boolean | void;

const PAGES: Record<PanelPage, { icon: ReactNode; label: () => string; hint: () => string }> = {
  env: { icon: <Ms n="data_usage" />, label: () => tx("البيئة", "Environment"), hint: () => tx("السياق والمراجعة والفحوص وملخص الردود", "Context, review, checks and replies summary") },
  browser: { icon: <IconGlobe size={18} />, label: () => tx("المتصفح", "Browser"), hint: () => tx("افتح مشروعك أو أي موقع", "Open your project or any site") },
  files: { icon: <Ms n="folder_open" />, label: () => tx("الملفات", "Files"), hint: () => tx("ملفات المحادثة، وقراءة أي ملف", "The chat’s files, open any of them") },
  diff: { icon: <Ms n="difference" />, label: () => tx("التغييرات", "Diff"), hint: () => tx("كل ملف تغيّر وفرقه", "Every changed file and its diff") },
  pr: { icon: <IconPullRequest size={18} />, label: () => tx("طلب الدمج", "Pull request"), hint: () => tx("طلب هذه المحادثة وفحوصه", "This chat’s request and its checks") },
  linked: { icon: <Ms n="link" />, label: () => tx("طلبات الدمج المرتبطة", "Linked pull requests"), hint: () => tx("طلبات المشروع والمحادثات التي بدأت منها", "The project’s requests and the chats behind them") },
  device: { icon: <Ms n="devices" />, label: () => tx("الجهاز", "Device"), hint: () => tx("صفحتك على مقاس الجوال أو الآيباد", "Your page at phone or tablet size") },
};

/** طلبات الدمج تحتاج مشروع، والمتصفح للكمبيوتر نفسه بس */
export function pagesFor(session: Pick<SessionInfo, "workspace">, remote: boolean): PanelPage[] {
  return PANEL_PAGES.filter((p) => !(remote && (p === "browser" || p === "device")) && !(session.workspace?.scratch && (p === "diff" || p === "pr" || p === "linked")));
}

export const useSidePanel = () => useSyncExternalStore(sidePanelStore.subscribe, sidePanelStore.get, sidePanelStore.get);

const tabLabel = (t: PanelTab) => (t === "home" ? tx("الرئيسية", "Home") : PAGES[t].label());

/** page = المعروضة فعلاً: المحفوظة ممكن ما تنفع لهذي المحادثة، فتنعرض الرئيسية */
export function PanelTabs({ page: active, pages, onClose }: { page: PanelTab; pages: PanelPage[]; onClose: () => void }) {
  const { tabs } = useSidePanel();
  const usable = tabs.filter((t) => t === "home" || pages.includes(t));
  const shown = usable.includes(active) ? usable : [...usable, active];
  // «الرئيسية» اللي طلعت بدل صفحة ما تنفع لهذي المحادثة مو تبويب محفوظ، فما لها إقفال
  const closes = (t: PanelTab) => shown.length > 1 && tabs.includes(t);
  const list = useRef<HTMLDivElement>(null);
  // بأقواس: scrollIntoView ترجّع Promise في Chrome الجديد، وReact يحسبه دالة تنظيف
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, shown.length]);
  return (
    <div className="sp-bar">
      <div className="sp-tabs" role="tablist" aria-label={tx("صفحات القائمة", "Panel pages")} ref={list}>
        {shown.map((t) => (
          <span key={t} className={closes(t) ? "sp-tab-wrap" : "sp-tab-wrap one"}>
            <button type="button" role="tab" aria-selected={active === t} className="sp-tab" title={tabLabel(t)} onClick={() => sidePanelStore.open(t)}>{t === "home" && <Ms n="home" className="text-icon-md" />}<span className="sp-label">{tabLabel(t)}</span></button>
            {closes(t) && <button type="button" className="sp-x" aria-label={tx(`أغلق ${tabLabel(t)}`, `Close ${tabLabel(t)}`)} onClick={() => sidePanelStore.close(t)}><IconClose size={12} /></button>}
          </span>
        ))}
      </div>
      <button type="button" className="sp-btn" aria-label={tx("تبويب جديد", "New tab")} title={tx("تبويب جديد", "New tab")} onClick={() => sidePanelStore.open("home")}><Ms n="add" className="text-icon-lg" /></button>
      <button type="button" className="sp-btn sp-close" aria-label={tx("أغلق القائمة", "Close the panel")} title={tx("أغلق القائمة", "Close the panel")} onClick={onClose}><IconClose size={14} /></button>
    </div>
  );
}

/** ليش الصفحة مقفولة في هذي المحادثة (نفس شروط pagesFor) */
const lockedHint = (p: PanelPage) => (p === "browser" || p === "device" ? tx("متاح على الكمبيوتر فقط", "Only on the computer") : tx("متاح في محادثات المشاريع", "Only in project chats"));

/** كل الصفحات دائماً وبنفس الترتيب؛ اللي ما تنفع لهذي المحادثة مقفولة ومعها السبب */
export function PanelHome({ pages }: { pages: PanelPage[] }) {
  return (
    <ul className="sp-home">
      {PANEL_PAGES.map((p) => {
        const locked = !pages.includes(p);
        return (
          <li key={p}>
            <button type="button" aria-disabled={locked || undefined} onClick={() => !locked && sidePanelStore.open(p)}>
              <span className="sp-icon">{PAGES[p].icon}</span>
              <span className="sp-text"><strong>{PAGES[p].label()}</strong><small>{locked ? lockedHint(p) : PAGES[p].hint()}</small></span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

const Note = ({ children }: { children: ReactNode }) => <p className="sp-note" role="status">{children}</p>;

/** ملفات المحادثة: شجرة وبحث، والملف ينفتح مكانها */
export function FilesPage({ sessionId, send, connected, stamp }: { sessionId: string; send: Send; connected: boolean; /** يتغيّر بعد كل دور */ stamp: string }) {
  const read = () => filesStore.get(sessionId);
  const data = useSyncExternalStore(filesStore.subscribe, read, read);
  const [query, setQuery] = useState("");
  const [file, setFile] = useState<string | null>(null);
  useEffect(() => {
    if (connected) send({ type: "session-files", sessionId });
  }, [connected, sessionId, send, stamp]);
  const files = data?.files;
  const tree = useMemo(() => fileTree(files ?? []), [files]);
  const q = query.trim().toLowerCase();
  const found = useMemo(() => (q ? (files ?? []).filter((f) => f.toLowerCase().includes(q)).slice(0, 200) : []), [files, q]);
  if (file) {
    return (
      <div className="sp-page">
        <div className="sp-head">
          <button type="button" className="sp-btn" autoFocus aria-label={tx("العودة إلى الملفات", "Back to files")} onClick={() => setFile(null)}><Ms n="chevron_right" className="text-icon-lg ms-flip" /></button>
          <bdi className="sp-path mono" dir="ltr" title={file}>{file}</bdi>
        </div>
        <FileContent key={file} path={file} />
      </div>
    );
  }
  const row = (path: string, name: string) => {
    const can = !!viewType(path);
    return <button key={path} type="button" className="sp-file" dir="ltr" disabled={!can} title={can ? path : `${path} · ${tx("لا يُعرض هنا", "Can’t be shown here")}`} onClick={() => setFile(path)}><Ms n={/\.(?:png|jpe?g|gif|webp|svg|avif|bmp)$/i.test(name) ? "image" : "description"} className="text-icon-sm" /><span>{name}</span></button>;
  };
  return (
    <div className="sp-page">
      <input type="search" className="em-search sp-search" value={query} placeholder={tx("ابحث عن ملف", "Search files")} aria-label={tx("ابحث عن ملف", "Search files")} onChange={(e) => setQuery(e.target.value)} />
      <div className="sp-scroll" dir="ltr">
        {data?.error ? <Note>{serverText(data.error)}</Note> : !files ? <Note>{tx("جارٍ قراءة الملفات…", "Reading files…")}</Note>
          : !files.length ? <Note>{tx("المجلد فارغ.", "The folder is empty.")}</Note>
          : q ? (found.length ? found.map((f) => row(f, f)) : <Note>{tx("لم نعثر على ملف بهذا الاسم.", "No file matches that name.")}</Note>)
          : <Dir node={tree} row={row} top />}
        {data?.more && !q && <Note>{tx("المشروع كبير، فعُرض أول جزء من ملفاته.", "This is a large project, so only part of its files are listed.")}</Note>}
      </div>
    </div>
  );
}

function Dir({ node, row, top }: { node: TreeNode; row: (path: string, name: string) => ReactNode; top?: boolean }) {
  const [open, setOpen] = useState(false);
  const inside = (
    <>
      {node.dirs.map((d) => <Dir key={d.path} node={d} row={row} />)}
      {node.files.map((f) => row(f.path, f.name))}
    </>
  );
  if (top) return inside;
  return (
    <div>
      <button type="button" className="sp-file sp-dir" aria-expanded={open} onClick={() => setOpen(!open)}><Ms n={open ? "folder_open" : "folder"} className="text-icon-sm" /><span>{node.name}</span></button>
      {open && <div className="sp-kids">{inside}</div>}
    </div>
  );
}

/** تغييرات نسخة المحادثة، ولو تشتغل في المجلد نفسه فاللي ما انحفظ في git */
export function DiffPage({ session, changes, loading, send, connected, stamp, onOpenFull }: { session: SessionInfo; changes?: ChangesInfo | undefined; loading: boolean; send: Send; connected: boolean; stamp: string; onOpenFull?: (() => void) | undefined }) {
  const own = session.workspace?.mode === "worktree";
  const read = () => gitStore.get(session.id);
  const view = useSyncExternalStore(gitStore.subscribe, read, read);
  useEffect(() => {
    if (!own && connected) gitStore.ask(send, { type: "git-files", sessionId: session.id });
  }, [own, connected, send, session.id, stamp]);
  const work = view.files["work"];
  const files: ChangedFile[] | undefined = own ? changes?.files : work?.data;
  const error = own ? changes?.error : work?.error;
  const [open, setOpen] = useState<string | null>(null);
  const shown = open ?? files?.[0]?.path;
  if (error) return <Note>{serverText(error)}</Note>;
  if (!files) return <Note>{own && !loading ? tx("لا توجد تغييرات بعد.", "No changes yet.") : tx("جارٍ حساب التغييرات…", "Working out the changes…")}</Note>;
  if (!files.length) return <Note>{tx("لا توجد تغييرات بعد.", "No changes yet.")}</Note>;
  return (
    <div className="sp-page">
      <div className="sp-scroll">
        {files.map((f) => {
          const on = f.path === shown;
          const stats = f.binary || f.truncated ? null : diffCounts(f.before, f.after);
          return (
            <section key={f.path} className="sp-change">
              <button type="button" aria-expanded={on} onClick={() => setOpen(on ? "" : f.path)}>
                <span className={`file-letter ${f.status}`} title={statusName(f.status)}>{statusLetter(f.status)}</span>
                <bdi className="sp-path mono" dir="ltr" title={f.path}>{f.path}</bdi>
                {stats && <DiffStats {...stats} />}
              </button>
              {on && (stats ? <DiffView before={f.before} after={f.after} /> : <Note>{f.binary ? tx("ملف غير نصي.", "Not a text file.") : tx("الملف أكبر من أن يُعرض هنا.", "The file is too large to show here.")}</Note>)}
            </section>
          );
        })}
      </div>
      {own && onOpenFull && <button type="button" className="btn sp-foot" onClick={onOpenFull}>{tx("مراجعة كاملة", "Full review")}</button>}
    </div>
  );
}

/** طلب الدمج حق هذي المحادثة: رابطه وفحوصه، ولو ما له طلب زر يفتحه */
export function PrPage({ session, send, disabled, busy, block, failures, onOpenPr }: { session: SessionInfo; send: Send; /** رد «وش اللي فشل؟» */ failures?: PrFailure[] | undefined; disabled: string | null; busy: boolean; /** سبب إن الفتح مقفول الحين */ block?: string | undefined; onOpenPr?: (() => void) | undefined }) {
  const pr = session.workspace?.pr;
  const href = externalHref(pr?.url);
  if (!pr || !href) {
    return (
      <div className="sp-page sp-empty">
        <Note>{tx("هذه المحادثة ليس لها طلب دمج.", "This chat has no pull request.")}</Note>
        {onOpenPr ? <button type="button" className="btn small primary" disabled={!!block} title={block} onClick={onOpenPr}>{tx("افتح طلب دمج", "Open a pull request")}</button>
          : <Note>{tx("يحتاج طلب الدمج إلى محادثة لها نسخة مستقلة في مشروع git.", "A pull request needs a chat with its own copy in a git project.")}</Note>}
      </div>
    );
  }
  return (
    <div className="sp-page sp-pad">
      <a className="sp-pr" href={externalHref(pr.url)} target="_blank" rel={EXTERNAL_REL}><IconPullRequest size={16} /><bdi dir="ltr">{href.replace(/^https?:\/\/[^/]+\//, "")}</bdi></a>
      <PrChecks sessionId={session.id} {...(pr.status ? { status: pr.status } : {})} {...(pr.auto ? { auto: pr.auto } : {})} {...(failures ? { failures } : {})} disabled={disabled} busy={busy} send={send} />
    </div>
  );
}

/** طلبات المشروع على GitHub: اللي بدأت من محادثات SeeWork أول */
export function LinkedPrsPage({ session, chats, send, connected, onOpenChat }: { session: SessionInfo; chats: SessionInfo[]; send: Send; connected: boolean; onOpenChat: (id: string) => void }) {
  const sessionId = session.id;
  const read = () => gitStore.get(sessionId);
  const { pulls } = useSyncExternalStore(gitStore.subscribe, read, read);
  useEffect(() => {
    if (connected) gitStore.ask(send, { type: "git-pulls", sessionId, all: true });
  }, [connected, send, sessionId]);
  const list = pulls.all;
  if (list?.error !== undefined) return <Note>{serverText(list.error)}</Note>;
  if (!list?.data) return <Note>{tx("جارٍ جلبها من GitHub…", "Loading from GitHub…")}</Note>;
  if (!list.data.length) return <Note>{tx("لا توجد طلبات دمج في هذا المشروع.", "This project has no pull requests.")}</Note>;
  // مشروع ثاني ممكن عنده فرع بنفس الاسم
  const mine = chats.filter((s) => projectKey(projectDir(s)) === projectKey(projectDir(session)));
  const rows = list.data.map((p) => ({ p, chat: mine.find((s) => s.workspace.branch === p.head) })).sort((a, b) => Number(!!b.chat) - Number(!!a.chat));
  return <div className="sp-page"><div className="sp-scroll sp-pulls">{rows.map(({ p, chat }) => <PullRow key={p.number} pull={p} chat={chat} onOpenChat={onOpenChat} />)}</div></div>;
}
