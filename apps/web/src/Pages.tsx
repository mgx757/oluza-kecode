import { EngineCards } from "./EngineUi";
import { IconRetry } from "./icons";
import { WORKSPACE_TABS, type WorkspaceTab } from "./nav";
import { PageHead } from "./PageParts";
import type { EnginesInfo } from "./useServer";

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
