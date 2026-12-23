/**
 * الوكلاء (docs/seework-design/stitch/seework_6): المحرّكات وحالتها ببيانات Kecode الحقيقية.
 * - «متصل» = المحرّك جاهز (فحص المحرّكات)، والنموذج آخر نموذج اخترته له، ومستوى التفكير من آخر جلسة له.
 * - زر التشغيل (⏻) يفتح تأكيد التثبيت أو الدخول أو التحديث نفسه حق الإعدادات، وزر الطرفية يبدأ محادثة سريعة بالوكيل.
 * - سياسة الصلاحيات تنحسب من الوضع الافتراضي للجلسات الجديدة.
 */
import { useState } from "react";
import { APPROVAL_MODES, DEFAULT_MODEL, ENGINES, type ApprovalMode, type Engine, type SessionInfo } from "@kecode/shared";
import type { EnginesInfo, EngineStatsData } from "../useServer";
import { engineSetupStore, setupActionFor } from "../engineSetupStore";
import { stateLabel } from "../EngineUi";
import { effortLabel } from "../EffortSelector";
import { swModeLabel } from "../ApprovalModeUi";
import { lastModel } from "../models";
import { EngineIcon } from "../icons";
import { Ms } from "./Ms";
import { serverText } from "../composerLocale";
import { isActiveSession } from "../sidebarModel";
import { L } from "./strings";
import { EngineResults } from "./EngineResults";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const BOV = "border-light-outline-variant dark:border-dark-outline-variant";
const CARD = `rounded-md border ${BOV} bg-light-surface-container-low dark:bg-dark-surface-container-low`;
const HV = "hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high";
const OK = "rounded-sm bg-success-container px-gutter-sm py-gutter-xs font-label text-label-sm text-on-success-container";
const ASK = "rounded-sm bg-warning-container px-gutter-sm py-gutter-xs font-label text-label-sm text-on-warning-container";

type Filter = "all" | "on" | "off";

/** وش يصير مع كل نوع عمل في وضع الموافقة (نفس وصف الأوضاع في Kecode) */
function policy(mode: ApprovalMode): Array<{ label: string; auto: boolean }> {
  return [
    { get label() { return L.permRead; }, auto: true },
    { get label() { return L.permEdit; }, auto: mode !== "ask" },
    { get label() { return L.permRun; }, auto: mode === "full" },
    { get label() { return L.permPush; }, auto: false },
  ];
}

export function SwAgents(props: {
  engines: EnginesInfo | null;
  checking: boolean;
  sessions: SessionInfo[];
  lost: Record<string, true>;
  connected: boolean;
  stats: EngineStatsData | null;
  onStats: (days: number) => void;
  defaultMode: ApprovalMode;
  onRecheck: () => void;
  onAddAgent: () => void;
  onSettings: () => void;
  onQuickChat: (engine: Engine) => void;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const agents = ENGINES.filter((e) => e.available).map((e) => {
    const st = props.engines?.statuses.find((x) => x.engine === e.id);
    const mine = props.sessions.filter((s) => s.engine === e.id && !props.lost[s.id]).sort((a, b) => b.lastActivity - a.lastActivity);
    const active = mine.filter(isActiveSession).length;
    return { e, st, on: st?.state === "ready", active, total: mine.length, effort: mine.find((s) => s.effort !== undefined)?.effort };
  });
  const count = (f: Filter) => agents.filter((a) => f === "all" || (f === "on") === a.on).length;
  const shown = agents.filter((a) => filter === "all" || (filter === "on") === a.on);
  const tab = (f: Filter, label: string) => (
    <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} className={filter === f ? `rounded-sm bg-light-surface-container-high dark:bg-dark-surface-container-high px-gutter-md py-gutter-xs font-label text-label-sm ${TS}` : `rounded-sm px-gutter-md py-gutter-xs font-label text-label-sm ${TV} hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low`}>{label} ({count(f)})</button>
  );
  const modeLabel = swModeLabel(props.defaultMode);

  return (
    <main className="flex-1 min-w-0 overflow-y-auto px-gutter-xl py-gutter-lg bg-light-surface dark:bg-dark-surface">
      <div className="max-w-6xl mx-auto space-y-gutter-lg">
        <div className={`flex flex-wrap items-center justify-between gap-gutter-md border-b ${BOV} pb-gutter-sm`}>
          <div className="flex flex-wrap items-center gap-gutter-xs" role="tablist" aria-label={L.filterAgents}>
            {tab("all", L.all)}
            {tab("on", L.connected)}
            {tab("off", L.disconnected)}
          </div>
          <div className="flex items-center gap-gutter-xs">
            <button type="button" title={L.checkConnection} aria-label={L.checkConnection} disabled={!props.connected || props.checking} onClick={props.onRecheck} className={`inline-flex size-8 items-center justify-center rounded ${TV} ${HV} hover:text-light-on-surface dark:hover:text-dark-on-surface disabled:opacity-40`}>
              <Ms n="refresh" className={`text-[16px]${props.checking ? " animate-spin" : ""}`} />
            </button>
            <button type="button" title={L.addAgent} aria-label={L.addAgent} onClick={props.onAddAgent} className={`inline-flex size-8 items-center justify-center rounded text-light-primary dark:text-dark-primary ${HV}`}>
              <Ms n="add" className="text-[16px]" />
            </button>
          </div>
        </div>

        <section aria-label={L.availableAgents} className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md">
          {shown.map(({ e, st, on, active, total, effort }) => {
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
                <div className={`space-y-gutter-xs font-body text-body-sm ${TV}`}>
                  <div className="flex justify-between gap-gutter-sm"><span>{L.model}</span>{e.models && lastModel(e.id) !== DEFAULT_MODEL ? <span dir="ltr" className={`font-mono text-mono-sm ${TS} truncate`}>{lastModel(e.id)}</span> : <span className={TS}>{L.defaultValue}</span>}</div>
                  <div className="flex justify-between gap-gutter-sm"><span>{L.thinkingLevel}</span><span className={TS}>{effort !== undefined ? effortLabel(effort) : ""}</span></div>
                  <div className="flex justify-between gap-gutter-sm"><span>{L.permissions}</span><span className={TS}>{modeLabel}</span></div>
                </div>
                <div className={`pt-gutter-sm border-t ${BOV} flex items-center justify-between`}>
                  <span className={`font-label text-label-sm ${TV}`}>{active ? L.activeSessions(active) : L.agentSessions(total)}</span>
                  <div className="flex items-center gap-gutter-xs">
                    <button type="button" title={L.agentSettings} aria-label={L.settingsFor(e.label)} onClick={props.onSettings} className={`inline-flex size-7 items-center justify-center rounded-sm ${TV} ${HV}`}>
                      <Ms n="tune" className="text-[15px]" />
                    </button>
                    {on ? (
                      <button type="button" title={L.quickChatWith(e.label)} aria-label={L.quickChatWith(e.label)} disabled={!props.connected} onClick={() => props.onQuickChat(e.id)} className={`inline-flex size-7 items-center justify-center rounded-sm ${TV} ${HV} disabled:opacity-40`}>
                        <Ms n="terminal" className="text-[15px]" />
                      </button>
                    ) : (
                      <button type="button" title={setup ? (setup.action === "install" ? L.install : setup.action === "login" ? L.signIn : L.update) : L.run} aria-label={L.runAgent(e.label)} disabled={!setup || !props.connected} onClick={() => setup && engineSetupStore.ask({ engine: e.id, label: e.label, ...setup })} className={`inline-flex size-7 items-center justify-center rounded-sm text-light-primary dark:text-dark-primary ${HV} disabled:opacity-40`}>
                        <Ms n="power_settings_new" className="text-[15px]" />
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </section>

        <EngineResults stats={props.stats} connected={props.connected} onLoad={props.onStats} />

        <section aria-label={L.defaultPolicy} data-sw-glass="panel" className={CARD} title={APPROVAL_MODES.find((m) => m.id === props.defaultMode)?.hint}>
          <div className={`px-gutter-md py-gutter-sm border-b ${BOV}`}>
            <h2 className={`font-title text-title-md ${TS}`}>{L.defaultPolicy}</h2>
          </div>
          <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant font-body text-body-sm">
            {policy(props.defaultMode).map((p) => (
              <div key={p.label} className="px-gutter-md py-gutter-sm flex items-center justify-between">
                <span className={TS}>{p.label}</span>
                <span className={p.auto ? OK : ASK}>{p.auto ? L.auto : L.asksFirst}</span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}
