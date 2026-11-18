import { APPROVAL_MODE_LABEL, type SessionInfo } from "@kecode/shared";
import { EngineCards } from "./EngineUi";
import { IconRetry } from "./icons";
import { WORKSPACE_TABS, type WorkspaceTab } from "./nav";
import { PageHead } from "./PageParts";
import { engineName, sessionStatus } from "./sessionUi";
import type { EnginesInfo, FeedItem } from "./useServer";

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
