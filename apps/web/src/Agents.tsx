import { useEffect, useRef, useState } from "react";
import { ENGINES, type ClientCommand, type Engine, type EngineStatus } from "@kecode/shared";
import { usd } from "./cost";
import { STATE_LABEL } from "./EngineUi";
import { EngineLogo } from "./engineLogos";
import { IconCopy, IconFolder, IconRetry } from "./icons";
import { ItemMenu, KebabButton, useItemMenu } from "./SessionMenu";
import { lsGet, lsSet } from "./sessionUi";
import { ToolBtn } from "./TasksList";
import type { EngineUsageState, EnginesInfo } from "./useServer";
import "./agents.css";

const SEL_KEY = "kecode.agents.sel";
const AGENTS: Engine[] = ["claude-code", "codex", "cursor"];

/** نقطة الحالة: جاهز / يحتاج خطوة / غير مثبّت */
export type Health = "ready" | "warning" | "missing" | "unknown";
export function health(st: EngineStatus | undefined): Health {
  if (!st) return "unknown";
  if (st.state === "ready") return "ready";
  if (st.state === "not-installed") return "missing";
  return "warning";
}
const HEALTH_LABEL: Record<Health, string> = { ready: "جاهز", warning: "يحتاج خطوة", missing: "غير مثبّت", unknown: "جاري الفحص" };
const engineLabel = (e: Engine) => ENGINES.find((x) => x.id === e)?.label ?? e;

/** شريط الوكلاء (240px): Claude وCodex بنقطة حالتهم وCursor «قريباً»، وتحتها ملخص «اليوم»؛ ↑↓ للتنقل */
function AgentsRail(props: { sel: Engine; onSel: (e: Engine) => void; statuses: EngineStatus[]; usage: EngineUsageState | null; checking: boolean; connected: boolean; onRecheck: () => void }) {
  const listRef = useRef<HTMLUListElement>(null);
  const today = (e: Engine) => {
    const d = props.usage?.engines[e]?.days;
    return d?.[d.length - 1];
  };
  const claudeToday = today("claude-code")?.costUsd;
  const onKey = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const n = AGENTS.length;
    const to = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : (i + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
    props.onSel(AGENTS[to]!);
    listRef.current?.querySelectorAll<HTMLElement>(".agp-rail-item")[to]?.focus();
  };
  return (
    <nav className="agp-rail" aria-label="الوكلاء">
      <div className="agp-rail-head">
        <h2 className="agp-rail-h">الوكلاء</h2>
        <ToolBtn label={props.checking ? "جارٍ الفحص…" : "تحقق من الكل"} disabled={props.checking || !props.connected} onClick={props.onRecheck}>
          <span className={props.checking ? "agp-spin" : ""}>
            <IconRetry size={15} />
          </span>
        </ToolBtn>
      </div>
      <ul className="agp-rail-list" role="list" ref={listRef}>
        {AGENTS.map((e, i) => {
          const soon = !ENGINES.find((x) => x.id === e)?.available;
          const st = props.statuses.find((x) => x.engine === e);
          const h = soon ? null : health(st);
          return (
            <li key={e}>
              <button
                type="button"
                className={`agp-rail-item ${soon ? "soon" : ""}`}
                aria-current={props.sel === e ? "true" : undefined}
                aria-disabled={soon || undefined}
                tabIndex={props.sel === e ? 0 : -1}
                onClick={() => props.onSel(e)}
                onKeyDown={(ev) => onKey(ev, i)}
              >
                <EngineLogo engine={e} size={18} />
                <span className="agp-rail-name">{engineLabel(e)}</span>
                {soon ? (
                  <span className="agp-soon">قريباً</span>
                ) : (
                  <span className={`agp-dot ${h}`} role="img" aria-label={st ? STATE_LABEL[st.state] : HEALTH_LABEL[h!]} title={st ? STATE_LABEL[st.state] : HEALTH_LABEL[h!]} />
                )}
              </button>
            </li>
          );
        })}
      </ul>
      <section className="agp-today" aria-labelledby="agp-today-h">
        <h3 id="agp-today-h" className="agp-rail-title">
          اليوم
        </h3>
        <dl>
          <div>
            <dt>Claude</dt>
            <dd dir="ltr">{claudeToday !== undefined ? usd(claudeToday) : props.usage ? usd(0) : "—"}</dd>
          </div>
          <div>
            <dt>Codex</dt>
            <dd>ضمن اشتراكك</dd>
          </div>
        </dl>
      </section>
    </nav>
  );
}

/** رأس التفاصيل (56px): الأيقونة والاسم، وشارة الحالة، والإصدار؛ ↻ وقائمة ⋮ */
function AgentHead(props: { engine: Engine; st: EngineStatus | undefined; checking: boolean; connected: boolean; onRecheck: () => void; send: (c: ClientCommand) => boolean | void }) {
  const menu = useItemMenu();
  const { st } = props;
  const h = health(st);
  const copyPath = () => st?.path && void navigator.clipboard.writeText(st.path).catch(() => {});
  return (
    <header className="agp-head">
      <EngineLogo engine={props.engine} size={28} />
      <h1 className="agp-head-name">{engineLabel(props.engine)}</h1>
      <span className={`agp-pill ${h}`}>{st ? STATE_LABEL[st.state] : HEALTH_LABEL[h]}</span>
      {st?.version && (
        <span className="agp-version mono" dir="ltr">
          v{st.version.replace(/^v/i, "")}
        </span>
      )}
      <div className="tk-head-tools agp-head-tools" role="toolbar" aria-label={`أدوات ${engineLabel(props.engine)}`}>
        <ToolBtn label="إعادة الفحص" title="إعادة فحص المحرّكات" disabled={props.checking || !props.connected} onClick={props.onRecheck}>
          <span className={props.checking ? "agp-spin" : ""}>
            <IconRetry size={16} />
          </span>
        </ToolBtn>
        <span className="rv-kebab agp-kebab">
          <KebabButton menu={menu} label={`خيارات ${engineLabel(props.engine)}`} />
        </span>
        <ItemMenu
          menu={menu}
          label={`خيارات ${engineLabel(props.engine)}`}
          actions={
            st?.path
              ? [
                  { id: "folder", label: "فتح مجلد البرنامج", icon: <IconFolder size={15} />, onSelect: () => props.send({ type: "engine-open-folder", engine: props.engine }) },
                  { id: "copy", label: "نسخ المسار", icon: <IconCopy size={15} />, onSelect: copyPath },
                ]
              : [{ id: "none", label: "المسار غير معروف (أعد الفحص)", icon: <IconRetry size={15} />, onSelect: props.onRecheck }]
          }
        />
      </div>
    </header>
  );
}

export interface AgentsPageProps {
  engines: EnginesInfo | null;
  checking: boolean;
  connected: boolean;
  onRecheck: () => void;
  send: (c: ClientCommand) => boolean | void;
  usage: EngineUsageState | null;
}

/** الوكلاء: شريط (240px) · تفاصيل الوكيل المختار (حد 920px، أقسام تتمرّر) */
export function AgentsPage(props: AgentsPageProps) {
  const [sel, setSelState] = useState<Engine>(() => (AGENTS.includes(lsGet(SEL_KEY) as Engine) ? (lsGet(SEL_KEY) as Engine) : "claude-code"));
  const setSel = (e: Engine) => {
    setSelState(e);
    lsSet(SEL_KEY, e);
  };
  const { send, connected } = props;
  useEffect(() => {
    if (connected) send({ type: "engine-usage-get", days: 7 });
  }, [connected, send]);
  const statuses = props.engines?.statuses ?? [];
  const st = statuses.find((x) => x.engine === sel);
  const soon = !ENGINES.find((x) => x.id === sel)?.available;

  return (
    <div className="agp-page">
      <AgentsRail sel={sel} onSel={setSel} statuses={statuses} usage={props.usage} checking={props.checking} connected={connected} onRecheck={props.onRecheck} />
      <section className="agp-main" aria-label={engineLabel(sel)}>
        <div className="agp-col">
          {!connected && (
            <div className="banner tone-danger" role="alert">
              <div>
                <strong>الخادم غير متصل.</strong> شغّله بالأمر <code dir="ltr">pnpm dev</code> من مجلد المشروع ثم أعد الفحص.
              </div>
            </div>
          )}
          {soon ? (
            <div className="agp-card agp-soon-card" role="status">
              <EngineLogo engine={sel} size={32} />
              <h2>{engineLabel(sel)} — قريباً</h2>
              <p className="muted">دعم {engineLabel(sel)} جاي في إصدار قادم. لين ذاك الوقت، استخدم Claude أو Codex.</p>
            </div>
          ) : (
            <>
              <AgentHead engine={sel} st={st} checking={props.checking} connected={connected} onRecheck={props.onRecheck} send={send} />
              <div className="agp-sections" />
            </>
          )}
        </div>
      </section>
    </div>
  );
}
