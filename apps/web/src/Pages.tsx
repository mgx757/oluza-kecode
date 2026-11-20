import { WORKSPACE_TABS, type WorkspaceTab } from "./nav";
import { TopbarTabs } from "./shell/TopbarTabs";

/** مساحة العمل: التبويبان (الجلسات، المحرر) في خانة الشريط العلوي */
export function WorkspaceTabs(props: { tab: WorkspaceTab; onTab: (t: WorkspaceTab) => void }) {
  return <TopbarTabs label="مساحة العمل" active={props.tab} onChange={props.onTab} tabs={WORKSPACE_TABS.map((t) => ({ id: t.id, label: t.label, domId: `ws-tab-${t.id}`, controls: `ws-panel-${t.id}` }))} />;
}
