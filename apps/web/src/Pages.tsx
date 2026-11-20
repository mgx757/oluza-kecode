import { EngineCards } from "./EngineUi";
import { IconRetry } from "./icons";
import { WORKSPACE_TABS, type WorkspaceTab } from "./nav";
import { TopbarTabs } from "./shell/TopbarTabs";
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

/** مساحة العمل: التبويبان (الجلسات المتوازية، المحرر) في خانة الشريط العلوي */
export function WorkspaceTabs(props: { tab: WorkspaceTab; onTab: (t: WorkspaceTab) => void }) {
  return <TopbarTabs label="مساحة العمل" active={props.tab} onChange={props.onTab} tabs={WORKSPACE_TABS.map((t) => ({ id: t.id, label: t.label, domId: `ws-tab-${t.id}`, controls: `ws-panel-${t.id}` }))} />;
}
