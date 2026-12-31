/**
 * الوكلاء في الإعدادات: كل محرّك صف بحالته، والضغط عليه يفتح نموذجه ومستوى تفكيره وصلاحياته وحسابه.
 * غير الجاهز له زر التثبيت أو الدخول أو التحديث.
 */
import { useState, type ReactNode } from "react";
import { ENGINES, type Engine, type ModelChoice, type SessionInfo } from "@seework/shared";
import type { EnginesInfo } from "../useServer";
import { engineSetupStore, setupActionFor } from "../engineSetupStore";
import { stateLabel } from "../EngineUi";
import { EngineIcon } from "../icons";
import { Ms } from "./Ms";
import { serverText } from "../composerLocale";
import { isActiveSession } from "../sidebarModel";
import { L } from "./strings";
import { AddAgent, type AddAgentProps } from "./AddAgent";
import { AgentSettings } from "./AgentSettings";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const BOV = "border-light-outline-variant dark:border-dark-outline-variant";
const HV = "hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high";
const OK = "rounded-sm bg-success-container px-gutter-sm py-gutter-xs font-label text-label-sm text-on-success-container";

type Filter = "all" | "on" | "off";

export function SwAgents(props: {
  engines: EnginesInfo | null;
  checking: boolean;
  sessions: SessionInfo[];
  lost: Record<string, true>;
  connected: boolean;
  modelsOf: (engine: Engine) => ModelChoice[];
  onRecheck: () => void;
  acpAgents: AddAgentProps["acpAgents"];
  send: AddAgentProps["send"];
  /** الوكيل المفتوحة إعداداته */
  openFor: Engine | null;
  onOpen: (engine: Engine | null) => void;
  accountOf: (engine: Engine) => ReactNode;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [adding, setAdding] = useState(false);
  const { openFor, onOpen: setOpenFor } = props;
  const agents = ENGINES.filter((e) => e.available).map((e) => {
    const st = props.engines?.statuses.find((x) => x.engine === e.id);
    const mine = props.sessions.filter((s) => s.engine === e.id && !props.lost[s.id]).sort((a, b) => b.lastActivity - a.lastActivity);
    const active = mine.filter(isActiveSession).length;
    return { e, st, on: st?.state === "ready", active, total: mine.length, efforts: mine.find((s) => s.effortOptions?.length)?.effortOptions };
  });
  const chosen = agents.find((a) => a.e.id === openFor);
  const count = (f: Filter) => agents.filter((a) => f === "all" || (f === "on") === a.on).length;
  // المتصل أول؛ وداخل كل مجموعة الترتيب المعتاد
  const shown = agents.filter((a) => filter === "all" || (filter === "on") === a.on).sort((a, b) => Number(b.on) - Number(a.on));
  const tab = (f: Filter, label: string) => (
    <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} className={filter === f ? `rounded-sm bg-light-surface-container-high dark:bg-dark-surface-container-high px-gutter-md py-gutter-xs font-label text-label-sm ${TS}` : `rounded-sm px-gutter-md py-gutter-xs font-label text-label-sm ${TV} hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low`}>{label} ({count(f)})</button>
  );

  return (
    <div>
      <div className={`flex flex-wrap items-center justify-between gap-gutter-sm px-gutter-md py-gutter-sm border-b ${BOV}`}>
        <div className="sw-ring-tabs flex flex-wrap items-center gap-gutter-xs" role="tablist" aria-label={L.filterAgents}>
          {tab("all", L.all)}
          {tab("on", L.connected)}
          {tab("off", L.disconnected)}
        </div>
        <div className="flex items-center gap-gutter-xs">
          <button type="button" title={L.checkConnection} aria-label={L.checkConnection} disabled={!props.connected || props.checking} onClick={props.onRecheck} className={`inline-flex size-8 items-center justify-center rounded-lg ${TS} ${HV} disabled:opacity-40`}>
            <Ms n="refresh" className={`text-icon-lg${props.checking ? " animate-spin" : ""}`} />
          </button>
          <button type="button" title={L.addAgent} aria-label={L.addAgent} onClick={() => setAdding(true)} className={`inline-flex size-8 items-center justify-center rounded-lg ${TS} ${HV}`}>
            <Ms n="add" className="text-icon-xl" />
          </button>
        </div>
      </div>
      <ul aria-label={L.availableAgents} className="m-0 p-0 list-none divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
        {shown.map(({ e, st, on, active, total }) => {
          const setup = st ? setupActionFor(st) : null;
          return (
            <li key={e.id} className="flex items-center gap-gutter-xs pe-gutter-sm">
              <button type="button" aria-label={L.settingsFor(e.label)} aria-describedby={`agent-info-${e.id} agent-state-${e.id}`} onClick={() => setOpenFor(e.id)} className={`flex-1 min-w-0 flex items-center gap-gutter-md px-gutter-md py-gutter-sm text-start ${HV}`}>
                <EngineIcon engine={e.id} size={22} />
                <span className="flex-1 min-w-0">
                  <span className={`block font-label text-label-lg ${TS} truncate`}><bdi>{e.label}</bdi></span>
                  <span id={`agent-info-${e.id}`} className={`block font-label text-label-sm ${TV} truncate`}>{on || !st ? <>{L.agentChats(total)}{active > 0 && ` · ${L.runningNow(active)}`}</> : serverText(st.message) ?? stateLabel(st.state)}</span>
                </span>
                {on ? <span id={`agent-state-${e.id}`} className={OK}>{L.connected}</span> : <span id={`agent-state-${e.id}`} className={`shrink-0 rounded-sm bg-light-surface-container dark:bg-dark-surface-container px-gutter-sm py-gutter-xs font-label text-label-sm ${TV}`}>{st ? L.disconnected : L.checking}</span>}
                <Ms n="chevron_left" className={`text-icon-md ms-flip ${TV}`} />
              </button>
              {!on && setup && (
                <button type="button" title={setup.action === "install" ? L.install : setup.action === "login" ? L.signIn : L.update} aria-label={L.runAgent(e.label)} disabled={!props.connected} onClick={() => engineSetupStore.ask({ engine: e.id, label: e.label, ...setup })} className={`inline-flex size-8 shrink-0 items-center justify-center rounded-lg ${TS} ${HV} disabled:opacity-40`}>
                  <Ms n={setup.action === "login" ? "key" : "download"} className="text-icon-lg" />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {adding && <AddAgent engines={props.engines} acpAgents={props.acpAgents} connected={props.connected} send={props.send} onClose={() => setAdding(false)} />}
      {chosen && (
        <AgentSettings
          key={chosen.e.id}
          engine={chosen.e.id}
          account={props.accountOf(chosen.e.id)}
          label={chosen.e.label}
          canPickModel={!!chosen.e.models}
          models={props.modelsOf(chosen.e.id)}
          efforts={chosen.efforts}
          onClose={() => setOpenFor(null)}
        />
      )}
    </div>
  );
}
