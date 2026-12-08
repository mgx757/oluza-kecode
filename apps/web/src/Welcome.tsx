import { useState } from "react";
import { ENGINES, type SessionInfo } from "@kecode/shared";
import { EngineCards, EngineSetupDialog, type EngineSetup } from "./EngineUi";
import { IconChat, IconChip, IconClone, IconFolderPlus, KecodeIcon } from "./icons";
import type { Project } from "./sidebarModel";
import type { EnginesInfo } from "./useServer";
import { composerText as tx } from "./composerLocale";

const SETUP_SEEN_KEY = "kecode:engine-setup-seen";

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
  /** تسجيل دخول المحرّكات من داخل Kecode (نافذة «تجهيز المحركات») */
  setup: EngineSetup;
}) {
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupSeen, setSetupSeen] = useState(() => localStorage.getItem(SETUP_SEEN_KEY) === "1");
  const available = ENGINES.filter((e) => e.available);
  const anyReady = available.some((e) => props.engines?.statuses.find((x) => x.engine === e.id)?.state === "ready");
  // أول تشغيل، أو ما فيه ولا محرّك جاهز: ندعو للتجهيز في أعلى الشاشة
  const invite = props.connected && (!setupSeen || (!!props.engines && !anyReady));
  const openSetup = () => {
    localStorage.setItem(SETUP_SEEN_KEY, "1");
    setSetupSeen(true);
    setSetupOpen(true);
  };
  return (
    <div className="welcome">
      <div className="welcome-in">
        <div className="welcome-hero">
          <KecodeIcon size={96} />
          <h1>
            {tx("أهلاً بك في", "Welcome to")} <bdi className="brand-name">Kecode</bdi>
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
          {invite && (
            <div className="welcome-setup box" role="note">
              <IconChip size={20} />
              <span className="grow">{tx("قبل ما تبدأ، جهّز المحركات: نفحص Claude وCodex وOpenCode ونسجّل دخولها من هنا بضغطة.", "Before you start, set up your engines: we check Claude, Codex and OpenCode and sign you in from here in one click.")}</span>
              <button type="button" className="btn primary" onClick={openSetup}>
                {tx("تجهيز المحركات", "Set up engines")}
              </button>
            </div>
          )}
          {!props.connected && (
            <p className="hint">
              {tx("الخادم غير متصل. شغّله بالأمر", "The server isn't connected. Start it with")} <code dir="ltr">pnpm dev</code> {tx("من مجلد المشروع.", "from the project folder.")}
            </p>
          )}
        </div>

        <section aria-labelledby="eng-h" className="welcome-sec">
          <div className="row">
            <h2 id="eng-h">{tx("المحرّكات", "Engines")}</h2>
            <button type="button" className="btn small push" disabled={!props.connected} onClick={openSetup}>
              <IconChip size={14} />
              {tx("تجهيز المحركات", "Set up engines")}
            </button>
            <button type="button" className="btn small" disabled={props.checking || !props.connected} onClick={props.onRecheck}>
              {props.checking ? tx("جارٍ الفحص…", "Checking…") : tx("إعادة الفحص", "Check again")}
            </button>
          </div>
          <EngineCards engines={props.engines} setup={props.setup} />
        </section>
        {setupOpen && <EngineSetupDialog engines={props.engines} checking={props.checking} setup={props.setup} onRecheck={props.onRecheck} onClose={() => setSetupOpen(false)} />}

      </div>
    </div>
  );
}
