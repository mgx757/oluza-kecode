/**
 * الوكلاء (docs/seework-design/stitch/seework_6): المحرّكات وحالتها ببيانات SeeWork الحقيقية.
 * - «متصل» = المحرّك جاهز (فحص المحرّكات).
 * - زر الإعدادات يفتح نموذج الوكيل ومستوى تفكيره وصلاحياته، وغير الجاهز له زر التثبيت أو الدخول أو التحديث.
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
const CARD = `rounded-md border ${BOV} bg-light-surface-container-low dark:bg-dark-surface-container-low`;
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
    <main className="flex-1 min-w-0 overflow-y-auto px-gutter-xl py-gutter-lg bg-light-surface dark:bg-dark-surface">
      <div className="max-w-[1160px] mx-auto space-y-gutter-lg">
        <div className={`flex flex-wrap items-center justify-between gap-gutter-md border-b ${BOV} pb-gutter-sm`}>
          <div className="sw-ring-tabs flex flex-wrap items-center gap-gutter-xs" role="tablist" aria-label={L.filterAgents}>
            {tab("all", L.all)}
            {tab("on", L.connected)}
            {tab("off", L.disconnected)}
          </div>
          <div className="flex items-center gap-gutter-sm">
            <button type="button" title={L.checkConnection} aria-label={L.checkConnection} disabled={!props.connected || props.checking} onClick={props.onRecheck} className={`inline-flex size-11 items-center justify-center rounded-xl border ${BOV} bg-light-surface-container-low dark:bg-dark-surface-container-low ${TS} ${HV} disabled:opacity-40`}>
              <Ms n="refresh" className={`text-[22px]${props.checking ? " animate-spin" : ""}`} />
            </button>
            <button type="button" title={L.addAgent} aria-label={L.addAgent} onClick={() => setAdding(true)} className="inline-flex size-11 items-center justify-center rounded-xl bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90">
              <Ms n="add" className="text-[24px]" />
            </button>
          </div>
        </div>

        <section aria-label={L.availableAgents} className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md">
          {shown.map(({ e, st, on, active, total }) => {
            const setup = st ? setupActionFor(st) : null;
            return (
              <article key={e.id} data-sw-glass="tint" className={`${CARD} p-gutter-md space-y-gutter-sm`}>
                <div className="flex items-center justify-between gap-gutter-sm">
                  <div className="flex items-center gap-gutter-sm min-w-0">
                    <EngineIcon engine={e.id} size={16} />
                    <h2 className={`font-title text-title-md ${TS} truncate`}>{e.label}</h2>
                  </div>
                  {on
                    ? <span className={OK}>{L.connected}</span>
                    : <span title={serverText(st?.message) ?? (st ? stateLabel(st.state) : undefined)} className={`shrink-0 rounded-sm bg-light-surface-container dark:bg-dark-surface-container px-gutter-sm py-gutter-xs font-label text-label-sm ${TV}`}>{st ? L.disconnected : L.checking}</span>}
                </div>
                <div className={`pt-gutter-sm border-t ${BOV} flex items-center justify-between`}>
                  <span className={`font-label text-label-sm ${TV}`}>{L.agentChats(total)}{active > 0 && ` · ${L.runningNow(active)}`}</span>
                  <div className="flex items-center gap-gutter-xs">
                    <button type="button" title={L.agentSettings} aria-label={L.settingsFor(e.label)} onClick={() => setOpenFor(e.id)} className={`inline-flex size-7 items-center justify-center rounded-sm ${TV} ${HV}`}>
                      <Ms n="settings" className="text-[18px]" />
                    </button>
                    {!on && (
                      <button type="button" title={setup ? (setup.action === "install" ? L.install : setup.action === "login" ? L.signIn : L.update) : L.run} aria-label={L.runAgent(e.label)} disabled={!setup || !props.connected} onClick={() => setup && engineSetupStore.ask({ engine: e.id, label: e.label, ...setup })} className={`inline-flex size-7 items-center justify-center rounded-sm text-light-primary dark:text-dark-primary ${HV} disabled:opacity-40`}>
                        <Ms n={setup?.action === "login" ? "key" : "download"} className="text-[18px]" />
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </section>

      </div>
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
    </main>
  );
}
