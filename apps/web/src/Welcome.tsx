import type { SessionInfo } from "@kecode/shared";
import { EngineCards } from "./EngineUi";
import { IconChat, IconClone, IconFolderPlus, KecodeIcon } from "./icons";
import type { Project } from "./sidebarModel";
import type { EnginesInfo } from "./useServer";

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
          <KecodeIcon size={96} />
          <h1>
            أهلاً بك في <bdi className="brand-name">Kecode</bdi>
          </h1>
          <p>مساحة واحدة لأفكارك ومشاريعك، يعمل فيها وكلاء الذكاء الاصطناعي معك خطوة بخطوة.</p>
          <div className="welcome-actions">
            <button type="button" className="btn primary large" disabled={!props.connected} onClick={props.onQuickChat} title="تبدأ فوراً بلا مجلد مشروع">
              <IconChat size={18} />
              محادثة سريعة
            </button>
            <button type="button" className="btn large" disabled={!props.connected} onClick={props.onPickFolder}>
              <IconFolderPlus size={18} />
              فتح مجلد آخر…
            </button>
            {props.onClone && (
              <button type="button" className="btn large" disabled={!props.connected} onClick={props.onClone}>
                <IconClone size={18} />
                استنساخ من Git…
              </button>
            )}
          </div>
          {!props.connected && (
            <p className="hint">
              الخادم غير متصل. شغّله بالأمر <code dir="ltr">pnpm dev</code> من مجلد المشروع.
            </p>
          )}
        </div>

        <section aria-labelledby="eng-h" className="welcome-sec">
          <div className="row">
            <h2 id="eng-h">المحرّكات</h2>
            <button type="button" className="btn small push" disabled={props.checking || !props.connected} onClick={props.onRecheck}>
              {props.checking ? "جارٍ الفحص…" : "إعادة الفحص"}
            </button>
          </div>
          <EngineCards engines={props.engines} />
        </section>

      </div>
    </div>
  );
}
