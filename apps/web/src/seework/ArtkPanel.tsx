/**
 * القائمة اليسار جنب المحادثة (الرئيسية، البيئة، المتصفح، الملفات، التغييرات…)، واحدة للتصاميم الثلاثة.
 * كل هيكل يعطي شكل اللوح بس (look)، والتبويبات والصفحات والعرض المحفوظ من هنا.
 */
import { useEffect, useState, type ReactNode } from "react";
import type { SessionInfo } from "@seework/shared";
import { DragBar } from "../DragBar";
import { PanelHome, PanelTabs, pagesFor, useSidePanel } from "../SidePanel";
import { PanelPageContext, sidePanelStore, type PanelPage } from "../sidePanelStore";
import { useBrowserView } from "../BrowserPanel";
import { browserStore } from "../browserStore";
import { composerText as tx } from "../composerLocale";
import { isRemoteMode } from "../deviceAuth";
import { InspectorSlot } from "./inspectorSlot";
import { ArtkUi } from "./design";
import { L } from "./strings";
import type { ShellProps } from "./Shell";

/** صفحات تحتاج عرض أكبر، ولها عرض محفوظ لحالها */
const WIDE_PAGES: readonly string[] = ["browser", "device", "files", "diff"];

/** حالة القائمة اليسار: مفتوحة أو لا، والصفحة المختارة، ومكان رسمها */
export function useArtkPanel(props: ShellProps) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const active = props.sessions.find((s) => s.id === props.activeId);
  const onChat = props.page === "chat";
  const tools = props.chatTools;
  const open = onChat && !!tools?.changes && !!active;
  const panel = useSidePanel();
  const pages = active ? pagesFor(active, isRemoteMode()) : [];
  const page: "home" | PanelPage = panel.active !== "home" && pages.includes(panel.active) ? panel.active : "home";
  const showPage = (p: PanelPage) => {
    sidePanelStore.open(p);
    if (!tools?.changes) tools?.onChanges();
  };
  // طلب يفتح المتصفح (رابط في المحادثة، أو الوكيل بدأ يستخدمه): صفحته في القائمة اليسار
  const wantsBrowser = useBrowserView(active?.id).open;
  useEffect(() => {
    // في صفحة ثانية الطلب يبقى لين يرجع للمحادثة
    if (!wantsBrowser || !active || !onChat) return;
    browserStore.patch(active.id, { open: false });
    showPage(page === "device" ? "device" : "browser");
  }, [wantsBrowser, onChat, active?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return { active, onChat, open, page, pages, slot, setSlot, close: () => tools?.onChanges() };
}
export type ArtkPanelState = ReturnType<typeof useArtkPanel>;

/** محتوى الهيكل: المحادثة تعرف الصفحة المفتوحة وترسمها في مكانها */
export function ArtkPanelScope({ panel, children }: { panel: ArtkPanelState; children: ReactNode }) {
  return (
    <ArtkUi.Provider value={true}>
      <PanelPageContext.Provider value={panel.page}>
        <InspectorSlot.Provider value={panel.open ? panel.slot : null}>{children}</InspectorSlot.Provider>
      </PanelPageContext.Provider>
    </ArtkUi.Provider>
  );
}

/** الفاصل اللي ينسحب والقائمة بعده؛ ما يطلعون إلا في المحادثة */
export function ArtkPanelDock({ panel, look }: { panel: ArtkPanelState; look: string }) {
  if (!panel.open) return null;
  const size = WIDE_PAGES.includes(panel.page) ? "wide" : "size";
  return (
    <>
      {/* key: كل مقاس له عرضه المحفوظ، وDragBar يقراه أول ما ينرسم */}
      <DragBar key={size} name={`panel-${size}`} axis="x" of="next" min={260} rest={680} label={tx("اسحب لتغيير العرض، وانقر نقرتين لإعادته", "Drag to change the width, double-click to reset")} />
      <ArtkInspector page={panel.page} pages={panel.pages} onClose={panel.close} slotRef={panel.setSlot} look={look} />
    </>
  );
}

/** القائمة نفسها: تبويباتها، والرئيسية، والصفحة المفتوحة (المحادثة ترسمها في slot) */
export function ArtkInspector(props: { page: "home" | PanelPage; pages: PanelPage[]; onClose: () => void; slotRef: (el: HTMLElement | null) => void; look: string }) {
  const wide = WIDE_PAGES.includes(props.page);
  return (
    <aside aria-label={L.environmentPanel} data-artk-panel="" data-sw-glass="tree" className={`min-w-[260px] flex flex-col overflow-hidden ${props.look}`} style={{ flex: wide ? "var(--panel-wide, 0 1 460px)" : "var(--panel-size, 0 1 300px)" }}>
      <PanelTabs page={props.page} pages={props.pages} onClose={props.onClose} />
      {props.page === "home" ? <div className="flex-1 min-h-0 overflow-y-auto"><PanelHome pages={props.pages} /></div>
        : <div key={props.page} ref={props.slotRef} data-panel-page={props.page} className={props.page === "env" ? "env-live flex-1 min-h-0 overflow-y-auto p-gutter-sm" : "flex-1 min-h-0 flex flex-col"} />}
    </aside>
  );
}

/** المحادثة المفتوحة، لعنوان الشريط */
export const activeTitle = (props: ShellProps, active: SessionInfo | undefined) => (active && props.page === "chat" ? props.titleOf(active) : null);
