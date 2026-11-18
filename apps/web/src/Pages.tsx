import { useEffect, useState } from "react";
import { APPROVAL_MODE_LABEL, type ClientCommand, type SessionInfo } from "@kecode/shared";
import { EngineCards } from "./EngineUi";
import { IconMerge, IconPullRequest, IconRetry, IconTrash, IconUsage, NavIcon } from "./icons";
import { WORKSPACE_TABS, type Route, type WorkspaceTab } from "./nav";
import { PageHead } from "./PageParts";
import { activeWorktree, engineName, isBusy, prBlockReason, sessionStatus, workspaceOpLabel } from "./sessionUi";
import type { ChangesInfo, EnginesInfo, FeedItem } from "./useServer";
import { ChangesPanel } from "./Workspace";
import { OFFLINE_MESSAGE } from "./promptAck";

/** الوكلاء: فحص المحرّكات (جاهز، غير مثبّت، يحتاج دخول) مع إعادة الفحص */
export function AgentsPage(props: { engines: EnginesInfo | null; checking: boolean; connected: boolean; onRecheck: () => void }) {
  return (
    <div className="page">
      <PageHead
        title="الوكلاء"
        sub="المحرّكات اللي تشغّل جلساتك وحالة كل واحد: جاهز، أو غير مثبّت، أو يحتاج تسجيل دخول."
        actions={
          <button type="button" className={`btn small ${props.checking ? "is-loading" : ""}`} disabled={props.checking || !props.connected} onClick={props.onRecheck}>
            <IconRetry size={14} />
            {props.checking ? "جارٍ الفحص…" : "إعادة الفحص"}
          </button>
        }
      />
      {!props.connected && (
        <div className="banner tone-danger" role="alert">
          <div>
            <strong>الخادم غير متصل.</strong> شغّله بالأمر <code dir="ltr">pnpm dev</code> من مجلد المشروع ثم أعد الفحص.
          </div>
        </div>
      )}
      <EngineCards engines={props.engines} />
    </div>
  );
}

/** عدد الطلبات المعلّقة (موافقة أو سؤال) في سجل جلسة */
export function pendingCount(feed: FeedItem[] | undefined): number {
  return (feed ?? []).filter((f) => (f.kind === "edit" || f.kind === "request" || f.kind === "question") && f.state === "pending").length;
}

/** مساحة العمل: التبويبان (الجلسات المتوازية، المحرر) */
export function WorkspaceTabs(props: { tab: WorkspaceTab; onTab: (t: WorkspaceTab) => void }) {
  return (
    <div className="tabs ws-tabs" role="tablist" aria-label="مساحة العمل">
      {WORKSPACE_TABS.map((t) => (
        <button key={t.id} type="button" role="tab" id={`ws-tab-${t.id}`} aria-selected={props.tab === t.id} aria-controls={`ws-panel-${t.id}`} tabIndex={props.tab === t.id ? 0 : -1} className="tab" onClick={() => props.onTab(t.id)}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** المحرر: مؤجل للمرحلة 5 */
export function EditorPlaceholder() {
  return (
    <div className="editor-ph" role="tabpanel" id="ws-panel-editor" aria-labelledby="ws-tab-editor">
      <div className="empty">
        <div className="empty-icon">
          <NavIcon name="workspace" size={20} />
        </div>
        <h2>المحرر قريباً</h2>
        <p>تحرير الملفات داخل Kecode يجي في مرحلة لاحقة. الحين تتابع الجلسات وتراجع تغييراتها.</p>
        <span className="badge tone-accent">قيد التطوير</span>
      </div>
    </div>
  );
}

/** شريط بطاقات الجلسات (الجلسات المتوازية): كل جلسة بحالتها وعدد ما ينتظر قرارك */
export function SessionCards(props: { sessions: SessionInfo[]; feeds: Record<string, FeedItem[]>; lost: Record<string, true>; activeId: string | null; titleOf: (s: SessionInfo) => string; onSelect: (id: string) => void }) {
  return (
    <div className="panes-bar" role="list" aria-label="الجلسات">
      {props.sessions.map((s) => {
        const st = sessionStatus(s, !!props.lost[s.id]);
        const pending = pendingCount(props.feeds[s.id]);
        const active = s.id === props.activeId;
        return (
          <button key={s.id} type="button" role="listitem" className={`pane-card ${pending ? "is-attention" : ""}`} aria-current={active ? "true" : undefined} onClick={() => props.onSelect(s.id)}>
            <span className="pane-title">{props.titleOf(s)}</span>
            <span className="pane-meta">
              <span className={`badge tone-${st.kind === "run" ? "accent" : st.kind === "wait" ? "warning" : st.kind === "err" ? "danger" : "neutral"}`}>
                <span className="dot" aria-hidden="true" />
                {st.label}
              </span>
              <span>{engineName(s.engine)}</span>
              <span className={`badge ${s.approvalMode === "protected" ? "tone-success" : "tone-neutral"}`} title="وضع الموافقة">
                {APPROVAL_MODE_LABEL[s.approvalMode ?? "manual"]}
              </span>
              {s.task && <span className="badge tone-accent">مهمة</span>}
              {pending > 0 && <span className="badge tone-warning">تنتظرك: {pending}</span>}
              {s.workspace?.mode === "worktree" && s.workspace.branch && (
                <bdi dir="ltr" className="mono">
                  {s.workspace.branch}
                </bdi>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** المراجعة وGit: لوحة تغييرات الجلسة الحالية، وحفظ ودمج، وpull request، وحذف النسخة */
export function ReviewPage(props: {
  session: SessionInfo | undefined;
  title: string;
  lost: boolean;
  connected: boolean;
  changes?: ChangesInfo;
  send: (cmd: ClientCommand) => void;
  /** «حفظ ودمج»: يفتح نافذة الدمج (في App) */
  onMerge: (s: SessionInfo) => void;
  onPullRequest: () => void;
  onUsage: () => void;
  onDelete: (s: SessionInfo) => void;
  onNavigate: (r: Route) => void;
}) {
  const s = props.session;
  const [askedAt, setAskedAt] = useState(0);
  const worktree = !!s && activeWorktree(s) && !props.lost;
  const sid = s?.id;
  const status = s?.status;
  const refresh = () => {
    if (!sid) return;
    setAskedAt(Date.now());
    props.send({ type: "get-changes", sessionId: sid });
  };
  // نجيب التغييرات لما تنفتح الصفحة، وبعد كل دور ينتهي (تغيّر حالة الجلسة)
  useEffect(() => {
    if (worktree && props.connected) refresh();
  }, [sid, status, worktree, props.connected]); // eslint-disable-line react-hooks/exhaustive-deps
  const loading = askedAt > (props.changes?.at ?? 0);

  if (!s) {
    return (
      <div className="page">
        <PageHead title="المراجعة وGit" sub="راجع تغييرات الجلسة، ثم احفظها وادمجها أو افتح pull request." />
        <div className="empty" role="status">
          <div className="empty-icon">
            <NavIcon name="review" size={20} />
          </div>
          <h2>ما فيه جلسة مفتوحة</h2>
          <p>افتح جلسة من «المشاريع» لتشوف تغييراتها هنا.</p>
          <button type="button" className="btn primary small" onClick={() => props.onNavigate({ page: "projects" })}>
            فتح المشاريع
          </button>
        </div>
      </div>
    );
  }

  const busy = isBusy(s.status);
  const op = workspaceOpLabel(s);
  const lock = op ?? (!props.connected ? OFFLINE_MESSAGE : null);
  const installRunning = !!s.install?.running;
  const prBlock = !props.connected ? "الخادم غير متصل" : prBlockReason(s);
  const mergeBlock = busy ? "أوقف الجلسة أولاً" : installRunning ? "تثبيت الحزم شغّال" : lock;

  return (
    <div className="page">
      <PageHead title="المراجعة وGit" sub={props.title} />
      <div className="review-bar">
        {worktree && (
          <button type="button" className="btn primary merge" disabled={!!mergeBlock} title={mergeBlock ?? "commit في النسخة ثم دمج في الفرع الأصلي"} onClick={() => props.onMerge(s)}>
            <IconMerge size={14} />
            حفظ ودمج
          </button>
        )}
        {s.task && (
          <button
            type="button"
            className="btn small"
            disabled={!props.connected || busy}
            title={`اعتماد مهمة «${s.task.title}» (تصير مكتملة) بدون دمج؛ «حفظ ودمج» يعتمدها كمان`}
            onClick={() => props.send({ type: "task-approve", path: s.workspace.originalDir, taskId: s.task!.id })}
          >
            اعتماد المهمة
          </button>
        )}
        <button type="button" className="btn small" disabled={!!prBlock} title={prBlock ?? "Pull request"} onClick={props.onPullRequest}>
          <IconPullRequest size={14} />
          Pull request
        </button>
        <button type="button" className="btn small" disabled={!props.connected} title={props.connected ? "الاستهلاك" : "الخادم غير متصل"} onClick={props.onUsage}>
          <IconUsage size={14} />
          الاستهلاك
        </button>
        <button type="button" className="btn small danger push" disabled={!!s.workspaceOp} title={s.workspaceOp ? "فيه عملية شغّالة على الجلسة" : "حذف الجلسة ونسختها"} onClick={() => props.onDelete(s)}>
          <IconTrash size={14} />
          حذف النسخة
        </button>
      </div>
      {lock && (
        <p className="notice-bar" role="status">
          {lock}
        </p>
      )}
      {worktree ? (
        <div className="review-wrap">
          <ChangesPanel session={s} changes={props.changes} loading={loading} busy={busy} send={props.send} onRefresh={refresh} />
        </div>
      ) : (
        <div className="empty" role="status">
          <div className="empty-icon">
            <NavIcon name="review" size={20} />
          </div>
          <h2>هذي الجلسة بدون نسخة مستقلة</h2>
          <p>المراجعة والدمج لجلسات النسخة المستقلة (worktree) فقط. جلسات «العمل المباشر» تعدّل المجلد نفسه.</p>
        </div>
      )}
    </div>
  );
}
