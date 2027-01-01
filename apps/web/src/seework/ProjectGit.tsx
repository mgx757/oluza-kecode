/** تبويب Git في صفحة المشروع: الفرع، والتغييرات اللي ما انحفظت، والسجل الحقيقي، وطلبات الدمج. عرض بس، ما يغيّر شي في المستودع */
import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { GIT_PAGE, type ChangedFile, type CiRun, type ClientCommand, type GitCommitRow, type GitPull, type SessionInfo } from "@seework/shared";
import { composerText as tx, dateLocale, isEnglish, serverText } from "../composerLocale";
import { lastModel } from "../models";
import { openTasks } from "../settingsNav";
import { DiffView, diffCounts } from "../DiffView";
import { EXTERNAL_REL, externalHref } from "../safeUrl";
import { relTime } from "../sidebarModel";
import { Deployments } from "./Deployments";
import { gitStore } from "./gitStore";
import { Ms } from "./Ms";

type Send = (cmd: ClientCommand) => boolean | void;
/** رجوع المستخدم للتطبيق يحدّث، بس مو كل ضغطة */
const FOCUS_GAP_MS = 5_000;

export function ProjectGit(props: { sessionId: string; connected: boolean; chats: readonly SessionInfo[]; send: Send; onOpenChat: (id: string) => void }) {
  const { sessionId, connected, send } = props;
  const view = useSyncExternalStore(gitStore.subscribe, () => gitStore.get(sessionId), () => gitStore.get(sessionId));
  const { data: o, busy, error, fetchError } = view.overview ?? {};
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback((fetch?: true) => gitStore.ask(send, { type: "git-overview", sessionId, ...(fetch ? { fetch } : {}) }), [send, sessionId]);
  const loadPulls = useCallback(() => gitStore.ask(send, { type: "git-pulls", sessionId, ...(all ? { all: true as const } : {}) }), [send, sessionId, all]);

  // محادثة خلصت دورها أو اندمجت: الملفات والسجل تغيّروا
  const stamp = props.chats.map((s) => `${s.id}:${s.status === "running"}:${s.workspace.state ?? ""}`).join();
  useEffect(() => {
    if (connected) load();
  }, [connected, load, stamp]);
  useEffect(() => {
    if (!connected) return;
    let last = Date.now();
    const back = () => {
      if (Date.now() - last < FOCUS_GAP_MS) return;
      last = Date.now();
      load();
    };
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [connected, load]);
  const repo = o?.repo;
  useEffect(() => {
    if (connected && repo) loadPulls();
  }, [connected, repo, loadPulls]);
  const loadRuns = useCallback(() => gitStore.ask(send, { type: "git-runs", sessionId }), [send, sessionId]);
  useEffect(() => {
    if (connected && repo) loadRuns();
  }, [connected, repo, loadRuns]);
  const loadDeploys = useCallback(() => gitStore.ask(send, { type: "git-deploys", sessionId }), [send, sessionId]);
  useEffect(() => {
    if (connected && repo) loadDeploys();
  }, [connected, repo, loadDeploys]);
  // فرق مفتوح يتحدّث مع التغييرات
  const working = !!open?.startsWith("work:");
  useEffect(() => {
    if (connected && working && o) gitStore.ask(send, { type: "git-files", sessionId });
  }, [connected, working, o, send, sessionId]);

  if (!o) return <p className="pg-note" role="status">{error !== undefined ? serverText(error) : tx("جارٍ قراءة المستودع…", "Reading the repository…")}</p>;
  const toggle = (id: string) => setOpen((now) => (now === id ? null : id));
  const openCommit = (sha: string) => {
    if (open !== sha && !view.files[sha]?.data) gitStore.ask(send, { type: "git-files", sessionId, commit: sha });
    toggle(sha);
  };
  const pulls = view.pulls[all ? "all" : "open"];
  // وكيل آخر محادثة في المشروع
  const agent = [...props.chats].sort((a, b) => b.lastActivity - a.lastActivity)[0]?.engine ?? "claude-code";
  return (
    <div className="pg">
      <div className="pg-bar">
        <span className="pg-branch" dir="ltr"><Ms n="call_split" /> {o.branch ?? tx("بدون فرع", "detached")}</span>
        {o.upstream
          ? <span className="pg-sync">{o.ahead ? <b>{tx(`لم يُرفع: ${o.ahead}`, `Not pushed: ${o.ahead}`)}</b> : null}{o.behind ? <b>{tx(`جديد على `, "New on ")}<bdi dir="ltr">{o.upstream}</bdi>: {o.behind}</b> : null}{!o.ahead && !o.behind && <>{tx("مطابق لـ ", "Up to date with ")}<bdi dir="ltr">{o.upstream}</bdi></>}</span>
          : o.branch && <span className="pg-sync">{tx("الفرع غير مرتبط بفرع على GitHub", "This branch isn’t linked to a remote branch")}</span>}
        <button type="button" className="pg-btn" disabled={!connected || busy} onClick={() => { load(true); if (repo) { loadPulls(); loadRuns(); loadDeploys(); } }}><Ms n="sync" className={busy ? "pg-spin" : ""} /> {tx("حدّث", "Refresh")}</button>
      </div>
      {error !== undefined && <p className="pg-error" role="alert">{serverText(error)}</p>}
      {fetchError && <p className="pg-error" role="alert">{tx("تعذّر جلب الجديد من الخادم البعيد: ", "Couldn’t get the latest from the remote: ")}<bdi>{serverText(fetchError)}</bdi></p>}

      <div className="pg-cols">
        <Card area="changes" title={tx("تغييرات لم تُحفظ", "Uncommitted changes")} count={o.fileCount}>
          {!o.fileCount && <p className="pg-note">{tx("لا توجد تغييرات. كل شيء محفوظ في commit.", "No changes. Everything is committed.")}</p>}
          {o.files.map((f) => {
            const id = `work:${f.path}`;
            const full = view.files.work;
            return <FileRow key={id} file={f} full={full?.data?.find((x) => x.path === f.path)} open={open === id} onToggle={() => toggle(id)} waiting={!!full?.busy && !full.data} {...(full?.error ? { error: full.error } : {})} />;
          })}
          {o.fileCount > o.files.length && <p className="pg-note">{tx(`و${o.fileCount - o.files.length} ملف غيرها`, `and ${o.fileCount - o.files.length} more files`)}</p>}
        </Card>
        <Card
          area="pulls"
          title={tx("طلبات الدمج", "Pull requests")}
          {...(pulls?.data ? { count: pulls.data.length < GIT_PAGE ? pulls.data.length : `${GIT_PAGE}+` } : {})}
          side={repo && (
            <span className="pg-switch" role="group" aria-label={tx("طلبات الدمج", "Pull requests")}>
              <button type="button" aria-pressed={!all} onClick={() => setAll(false)}>{tx("المفتوحة", "Open")}</button>
              <button type="button" aria-pressed={all} onClick={() => setAll(true)}>{tx("الكل", "All")}</button>
            </span>
          )}
        >
          {!repo ? <p className="pg-note">{tx("المشروع غير مربوط بمستودع على GitHub.", "This project isn’t linked to a GitHub repository.")}</p>
            : pulls?.error !== undefined ? <p className="pg-note">{serverText(pulls.error)}</p>
            : !pulls?.data ? <p className="pg-note" role="status">{tx("جارٍ جلبها من GitHub…", "Loading from GitHub…")}</p>
            : !pulls.data.length ? <p className="pg-note">{all ? tx("لا توجد طلبات دمج.", "No pull requests.") : tx("لا توجد طلبات مفتوحة.", "No open pull requests.")}</p>
            : pulls.data.map((p) => <PullRow key={p.number} pull={p} chat={props.chats.find((s) => s.workspace.branch === p.head)} onOpenChat={props.onOpenChat} />)}
        </Card>
        {repo && (
          <Card area="runs" title="GitHub Actions">
            {view.runs?.error !== undefined ? <p className="pg-note">{serverText(view.runs.error)}</p>
              : !view.runs?.data ? <p className="pg-note" role="status">{tx("جارٍ جلبها من GitHub…", "Loading from GitHub…")}</p>
              : !view.runs.data.length ? <p className="pg-note">{tx("لا توجد تشغيلات.", "No runs.")}</p>
              : view.runs.data.slice(0, 10).map((r) => <RunRow key={r.id} run={r} fix={view.fixes?.[r.id]} disabled={!connected} onFix={() => gitStore.ask(send, { type: "fix-run", sessionId, run: r.id, engine: agent, model: lastModel(agent), lang: isEnglish() ? "en" : "ar" })} />)}
          </Card>
        )}
        {repo && (
          <Card area="deploys" title={tx("النشر", "Deployments")}>
            {view.deploys?.error !== undefined && <p className="pg-note" role="alert">{serverText(view.deploys.error)}</p>}
            {view.deploys?.data
              ? <Deployments view={view.deploys.data} busy={!!view.deploys.busy} connected={connected} fixes={view.fixes} onFix={(run) => gitStore.ask(send, { type: "fix-run", sessionId, run, engine: agent, model: lastModel(agent), lang: isEnglish() ? "en" : "ar" })} onDecide={(a, environment, approve, note) => gitStore.ask(send, { type: "deploy-decide", sessionId, run: a.run, environment, sha: a.sha, approve, ...(note.trim() ? { note: note.trim() } : {}) })} />
              : view.deploys?.error === undefined && <p className="pg-note" role="status">{tx("جارٍ جلبها من GitHub…", "Loading from GitHub…")}</p>}
          </Card>
        )}
        <Card area="log" title={tx("السجل", "History")}>
          {!o.commits.length && <p className="pg-note">{tx("لا توجد commits بعد.", "No commits yet.")}</p>}
          {o.commits.map((c) => (
            <div key={c.sha} className="pg-item">
              <CommitRow commit={c} open={open === c.sha || !!open?.startsWith(`${c.sha}:`)} onToggle={() => (open?.startsWith(`${c.sha}:`) ? setOpen(null) : openCommit(c.sha))} />
              {(open === c.sha || open?.startsWith(`${c.sha}:`)) && <CommitFiles sha={c.sha} open={open} setOpen={setOpen} files={view.files[c.sha]} />}
            </div>
          ))}
          {o.more && <button type="button" className="pg-more" disabled={!connected || busy} onClick={() => gitStore.ask(send, { type: "git-overview", sessionId, skip: o.commits.length - 1 })}>{tx("أقدم", "Older")}</button>}
        </Card>
      </div>
    </div>
  );
}

function Card(props: { area: string; title: string; count?: number | string; side?: ReactNode; children: ReactNode }) {
  return (
    <section className="pg-card" style={{ gridArea: props.area }} aria-label={props.title} data-sw-glass="tint">
      <header><h2>{props.title}{props.count !== undefined && <span> ({props.count})</span>}</h2>{props.side}</header>
      <div className="pg-list">{props.children}</div>
    </section>
  );
}

const MARK: Record<ChangedFile["status"], { sign: string; label: () => string }> = {
  added: { sign: "+", label: () => tx("جديد", "Added") },
  modified: { sign: "~", label: () => tx("معدّل", "Modified") },
  deleted: { sign: "−", label: () => tx("محذوف", "Deleted") },
};

function FileRow(props: { file: Pick<ChangedFile, "path" | "status">; full?: ChangedFile | undefined; open: boolean; waiting?: boolean; error?: string; onToggle: () => void }) {
  const { file, full } = props;
  const mark = MARK[file.status];
  const n = full && !full.binary && !full.truncated ? diffCounts(full.before, full.after) : null;
  return (
    <div className="pg-item">
      <button type="button" className="pg-row pg-file" aria-expanded={props.open} onClick={props.onToggle}>
        <span className={`pg-mark ${file.status}`} role="img" aria-label={mark.label()} title={mark.label()}>{mark.sign}</span>
        <span className="pg-path" title={file.path}><bdi dir="ltr">{file.path}</bdi></span>
        {n && <span className="pg-count" dir="ltr"><i>+{n.added}</i> <s>−{n.removed}</s></span>}
      </button>
      {props.open && (props.error ? <p className="pg-note">{serverText(props.error)}</p>
        : props.waiting ? <p className="pg-note" role="status">{tx("جارٍ قراءة الفرق…", "Reading the diff…")}</p>
        : !full ? <p className="pg-note">{tx("لا يمكن عرض فرق هذا الملف.", "This file’s diff can’t be shown.")}</p>
        : full.binary ? <p className="pg-note">{tx("ملف غير نصي.", "Not a text file.")}</p>
        : full.truncated ? <p className="pg-note">{tx("الملف كبير ولا يُعرض هنا.", "The file is too large to show here.")}</p>
        : <div className="pg-diff"><DiffView before={full.before} after={full.after} /></div>)}
    </div>
  );
}

function CommitRow({ commit: c, open, onToggle }: { commit: GitCommitRow; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="pg-row" aria-expanded={open} onClick={onToggle}>
      <span className="pg-main">
        <span className="pg-title" title={c.subject}><bdi>{c.subject || c.sha.slice(0, 7)}</bdi></span>
        <span className="pg-sub">
          <bdi>{c.author}</bdi> · <span title={new Date(c.at).toLocaleString(dateLocale(), { dateStyle: "medium", timeStyle: "short" })}>{relTime(c.at)}</span>
          {c.unpushed && <span className="pg-chip warn">{tx("لم يُرفع", "Not pushed")}</span>}
          {c.refs?.map((r) => <span key={r} className="pg-chip" dir="ltr">{r.replace(/^tag: /, "")}</span>)}
        </span>
      </span>
      <code dir="ltr">{c.sha.slice(0, 7)}</code>
    </button>
  );
}

function CommitFiles(props: { sha: string; open: string | null; setOpen: (id: string) => void; files: { data?: ChangedFile[]; error?: string } | undefined }) {
  const { sha, files } = props;
  return (
    <div className="pg-nested">
      {files?.error !== undefined ? <p className="pg-note">{serverText(files.error)}</p>
        : !files?.data ? <p className="pg-note" role="status">{tx("جارٍ قراءة الملفات…", "Reading the files…")}</p>
        : !files.data.length ? <p className="pg-note">{tx("لم يغيّر ملفات.", "It changed no files.")}</p>
        : files.data.map((f) => {
          const id = `${sha}:${f.path}`;
          return <FileRow key={id} file={f} full={f} open={props.open === id} onToggle={() => props.setOpen(props.open === id ? sha : id)} />;
        })}
    </div>
  );
}

const RUN: Record<CiRun["state"], { cls: string; label: () => string }> = {
  passed: { cls: "ok", label: () => tx("نجح", "Passed") },
  failed: { cls: "bad", label: () => tx("فشل", "Failed") },
  running: { cls: "warn", label: () => tx("يعمل الآن", "Running") },
  cancelled: { cls: "", label: () => tx("أُلغي", "Cancelled") },
};

/** تشغيل في GitHub Actions. «أصلحه» يبدأ مهمة بنسختها، وما يرفع شي */
export function RunRow({ run: r, fix, disabled, onFix }: { run: CiRun; fix: { busy?: boolean; error?: string } | undefined; disabled: boolean; onFix: () => void }) {
  const at = Date.parse(r.at);
  return (
    <div className="pg-item pg-pull">
      <a className="pg-title" href={externalHref(r.url)} target="_blank" rel={EXTERNAL_REL}><bdi>{r.title}</bdi></a>
      <span className="pg-sub"><bdi>{r.workflow}</bdi>{at ? <> · {relTime(at)}</> : null}<span dir="ltr" className="pg-flow">{r.branch}</span></span>
      <span className="pg-chips">
        <span className={`pg-chip ${RUN[r.state].cls}`}>{RUN[r.state].label()}</span>
        {r.state === "failed" && (fix && !fix.busy && fix.error === undefined
          ? <button type="button" className="pg-link" onClick={openTasks}>{tx("بدأت مهمة إصلاحه", "A task is fixing it")}</button>
          : <button type="button" className="pg-link" disabled={disabled || fix?.busy} onClick={onFix}>{fix?.busy ? tx("جارٍ البدء…", "Starting…") : tx("أصلحه", "Fix it")}</button>)}
      </span>
      {fix?.error !== undefined && <span className="pg-sub" role="alert">{serverText(fix.error)}</span>}
    </div>
  );
}

const STATE: Record<GitPull["state"], { cls: string; label: () => string }> = {
  open: { cls: "ok", label: () => tx("مفتوح", "Open") },
  draft: { cls: "", label: () => tx("مسودة", "Draft") },
  merged: { cls: "merged", label: () => tx("دُمج", "Merged") },
  closed: { cls: "bad", label: () => tx("مغلق", "Closed") },
};
const CHECKS = {
  passed: { cls: "ok", label: () => tx("الفحوص ناجحة", "Checks passed") },
  failed: { cls: "bad", label: () => tx("يوجد فحص فشل", "A check failed") },
  pending: { cls: "warn", label: () => tx("الفحوص قيد التشغيل", "Checks running") },
};
const REVIEW = {
  approved: { cls: "ok", label: () => tx("قُبل", "Approved") },
  changes: { cls: "bad", label: () => tx("مطلوب تعديل", "Changes requested") },
  waiting: { cls: "warn", label: () => tx("ينتظر مراجعة", "Awaiting review") },
};

export function PullRow({ pull: p, chat, onOpenChat }: { pull: GitPull; chat: SessionInfo | undefined; onOpenChat: (id: string) => void }) {
  const chip = (c: { cls: string; label: () => string }) => <span className={`pg-chip ${c.cls}`}>{c.label()}</span>;
  const live = p.state === "open" || p.state === "draft";
  const at = Date.parse(p.updatedAt);
  return (
    <div className="pg-item pg-pull">
      <a className="pg-title" href={externalHref(p.url)} target="_blank" rel={EXTERNAL_REL}><bdi>{p.title}</bdi> <bdi className="pg-num" dir="ltr">#{p.number}</bdi></a>
      <span className="pg-sub">{p.author && <><bdi>{p.author}</bdi>{at ? " · " : ""}</>}{at ? relTime(at) : ""}<span dir="ltr" className="pg-flow">{p.head} → {p.base}</span></span>
      <span className="pg-chips">
        {chip(STATE[p.state])}
        {live && p.checks && chip(CHECKS[p.checks])}
        {live && p.review && chip(REVIEW[p.review])}
        {live && p.conflicts && chip({ cls: "bad", label: () => tx("يوجد تعارض", "Conflicts") })}
        {chat && <button type="button" className="pg-link" onClick={() => onOpenChat(chat.id)}>{tx("افتح المحادثة", "Open the chat")}</button>}
      </span>
    </div>
  );
}
