import type { SessionInfo } from "@seework/shared";
import { EngineCards } from "./EngineUi";
import { IconChat, IconClone, IconFolderPlus, SeeWorkIcon } from "./icons";
import type { Project } from "./sidebarModel";
import type { EnginesInfo } from "./useServer";
import { composerText as tx } from "./composerLocale";

/** شاشة الترحيب: تظهر لما ما فيه جلسة مفتوحة */
export function Welcome(props: {
  sessions: SessionInfo[];
  engines: EnginesInfo | null;
  checking: boolean;
  connected: boolean;
  /** «فتح مجلد آخر…» */
  onPickFolder: () => void;
  /** «استنساخ من Git…» */
  onClone?: () => void;
  onQuickChat: () => void;
  onRecheck: () => void;
  onOpenProject: (p: Project) => void;
}) {
  return (
    <div className="welcome">
      <div className="welcome-in">
        <div className="welcome-hero">
          <SeeWorkIcon size={96} />
          <h1>
            {tx("أهلاً بك في", "Welcome to")} <bdi className="brand-name">SeeWork</bdi>
          </h1>
          <p>{tx("مساحة واحدة لأفكارك ومشاريعك، يعمل فيها وكلاء الذكاء الاصطناعي معك خطوة بخطوة.", "One space for your ideas and projects, where AI agents work with you step by step.")}</p>
          <div className="welcome-actions">
            <button type="button" className="btn primary large" disabled={!props.connected} onClick={props.onQuickChat} title={tx("تبدأ فوراً بلا مجلد مشروع", "Start right away, no project folder")}>
              <IconChat size={18} />
              {tx("محادثة سريعة", "Quick chat")}
            </button>
            <button type="button" className="btn large" disabled={!props.connected} onClick={props.onPickFolder}>
              <IconFolderPlus size={18} />
              {tx("فتح مجلد آخر…", "Open another folder…")}
            </button>
            {props.onClone && (
              <button type="button" className="btn large" disabled={!props.connected} onClick={props.onClone}>
                <IconClone size={18} />
                {tx("استنساخ من Git…", "Clone from Git…")}
              </button>
            )}
          </div>
          {!props.connected && (
            <p className="hint">
              {tx("الخادم غير متصل. شغّله بالأمر", "The server isn't connected. Start it with")} <code dir="ltr">pnpm dev</code> {tx("من مجلد المشروع.", "from the project folder.")}
            </p>
          )}
        </div>

        <section aria-labelledby="eng-h" className="welcome-sec">
          <div className="row">
            <h2 id="eng-h">{tx("المحرّكات", "Engines")}</h2>
            <button type="button" className="btn small push" disabled={props.checking || !props.connected} onClick={props.onRecheck}>
              {props.checking ? tx("جارٍ الفحص…", "Checking…") : tx("إعادة الفحص", "Check again")}
            </button>
          </div>
          <EngineCards engines={props.engines} />
        </section>

      </div>
    </div>
  );
}
