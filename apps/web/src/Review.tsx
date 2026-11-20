import { useEffect, useMemo, useRef, useState } from "react";
import {
  CHECK_STATE_LABEL,
  REVIEW_MAX_CHECKS,
  REVIEW_MAX_NOTE,
  REVIEW_STATUS_LABEL,
  TASK_STATUS_LABEL,
  checkCheckCommands,
  summarizeChecks,
  type CheckCommand,
  type CheckRun,
  type ClientCommand,
  type ReviewDecisionKind,
  type ReviewHistoryItem,
  type SessionInfo,
  type Task,
} from "@kecode/shared";
import { DiffView } from "./DiffView";
import { IconChatPlus, IconCheck, IconColumns, IconDownload, IconExternal, IconMerge, IconPullRequest, IconRetry, IconRows, IconSettings, IconSidebarCollapse, IconSidebarExpand, IconSliders, IconTrash, IconUsage, NavIcon } from "./icons";
import { Modal } from "./Modal";
import type { Route } from "./nav";
import { OFFLINE_MESSAGE } from "./promptAck";
import {
  CHANGE_MARK,
  CHANGE_NAME,
  OVERALL_LABEL,
  OVERALL_TONE,
  checksLine,
  downloadText,
  duration,
  fileEntries,
  filterEntries,
  lineCounts,
  sideBySide,
  totals,
  type ChangeFilter,
  type FileScope,
} from "./reviewModel";
import { activeWorktree, engineName, isBusy, lsGet, lsSet, num, workspaceOpLabel } from "./sessionUi";
import { folderName, projectDir, projectKey } from "./sidebarModel";
import type { MergeUiState, ReviewChecksState, ReviewState } from "./useServer";
import { MergePanel, useMerge } from "./MergePanel";
import { ReviewRail } from "./ReviewRail";
import { ItemMenu, KebabButton, useItemMenu } from "./SessionMenu";
import { ToolBtn } from "./TasksList";
import "./tasks.css";
import "./review.css";

type Send = (cmd: ClientCommand) => boolean | void;

const DECISION_STATUS_TONE = { pending: "tone-warning", approved: "tone-success", "changes-requested": "tone-accent", rejected: "tone-danger" } as const;
const DIFF_MODE_KEY = "kecode.review.diffMode";
const NO_REVIEWS: Record<string, ReviewState> = {};
const RAIL_KEY = "kecode.review.rail";
const SIDE_KEY = "kecode.review.side";

const newId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2));

/** «إعدادات الفحوص» لمشروع: أوامر تشتغل في نسخة الجلسة، كل واحد إلزامي أو اختياري */
export function ChecksDialog(props: { dir: string; state?: ReviewChecksState; connected: boolean; send: Send; onClose: () => void }) {
  const { dir, send } = props;
  const [rows, setRows] = useState<CheckCommand[] | null>(props.state ? props.state.checks : null);
  const [savedAt, setSavedAt] = useState(0);
  const [local, setLocal] = useState<string | null>(null);
  useEffect(() => {
    if (props.connected) send({ type: "review-checks-get", path: dir });
  }, [dir, props.connected]); // eslint-disable-line react-hooks/exhaustive-deps
  // أول وصول للقائمة من الخادم
  useEffect(() => {
    if (rows === null && props.state) setRows(props.state.checks);
  }, [props.state]); // eslint-disable-line react-hooks/exhaustive-deps
  const answered = savedAt > 0 && (props.state?.at ?? 0) > savedAt;
  const serverError = answered ? props.state?.error : undefined;
  useEffect(() => {
    if (answered && !props.state?.error) props.onClose();
  }, [answered]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = rows ?? [];
  const set = (i: number, patch: Partial<CheckCommand>) => setRows(list.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const save = () => {
    const c = checkCheckCommands(list);
    if (!c.ok) return setLocal(c.error);
    setLocal(null);
    setSavedAt(Date.now());
    send({ type: "review-checks-save", path: dir, checks: c.checks });
  };
  return (
    <Modal title="إعدادات الفحوص" onClose={props.onClose} className="rv-checks-dialog">
      <div className="modal-body">
        <p className="muted">
          أوامر تشتغل في نسخة الجلسة لما تضغط «تشغيل الفحوص» في المراجعة (ما تشتغل تلقائياً). المشروع: <bdi dir="ltr">{folderName(dir)}</bdi>
        </p>
        {rows === null ? (
          <p className="muted">جاري التحميل…</p>
        ) : (
          <ul className="rv-check-edit">
            {list.map((r, i) => (
              <li key={r.id}>
                <input dir="ltr" className="mono" aria-label={`أمر الفحص ${i + 1}`} placeholder="pnpm test" value={r.command} onChange={(e) => set(i, { command: e.target.value })} />
                <select aria-label={`نوع الفحص ${i + 1}`} value={r.required ? "required" : "optional"} onChange={(e) => set(i, { required: e.target.value === "required" })}>
                  <option value="required">إلزامي</option>
                  <option value="optional">اختياري</option>
                </select>
                <button type="button" className="icon-btn small" aria-label={`حذف الفحص ${i + 1}`} onClick={() => setRows(list.filter((_, j) => j !== i))}>
                  <IconTrash size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <button type="button" className="btn small" disabled={rows === null || list.length >= REVIEW_MAX_CHECKS} onClick={() => setRows([...list, { id: newId(), command: "", required: true }])}>
          إضافة فحص
        </button>
        {(local ?? serverError) && (
          <p className="form-error" role="alert">
            {local ?? serverError}
          </p>
        )}
      </div>
      <div className="modal-foot">
        <div className="modal-actions">
          <button type="button" className="btn" onClick={props.onClose}>
            إلغاء
          </button>
          <button type="button" className="btn primary" disabled={!props.connected || rows === null || (savedAt > 0 && !answered)} onClick={save}>
            حفظ
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** العرض الجانبي: القديم ثم الجديد (الكود LTR) */
function SideBySide({ before, after }: { before: string; after: string }) {
  const rows = useMemo(() => sideBySide(before, after), [before, after]);
  return (
    <div className="diff-body rv-side-diff" dir="ltr">
      {rows.map((r, i) =>
        r.kind === "gap" ? (
          <div key={i} className="diff-gap" dir="rtl">
            ⋯ {num(r.count)} سطر بدون تغيير
          </div>
        ) : (
          <div key={i} className="rv-side-row">
            {[r.left, r.right].map((c, k) => (
              <div key={k} className={`rv-cell ${c ? c.type : "empty"}`}>
                <span className="ln">{c?.no ?? ""}</span>
                <code>{c ? c.text || " " : ""}</code>
              </div>
            ))}
          </div>
        ),
      )}
    </div>
  );
}

function RunOutput({ output, truncated }: { output: string; truncated?: boolean }) {
  if (!output) return null;
  return (
    <details className="rv-output">
      <summary>المخرجات{truncated ? " (آخر جزء)" : ""}</summary>
      <pre dir="ltr">{output}</pre>
    </details>
  );
}

function runResult(r: Pick<CheckRun, "exitCode" | "durationMs" | "timedOut" | "error">) {
  return (
    <span className="muted small-text" dir="ltr">
      exit {r.exitCode ?? "?"} · {duration(r.durationMs)}
      {r.timedOut ? " · timeout" : ""}
    </span>
  );
}

function HistoryRow({ h }: { h: ReviewHistoryItem }) {
  if (h.kind === "tool")
    return (
      <li className="rv-hist">
        <span className="badge tone-neutral">{h.tool}</span>
        <span className="mono path-end" dir="ltr" title={h.summary}>
          {h.summary}
        </span>
      </li>
    );
  const ok = h.exitCode === 0 && !h.failed;
  return (
    <li className="rv-hist">
      <span className={`badge ${ok ? "tone-success" : "tone-danger"}`}>{h.test ? "اختبار" : h.tool}</span>
      <code className="mono path-end" dir="ltr" title={h.command}>
        {h.command}
      </code>
      {runResult({ exitCode: h.exitCode, durationMs: h.durationMs })}
      <RunOutput output={h.output} truncated={h.truncated} />
    </li>
  );
}

type PageProps = {
  session: SessionInfo | undefined;
  sessions: SessionInfo[];
  titleOf: (s: SessionInfo) => string;
  lost: Record<string, true>;
  connected: boolean;
  review?: ReviewState;
  /** حالات المراجعة المعروفة لكل الجلسات (لمجموعات الشريط) */
  reviews?: Record<string, ReviewState>;
  merge?: MergeUiState;
  checksState?: ReviewChecksState;
  patch: { sessionId: string; fileName: string; patch: string; error?: string; at: number } | null;
  task?: Task;
  send: Send;
  onSelect: (sessionId: string) => void;
  onUsage: () => void;
  onDelete: (s: SessionInfo) => void;
  onNavigate: (r: Route) => void;
  onOpenChat: (sessionId: string) => void;
};

/** المراجعة وGit: شريط الجلسات · الوسط (الرأس، الملفات والـ diff) · «طريق الدمج» */
export function ReviewPage(props: PageProps) {
  const s = props.session;
  const sid = s?.id;
  const { send } = props;
  const reviews = props.reviews ?? NO_REVIEWS;
  /** الشريط: كل جلسات النسخة المستقلة (النشطة والمدموجة) */
  const railSessions = useMemo(() => props.sessions.filter((x) => x.workspace?.mode === "worktree" && !props.lost[x.id]), [props.sessions, props.lost]);
  const [railOpen, setRailOpen] = useState(() => lsGet(RAIL_KEY) !== "0");
  const [sideOpen, setSideOpen] = useState(() => lsGet(SIDE_KEY) !== "0");
  const toggleRail = () =>
    setRailOpen((v) => {
      lsSet(RAIL_KEY, v ? "0" : "1");
      return !v;
    });
  const toggleSide = () =>
    setSideOpen((v) => {
      lsSet(SIDE_KEY, v ? "0" : "1");
      return !v;
    });
  // مجموعات الشريط تحتاج حالة مراجعة كل جلسة نشطة: نجيب اللي ما وصلت بعد (مرة لكل جلسة)
  const askedRail = useRef(new Set<string>());
  useEffect(() => {
    if (!props.connected) return;
    for (const x of railSessions) {
      if (!activeWorktree(x) || reviews[x.id] || askedRail.current.has(x.id) || x.id === sid) continue;
      askedRail.current.add(x.id);
      send({ type: "review-get", sessionId: x.id });
    }
  }, [props.connected, railSessions]); // eslint-disable-line react-hooks/exhaustive-deps
  // رابط #/review/<session>: العنصر المختار يبان في الشريط
  useEffect(() => {
    if (sid) document.querySelector<HTMLElement>(`.rv-rail-item[data-sid="${CSS.escape(sid)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [sid]);

  return (
    <div className={`rv-page ${railOpen ? "" : "rail-closed"} ${!s ? "side-none" : sideOpen ? "" : "side-closed"}`}>
      <ReviewRail open={railOpen} onToggle={toggleRail} sessions={railSessions} reviews={reviews} titleOf={props.titleOf} current={sid} onPick={props.onSelect} />
      {s ? (
        <ReviewSession {...props} session={s} sideOpen={sideOpen} onToggleSide={toggleSide} />
      ) : (
        <section className="rv-center" aria-label="المراجعة">
          <div className="empty rv-empty" role="status">
            <div className="empty-icon">
              <NavIcon name="review" size={20} />
            </div>
            <h2>{railSessions.length ? "اختر جلسة للمراجعة" : "ما فيه جلسات للمراجعة"}</h2>
            {railSessions.length ? (
              <p>اختر جلسة من الشريط لتشوف تغييراتها وفحوصها وطريق دمجها.</p>
            ) : (
              <>
                <p>المراجعة لجلسات النسخة المستقلة. افتح جلسة من «المشاريع» لتشوف تغييراتها هنا.</p>
                <button type="button" className="btn primary small" onClick={() => props.onNavigate({ page: "projects" })}>
                  فتح المشاريع
                </button>
              </>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

/** «تخصيص» في رأس المراجعة: نطاق الجلسات/المحرّك ونوع التغيير */
function CustomizePop(props: { scope: FileScope; onScope: (s: FileScope) => void; change: ChangeFilter; onChange: (c: ChangeFilter) => void; engines: string[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setOpen(false);
      ref.current?.querySelector<HTMLElement>(".tk-tool")?.focus();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const active = props.scope !== "session" || props.change !== "all";
  return (
    <div className="tk-custom" ref={ref}>
      <ToolBtn label="تخصيص" title={active ? "تخصيص (فيه تصفية مفعّلة)" : "تخصيص: المحرّك ونوع التغيير"} on={open} dot={active} expanded={open} onClick={() => setOpen((v) => !v)}>
        <IconSliders size={16} />
      </ToolBtn>
      {open && (
        <div className="tk-pop popover glass-strong" role="dialog" aria-label="تخصيص الملفات">
          <label className="field">
            <span className="field-label">الجلسات</span>
            <select className="input" value={props.scope} onChange={(e) => props.onScope(e.target.value as FileScope)}>
              <option value="session">هذي الجلسة</option>
              <option value="all">كل الجلسات النشطة</option>
              {props.engines.map((e) => (
                <option key={e} value={`engine:${e}`}>
                  {engineName(e)}
                </option>
              ))}
            </select>
          </label>
          <div className="field">
            <span className="field-label" id="rv-change-l">
              نوع التغيير
            </span>
            <div className="seg rv-change-seg" role="radiogroup" aria-labelledby="rv-change-l">
              {(["all", "added", "modified", "deleted"] as const).map((c) => (
                <button key={c} type="button" role="radio" aria-checked={props.change === c} className={`seg-btn ${props.change === c ? "on" : ""}`} onClick={() => props.onChange(c)}>
                  {c === "all" ? "الكل" : CHANGE_NAME[c]}
                </button>
              ))}
            </div>
          </div>
          {active && (
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                props.onScope("session");
                props.onChange("all");
              }}
            >
              مسح التخصيص
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function ReviewSession(props: PageProps & { session: SessionInfo; sideOpen: boolean; onToggleSide: () => void }) {
  const s = props.session;
  const sid = s.id;
  const status = s.status;
  const worktree = activeWorktree(s) && !props.lost[s.id];
  const rv = props.review && props.review.sessionId === sid ? props.review : undefined;
  const { send } = props;

  const [askedAt, setAskedAt] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [scope, setScope] = useState<FileScope>("session");
  const [change, setChange] = useState<ChangeFilter>("all");
  const [mode, setMode] = useState<"unified" | "split">(() => (lsGet(DIFF_MODE_KEY) === "split" ? "split" : "unified"));
  const [note, setNote] = useState("");
  const [sentAt, setSentAt] = useState(0);
  const [sending, setSending] = useState<ReviewDecisionKind | null>(null);
  const [checksOpen, setChecksOpen] = useState(false);
  const patchAsked = useRef(0);
  const menu = useItemMenu();

  const busy = isBusy(s.status);
  const ctl = useMerge({ session: s, review: rv, merge: props.merge, connected: props.connected, busy: busy || !!s.workspaceOp, send });

  const refresh = () => {
    setAskedAt(Date.now());
    send({ type: "review-get", sessionId: sid });
  };
  // المراجعة تنجاب لما تنفتح الصفحة أو تتبدّل الجلسة، وبعد كل تغيّر حالة (دور انتهى)
  useEffect(() => {
    if (worktree && props.connected) refresh();
  }, [sid, status, worktree, props.connected]); // eslint-disable-line react-hooks/exhaustive-deps
  // جلسة ثانية: الملاحظة تنمسح
  useEffect(() => {
    setNote("");
    setSending(null);
  }, [sid]);
  // وصل رد القرار
  useEffect(() => {
    if (sending && rv && rv.at > sentAt) {
      if (!rv.error) setNote("");
      setSending(null);
    }
  }, [rv?.at]); // eslint-disable-line react-hooks/exhaustive-deps
  // «تنزيل patch»
  useEffect(() => {
    const p = props.patch;
    if (!p || p.sessionId !== sid || p.at < patchAsked.current || !patchAsked.current) return;
    patchAsked.current = 0;
    if (!p.error) downloadText(p.fileName, p.patch);
  }, [props.patch?.at]); // eslint-disable-line react-hooks/exhaustive-deps

  const summary = useMemo(() => summarizeChecks(rv?.checks ?? [], rv?.runs ?? [], rv?.diffHash ?? null, rv?.running ?? []), [rv]);
  const entries = useMemo(() => (rv ? fileEntries({ sessionId: s.id, engine: s.engine, files: rv.files }, rv.peers) : []), [rv, s.id, s.engine]);
  const shown = useMemo(() => filterEntries(entries, scope, change), [entries, scope, change]);
  const stats = useMemo(() => new Map((rv?.files ?? []).map((f) => [f.path, f.binary || f.truncated ? null : lineCounts(f.before, f.after)])), [rv]);
  const sum = useMemo(() => totals(rv?.files ?? []), [rv]);
  const ownFile = rv?.files.find((f) => f.path === selected) ?? (selected === null ? rv?.files[0] : undefined);
  const peerEntry = !ownFile && selected ? entries.find((e) => e.path === selected && !e.own) : undefined;
  const engines = useMemo(() => [...new Set(entries.map((e) => e.engine))], [entries]);

  const op = workspaceOpLabel(s);
  const lock = op ?? (!props.connected ? OFFLINE_MESSAGE : null);
  const loading = askedAt > (rv?.at ?? 0);
  const running = !!rv?.running?.length;
  const ws = s.workspace;
  const dir = projectDir(s);
  const errorNow = rv?.error && rv.at >= sentAt ? rv.error : undefined;
  const target = ctl.ms?.target ?? ctl.chosen ?? ws.baseBranch ?? "HEAD";

  const decideBlock = !props.connected ? "الخادم غير متصل" : !rv?.diffHash ? "انتظر تحميل التغييرات" : busy ? "الجلسة تعمل الحين" : running ? "الفحوص شغّالة" : loading ? "جاري التحديث…" : sending ? "جاري الإرسال…" : null;
  const decide = (decision: ReviewDecisionKind) => {
    if (!rv?.diffHash || decideBlock) return;
    setSentAt(Date.now());
    setSending(decision);
    send({ type: "review-decide", sessionId: s.id, decision, note, diffHash: rv.diffHash });
  };
  const runChecksBlock = !props.connected ? "الخادم غير متصل" : !worktree ? "الجلسة بدون نسخة نشطة" : busy ? "الجلسة تعمل الحين؛ انتظرها تخلص" : running ? "الفحوص شغّالة" : !summary.rows.length ? "أضف فحوصاً من «إعدادات الفحوص»" : null;
  const ranRows = summary.rows.filter((r) => r.state !== "never-run");
  const neverRows = summary.rows.filter((r) => r.state === "never-run" || r.state === "stale");
  const agentTests = (rv?.history ?? []).filter((h): h is Extract<ReviewHistoryItem, { kind: "command" }> => h.kind === "command" && h.test);
  const setDiffMode = (m: "unified" | "split") => {
    setMode(m);
    lsSet(DIFF_MODE_KEY, m);
  };
  const openPeer = (sessionId: string, path: string) => {
    setSelected(path);
    setScope("session");
    props.onSelect(sessionId);
  };
  const downloadPatch = () => {
    patchAsked.current = Date.now();
    send({ type: "review-patch", sessionId: s.id });
  };
  const openWorkspace = () => props.onNavigate({ page: "workspace", tab: "editor", project: projectKey(dir), ws: s.id });

  // الإجراء الأساسي حسب الحالة: اعتماد → دمج، أو «فتح PR»/«fork وفتح PR» للمستودعات المُدارة أو بدون صلاحية دفع
  const primary = (() => {
    if (!worktree || !rv || ctl.ms || rv.merged || rv.pr) return null;
    if (rv.status !== "approved")
      return (
        <button type="button" className={`btn small primary rv-primary ${sending === "approved" ? "is-loading" : ""}`} disabled={!!decideBlock} title={decideBlock ?? (props.task ? "اعتماد المهمة (تصير مكتملة) بدون دمج" : "اعتماد هذا الـ diff")} onClick={() => decide("approved")}>
          <IconCheck size={14} />
          اعتماد
        </button>
      );
    if (ctl.managedPlan || ctl.forkPr)
      return (
        <button type="button" className={`btn small primary rv-primary ${ctl.pending === "pr" ? "is-loading" : ""}`} disabled={!!ctl.prBlock} title={ctl.prBlock ?? `يدفع فرع الجلسة ويفتح PR على ${ctl.chosen}`} onClick={ctl.openPr}>
          <IconPullRequest size={14} />
          {ctl.forkPr ? "fork وفتح PR" : "فتح PR"}
        </button>
      );
    return (
      <button type="button" className={`btn small primary rv-primary ${ctl.pending === "start" ? "is-loading" : ""}`} disabled={!!ctl.mergeBlock} title={ctl.mergeBlock ?? `دمج في ${target}`} onClick={ctl.startMerge}>
        <IconMerge size={14} />
        دمج
      </button>
    );
  })();

  return (
    <>
      <section className="rv-center" aria-label="التغييرات">
        <header className="rv-head">
          <div className="rv-head-where">
            <h1 className="rv-head-title" dir="auto" title={props.titleOf(s)}>
              {props.titleOf(s)}
            </h1>
            <span className="ch-head-project" title={dir}>
              <bdi dir="ltr">{folderName(dir)}</bdi>
            </span>
            {ws.branch && (
              <span className="rv-flow mono" dir="ltr" title="فرع الجلسة ← الفرع الهدف">
                <bdi>{ws.branch}</bdi>
                <span aria-hidden="true">→</span>
                <span className="sr-only">إلى</span>
                <bdi>{target}</bdi>
              </span>
            )}
            {rv && (
              <span className="rv-totals">
                {num(rv.files.length)} {rv.files.length === 1 ? "ملف" : "ملفات"}{" "}
                <span className="diff-stats" dir="ltr">
                  <span className="plus">+{num(sum.added)}</span> <span className="minus">−{num(sum.removed)}</span>
                </span>
              </span>
            )}
            {loading && !rv && <span className="muted small-text">جاري التحميل…</span>}
          </div>
          <div className="tk-head-tools rv-head-tools" role="toolbar" aria-label="أدوات المراجعة">
            {worktree && (
              <>
                <CustomizePop scope={scope} onScope={setScope} change={change} onChange={setChange} engines={engines} />
                <ToolBtn label={mode === "split" ? "عرض موحّد" : "عرض جنباً إلى جنب"} title={mode === "split" ? "العرض الحالي: جنباً إلى جنب — بدّل للموحّد" : "العرض الحالي: موحّد — بدّل لجنباً إلى جنب"} on={mode === "split"} onClick={() => setDiffMode(mode === "split" ? "unified" : "split")}>
                  {mode === "split" ? <IconColumns size={16} /> : <IconRows size={16} />}
                </ToolBtn>
                <ToolBtn label="تنزيل patch" disabled={!props.connected} onClick={downloadPatch}>
                  <IconDownload size={16} />
                </ToolBtn>
                <ToolBtn label="فتح في مساحة العمل" onClick={openWorkspace}>
                  <IconExternal size={16} />
                </ToolBtn>
              </>
            )}
            <span className="rv-kebab" onContextMenu={menu.handlers.onContextMenu}>
              <KebabButton menu={menu} label="خيارات المراجعة" />
            </span>
            <ItemMenu
              menu={menu}
              label="خيارات المراجعة"
              actions={[
                ...(worktree ? [{ id: "refresh", label: loading ? "جاري التحديث…" : "تحديث", icon: <IconRetry size={15} />, onSelect: refresh }] : []),
                { id: "checks", label: "إعدادات الفحوص", icon: <IconSettings size={15} />, onSelect: () => setChecksOpen(true) },
                { id: "chat", label: "فتح المحادثة", icon: <IconChatPlus size={15} />, onSelect: () => props.onOpenChat(s.id) },
                ...(props.connected ? [{ id: "usage", label: "الاستهلاك", icon: <IconUsage size={15} />, onSelect: props.onUsage }] : []),
                ...(!s.workspaceOp && !running ? [{ id: "delete", label: "حذف النسخة", icon: <IconTrash size={15} />, danger: true, divider: true, onSelect: () => props.onDelete(s) }] : []),
              ]}
            />
            {worktree && (
              <ToolBtn label={props.sideOpen ? "طي «طريق الدمج»" : "فتح «طريق الدمج»"} on={props.sideOpen} expanded={props.sideOpen} onClick={props.onToggleSide}>
                {props.sideOpen ? <IconSidebarExpand size={16} /> : <IconSidebarCollapse size={16} />}
              </ToolBtn>
            )}
            {primary}
          </div>
        </header>
        {lock && (
          <p className="notice-bar rv-notice" role="status">
            {lock}
          </p>
        )}
        {errorNow && (
          <p className="form-error rv-notice" role="alert">
            {errorNow}
          </p>
        )}
        {props.patch?.sessionId === s.id && props.patch.error && (
          <p className="form-error rv-notice" role="alert">
            {props.patch.error}
          </p>
        )}

        {!worktree ? (
          <div className="empty rv-empty" role="status">
            <div className="empty-icon">
              <NavIcon name="review" size={20} />
            </div>
            <h2>{ws.mode === "worktree" ? "نسخة هذي الجلسة ما عادت نشطة" : "هذي الجلسة بدون نسخة مستقلة"}</h2>
            <p>المراجعة لجلسات النسخة المستقلة (worktree) النشطة فقط. جلسات «العمل المباشر» تعدّل المجلد نفسه.</p>
          </div>
        ) : (
          <div className="rv-body">
            <aside className="rv-files" aria-label="الملفات">
              {!rv ? (
                <p className="muted">{loading ? "جاري التحميل…" : "—"}</p>
              ) : !shown.length ? (
                <p className="muted">{rv.files.length || scope !== "session" ? "ما فيه ملفات تطابق التصفية." : "ما فيه تغييرات بعد."}</p>
              ) : (
                <ul className="rv-file-list">
                  {shown.map((f) => {
                    const st = f.own ? stats.get(f.path) : null;
                    const current = f.own ? ownFile?.path === f.path : peerEntry?.sessionId === f.sessionId && peerEntry.path === f.path;
                    return (
                      <li key={`${f.sessionId}:${f.path}`} className={f.sessions.length > 1 ? "is-shared" : ""}>
                        <button type="button" className="rv-file" aria-current={current ? "true" : undefined} onClick={() => setSelected(f.path)}>
                          <span className={`file-letter ${f.status}`} title={CHANGE_NAME[f.status]}>
                            {CHANGE_MARK[f.status]}
                          </span>
                          <span className="path-end mono" dir="rtl" title={f.path}>
                            <bdi dir="ltr">{f.path}</bdi>
                          </span>
                          {st && (
                            <span className="diff-stats" dir="ltr">
                              <span className="plus">+{st.added}</span> <span className="minus">−{st.removed}</span>
                            </span>
                          )}
                          {!f.own && <span className="badge tone-neutral">{engineName(f.engine)}</span>}
                        </button>
                        {f.sessions.length > 1 && (
                          <div className="rv-shared" aria-label="جلسات تعدّل نفس الملف">
                            <span className="small-text">تعدّله {num(f.sessions.length)} جلسات:</span>
                            {f.sessions.map((x) => (
                              <button key={x.sessionId} type="button" className={`chip-btn ${x.sessionId === s.id ? "on" : ""}`} disabled={x.sessionId === s.id && current} title={`${x.sessionId === s.id ? "هذي الجلسة" : "افتح diff هذي الجلسة"} (${CHANGE_NAME[x.status]})`} onClick={() => openPeer(x.sessionId, f.path)}>
                                {engineName(x.engine)} {CHANGE_MARK[x.status]}
                              </button>
                            ))}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </aside>

            <section className="rv-diff" aria-label="الفرق">
              <div className="rv-diff-head">
                <span className="path-end mono" dir="rtl" title={ownFile?.path ?? selected ?? ""}>
                  <bdi dir="ltr">{ownFile?.path ?? selected ?? "—"}</bdi>
                </span>
              </div>
              {ownFile ? (
                ownFile.binary ? (
                  <div className="card-note">ملف ثنائي؛ ما نعرض محتواه.</div>
                ) : ownFile.truncated ? (
                  <div className="card-note">الملف كبير، فما نعرض محتواه هنا. نزّل الـ patch أو افتحه في مساحة العمل.</div>
                ) : mode === "split" ? (
                  <SideBySide before={ownFile.before} after={ownFile.after} />
                ) : (
                  <DiffView before={ownFile.before} after={ownFile.after} />
                )
              ) : peerEntry ? (
                <div className="card-note">
                  هذا الملف من جلسة ثانية ({engineName(peerEntry.engine)}).{" "}
                  <button type="button" className="btn small" onClick={() => openPeer(peerEntry.sessionId, peerEntry.path)}>
                    افتح مراجعتها
                  </button>
                </div>
              ) : (
                <p className="muted">{rv?.files.length ? "اختر ملفاً من القائمة." : "ما فيه تغييرات بعد."}</p>
              )}
            </section>
          </div>
        )}
      </section>

      {worktree && props.sideOpen && (
        <aside className="rv-route" aria-label="طريق الدمج">
          <section className="rv-card" aria-label="الفحوص">
            <div className="rv-card-head">
              <h2>الفحوص</h2>
              <span className={`badge ${OVERALL_TONE[summary.overall]}`} title={checksLine(summary)}>
                {OVERALL_LABEL[summary.overall]}
              </span>
              <button type="button" className="icon-btn small push" aria-label="إعدادات الفحوص" title="إعدادات الفحوص (للمشروع)" onClick={() => setChecksOpen(true)}>
                <IconSettings size={14} />
              </button>
            </div>
            <button type="button" className={`btn small primary ${running ? "is-loading" : ""}`} disabled={!!runChecksBlock} title={runChecksBlock ?? "يشغّل فحوص المشروع في نسخة الجلسة"} onClick={() => send({ type: "review-run-checks", sessionId: s.id })}>
              {running ? "الفحوص شغّالة…" : "تشغيل الفحوص"}
            </button>

            <h3 className="rv-sub">فحوص Kecode</h3>
            {ranRows.length ? (
              <ul className="rv-check-list">
                {ranRows.map((r) => (
                  <li key={r.check.id}>
                    <div className="rv-check-row">
                      <span className={`badge ${r.state === "passed" ? "tone-success" : r.state === "failed" ? "tone-danger" : "tone-warning"}`}>{CHECK_STATE_LABEL[r.state]}</span>
                      <code className="mono path-end" dir="ltr" title={r.check.command}>
                        {r.check.command}
                      </code>
                      <span className="muted small-text">{r.check.required ? "إلزامي" : "اختياري"}</span>
                    </div>
                    {r.run && r.state !== "running" && (
                      <>
                        {runResult(r.run)}
                        {r.run.error && <p className="form-error small-text">{r.run.error}</p>}
                        <RunOutput output={r.run.output} truncated={r.run.truncated} />
                      </>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted small-text">ما اشتغل أي فحص على هذي الجلسة.</p>
            )}

            <h3 className="rv-sub">{CHECK_STATE_LABEL["never-run"]}</h3>
            {neverRows.length ? (
              <ul className="rv-check-list">
                {neverRows.map((r) => (
                  <li key={r.check.id} className="rv-check-row">
                    <span className="badge tone-warning">{CHECK_STATE_LABEL[r.state]}</span>
                    <code className="mono path-end" dir="ltr" title={r.check.command}>
                      {r.check.command}
                    </code>
                    <span className="muted small-text">{r.check.required ? "إلزامي" : "اختياري"}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted small-text">{summary.rows.length ? "كل الفحوص اشتغلت على الـ diff الحالي." : "المشروع ما له فحوص بعد."}</p>
            )}

            <h3 className="rv-sub">اختبارات شغّلها الوكيل</h3>
            {agentTests.length ? (
              <ul className="rv-check-list">
                {agentTests.map((h, i) => (
                  <HistoryRow key={i} h={h} />
                ))}
              </ul>
            ) : (
              <p className="muted small-text">ما لقينا أوامر اختبار في سجل الجلسة.</p>
            )}
          </section>

          <section className="rv-card" aria-label="القرار">
            <div className="rv-card-head">
              <h2>القرار</h2>
              <span className={`badge ${DECISION_STATUS_TONE[rv?.status ?? "pending"]}`}>{REVIEW_STATUS_LABEL[rv?.status ?? "pending"]}</span>
              {props.task && <span className="badge tone-neutral">المهمة: {TASK_STATUS_LABEL[props.task.status]}</span>}
            </div>
            {rv?.decision && (
              <p className="small-text">
                آخر قرار: <strong>{REVIEW_STATUS_LABEL[rv.decision.kind]}</strong> · <bdi dir="ltr">{new Date(rv.decision.at).toLocaleString()}</bdi>
                {rv.decision.note && <span className="rv-note">«{rv.decision.note}»</span>}
              </p>
            )}
            <label className="field">
              <span>ملاحظة</span>
              <textarea rows={4} maxLength={REVIEW_MAX_NOTE} value={note} placeholder="وش لاحظت؟ (مطلوبة لطلب التعديل)" onChange={(e) => setNote(e.target.value)} />
            </label>
            <div className="rv-decide">
              <button type="button" className={`btn small primary ${sending === "approved" ? "is-loading" : ""}`} disabled={!!decideBlock} title={decideBlock ?? (props.task ? "اعتماد المهمة (تصير مكتملة) بدون دمج" : "اعتماد هذا الـ diff")} onClick={() => decide("approved")}>
                اعتماد
              </button>
              <button type="button" className={`btn small ${sending === "changes-requested" ? "is-loading" : ""}`} disabled={!!decideBlock || !note.trim()} title={decideBlock ?? (!note.trim() ? "اكتب الملاحظة أولاً" : "يرسل الملاحظة لنفس الجلسة")} onClick={() => decide("changes-requested")}>
                طلب تعديل
              </button>
              <button type="button" className={`btn small danger ${sending === "rejected" ? "is-loading" : ""}`} disabled={!!decideBlock} title={decideBlock ?? (props.task ? "المهمة تصير «فشلت» والنسخة تبقى" : "رفض هذا الـ diff (النسخة تبقى)")} onClick={() => decide("rejected")}>
                رفض
              </button>
            </div>
            {summary.overall === "failed" || summary.overall === "needs-run" ? <p className="muted small-text">تنبيه: {OVERALL_LABEL[summary.overall]} — تقدر تعتمد، بس راجع الفحوص.</p> : null}
          </section>

          <MergePanel session={s} review={rv} ctl={ctl} dir={dir} send={send} onNavigate={props.onNavigate} />

          <details className="rv-card rv-history">
            <summary>سجل الأدوات والأوامر ({num(rv?.history.length ?? 0)})</summary>
            {rv?.history.length ? (
              <ul className="rv-check-list">
                {rv.history.map((h, i) => (
                  <HistoryRow key={i} h={h} />
                ))}
              </ul>
            ) : (
              <p className="muted small-text">ما فيه أدوات أو أوامر في سجل الجلسة.</p>
            )}
          </details>
        </aside>
      )}
      {checksOpen && <ChecksDialog dir={dir} state={props.checksState} connected={props.connected} send={send} onClose={() => setChecksOpen(false)} />}
    </>
  );
}
