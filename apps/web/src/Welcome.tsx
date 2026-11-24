import type { SessionInfo } from "@seework/shared";
import { EngineStrip } from "./EngineUi";
import { IconChevronStart, IconFolder, IconPlus, IconRetry, SeeWorkIcon } from "./icons";
import { groupProjects, type Project } from "./sidebarModel";
import type { EnginesInfo } from "./useServer";

const RECENT = 6;

function sessionsWord(n: number) {
  return n === 1 ? "جلسة وحدة" : n === 2 ? "جلستين" : `${n} جلسات`;
}

/** شاشة الترحيب: تظهر لما ما فيه جلسة مفتوحة */
export function Welcome(props: {
  sessions: SessionInfo[];
  engines: EnginesInfo | null;
  checking: boolean;
  connected: boolean;
  onNewSession: () => void;
  onRecheck: () => void;
  onOpenProject: (p: Project) => void;
}) {
  const projects = groupProjects(props.sessions).slice(0, RECENT);
  return (
    <div className="welcome-wrap">
      {/* خلفية زخرفية: شفق ألوان المحرّكات */}
      <div className="welcome-bg" aria-hidden="true" />
      <div className="welcome">
      <div className="welcome-in">
        <div className="welcome-hero">
          <SeeWorkIcon size={84} />
          <h1>
            أهلاً بك في <bdi className="brand-name">SeeWork</bdi>
          </h1>
          <p>يشغّل Claude وCodex على مشاريعك داخل نسخة معزولة، ويعرض لك كل تعديل لتوافق عليه، ثم تدمجه أو تفتح pull request.</p>
          <button type="button" className="btn-new" disabled={!props.connected} onClick={props.onNewSession}>
            <span className="btn-new-ico">
              <IconPlus size={14} />
            </span>
            <span>جلسة جديدة</span>
            <IconChevronStart size={16} />
          </button>
          {!props.connected && (
            <p className="hint">
              الخادم غير متصل. شغّله بالأمر <code dir="ltr">pnpm dev</code> من مجلد المشروع.
            </p>
          )}
        </div>

        <EngineStrip engines={props.engines}>
          <button
            type="button"
            className={`icon-btn small recheck ${props.checking ? "spinning" : ""}`}
            aria-label={props.checking ? "جارٍ الفحص" : "إعادة الفحص"}
            title="إعادة الفحص"
            disabled={props.checking || !props.connected}
            onClick={props.onRecheck}
          >
            <IconRetry size={16} />
          </button>
        </EngineStrip>

        {projects.length > 0 && (
          <section aria-labelledby="rec-h" className="welcome-sec">
            <h2 id="rec-h">مشاريع حديثة</h2>
            <ul className="recent">
              {projects.map((p) => (
                <li key={p.key}>
                  <IconFolder size={16} />
                  <span className="recent-name">
                    <bdi dir="ltr" className="mono">
                      {p.name}
                    </bdi>
                    <bdi dir="ltr" className="mono muted small-text">
                      {p.dir}
                    </bdi>
                  </span>
                  <span className="muted">{sessionsWord(p.sessions.length)}</span>
                  <button type="button" className="btn small" aria-label={`فتح ${p.name}`} onClick={() => props.onOpenProject(p)}>
                    فتح
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      </div>
    </div>
  );
}
