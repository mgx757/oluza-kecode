import type { SessionInfo } from "@kecode/shared";
import { EngineCards } from "./EngineUi";
import { IconFolder, IconPlus, LogoTile } from "./icons";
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
    <div className="welcome">
      <div className="welcome-in">
        <div className="welcome-hero">
          <LogoTile size={96} label="Oluza" />
          <h1>
            أهلاً بك في <bdi className="brand-name">Kecode</bdi>
          </h1>
          <p>شغّل Claude Code وCodex على مشاريعك. كل تعديل يظهر لك كـ diff، وما يتطبّق إلا بموافقتك.</p>
          <button type="button" className="btn primary large" disabled={!props.connected} onClick={props.onNewSession}>
            <IconPlus size={18} />
            جلسة جديدة
          </button>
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

        {projects.length > 0 && (
          <section aria-labelledby="rec-h" className="welcome-sec">
            <h2 id="rec-h">مشاريع حديثة</h2>
            <ul className="recent">
              {projects.map((p) => (
                <li key={p.key}>
                  <IconFolder size={18} />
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
  );
}
