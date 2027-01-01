/**
 * الإعدادات (docs/seework-design/stitch/seework_7): أقسام على اليمين وبطاقات الإعدادات على اليسار.
 * - «عام والمظهر» صفوف التصميم نفسها (اللغة، المظهر، شكل الواجهة) ببيانات SeeWork.
 * - باقي إعدادات SeeWork (المحرّكات، الوكلاء المضافة، الموافقات، المجلدات الموثوقة، الوصول عن بعد، التحديثات، التكلفة)
 *   ما لها شاشة في التصميم: تنعرض داخل بطاقات التصميم بنفس مكوّناتها عشان ما تضيع أي ميزة.
 * - «حساب GitHub» في التصميم: SeeWork ما يسجّل دخول GitHub، فالبطاقة تعرض حالة git الحقيقية.
 * - حالة المحرّكات وحساب Claude ومفتاح OpenCode في صفحة الوكلاء (AgentSettings).
 * - أوامر فتح قسم (openSettings("set-remote")…) تلقى نفس المعرّفات هنا.
 */
import { useState, type ReactNode } from "react";
import type { ClientCommand, Engine, SessionInfo, TrustEntry, UpdateInfo, Preferences } from "@seework/shared";
import { isRemoteMode } from "../deviceAuth";
import { PhonePushSection } from "../PhonePush";
import { EngineChoiceSection } from "../AutoEngine";
import { AutoCompactSection, AgentProjectsSection, LargeReadsSection, AlertsSection, ClaudeExtrasSection, DelegationSection, ParallelSection, TotalCost, TrustSection } from "../Settings";
import { OutputStyleSection } from "../OutputStyle";
import { RemoteSection } from "../RemoteAccess";
import { AcpAgentsSection, type AcpAgentsState } from "../AcpAgents";
import { ProvidersSection, type ProvidersState } from "../Providers";
import { activeLang, selectLang } from "../locale";
import type { AlertSettings } from "../alerts";
import type { Theme } from "../theme";
import type { EnginesInfo } from "../useServer";
import { VoiceSection } from "../VoiceButton";
import { StartupSection } from "../StartupSection";
import { Ms } from "./Ms";
import { serverText } from "../composerLocale";
import { AuditLog } from "./AuditLog";
import type { AuditLogData } from "../useServer";
import { L } from "./strings";
import { useMobile } from "../mobile";
import { useGlass } from "./glass";
import { setBotPref, useBotPrefs } from "../assistant/prefs";
import { DEFAULT_DESIGN, DESIGN_NAMES, type Design, DESIGNS } from "./design";
import { hasPalettes } from "./palettes";
import { ShortcutsPanel } from "./ShortcutsPanel";
import { PaletteSwatches } from "./PaletteRow";
import { CornersSlider } from "./CornersSlider";
import { DefaultPolicy } from "./DefaultPolicy";
import { defaultApprovalMode } from "../approvalMode";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const BOV = "border-light-outline-variant dark:border-dark-outline-variant";
const CARD = `rounded-md border ${BOV} bg-light-surface-container-low dark:bg-dark-surface-container-low`;
const DIVIDE = "divide-y divide-light-outline-variant dark:divide-dark-outline-variant";
const SELECT = `h-8 rounded-sm border ${BOV} bg-light-surface-container dark:bg-dark-surface-container px-gutter-sm font-label text-label-sm ${TS} focus:outline-none`;

const CATEGORIES = [
  { id: "sw-set-general", get label() { return L.generalAndTheme; } },
  { id: "sw-set-agents", get label() { return L.agents; } },
  { id: "sw-set-providers", get label() { return L.providers; } },
  { id: "sw-set-behavior", get label() { return L.agentBehavior; } },
  { id: "sw-set-security", get label() { return L.securityAndPermissions; } },
  { id: "sw-set-remote", get label() { return L.remoteAccess; } },
  { id: "sw-set-git", get label() { return L.githubAccount; } },
  { id: "sw-set-shortcuts", get label() { return L.shortcuts; } },
  { id: "sw-set-cost", get label() { return L.cost; } },
] as const;

export function SwSettings(props: {
  sessions: SessionInfo[];
  engines: EnginesInfo | null;
  checking: boolean;
  theme: Theme;
  onTheme: (t: Theme) => void;
  design?: Design;
  onDesign?: (d: Design) => void;
  alerts: AlertSettings;
  onAlerts: (a: AlertSettings) => void;
  onRecheck: () => void;
  connected: boolean;
  send: (cmd: ClientCommand) => boolean;
  trustList: { entries: TrustEntry[]; error?: string } | null;
  acpAgents?: AcpAgentsState | null;
  providers?: ProvidersState | null;
  updates?: UpdateInfo | null;
  preferences?: Preferences | null;
  readyEngines?: Engine[];
  auditLog?: AuditLogData | null;
  /** قائمة الوكلاء وإعدادات كل واحد (AgentsPage) */
  agents: ReactNode;
}) {
  const [current, setCurrent] = useState<string>(CATEGORIES[0].id);
  const [glass, setGlass] = useGlass();
  const bot = useBotPrefs();
  // زوايا الجوال ثابتة (seework.css)، فالشريط ما له أثر هناك
  const mobile = useMobile();
  const lang = activeLang();
  const git = props.engines?.git;
  const go = (id: string) => {
    setCurrent(id);
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <main data-sw-settings="" className="relative flex-1 min-w-0 overflow-y-auto px-gutter-xl py-gutter-lg bg-light-surface dark:bg-dark-surface">
      <div className="max-w-[1160px] mx-auto grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg">
        <aside aria-label={L.settingsSections} className="lg:col-span-3 space-y-gutter-xs lg:sticky lg:top-0 self-start">
          {CATEGORIES.filter((c) => (c.id !== "sw-set-remote" && c.id !== "sw-set-providers") || !isRemoteMode()).map((c) => (
            <button key={c.id} type="button" aria-current={current === c.id || undefined} onClick={() => go(c.id)} className={current === c.id ? `w-full px-gutter-md py-gutter-sm rounded-sm bg-light-surface-container-low dark:bg-dark-surface-container-low border ${BOV} text-start font-label text-label-lg ${TS}` : `w-full px-gutter-md py-gutter-sm rounded-sm border border-transparent text-start font-label text-label-lg ${TV} hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low`}>{c.label}</button>
          ))}
        </aside>

        <div className="lg:col-span-9 space-y-gutter-md">
          <Panel id="sw-set-general" title={L.generalAndTheme}>
            <div className={DIVIDE}>
              <Row title={L.interfaceLanguage}>
                <select aria-label={L.interfaceLanguage} value={lang} onChange={(e) => selectLang(e.target.value as "ar" | "en")} className={SELECT}>
                  <option value="ar">{L.arabicOption}</option>
                  <option value="en">English</option>
                </select>
              </Row>
              <Row title={L.defaultTheme}>
                <div role="group" aria-label={L.defaultTheme} className={`inline-flex items-center gap-0.5 rounded-full border ${BOV} bg-light-surface-container dark:bg-dark-surface-container p-0.5`}>
                  {(["light", "dark"] as const).map((t) => (
                    <button key={t} type="button" title={t === "dark" ? L.dark : L.light} aria-label={t === "dark" ? L.dark : L.light} aria-pressed={props.theme === t} onClick={() => props.onTheme(t)} className={`inline-flex h-7 w-10 items-center justify-center rounded-full transition-colors ${props.theme === t ? "bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary" : TV}`}>
                      <Ms n={t === "dark" ? "dark_mode" : "light_mode"} className="text-icon-lg" />
                    </button>
                  ))}
                </div>
              </Row>
              {props.onDesign && (
                <Row title={L.design} setting="design">
                  <select aria-label={L.design} value={props.design ?? DEFAULT_DESIGN} onChange={(e) => props.onDesign!(e.target.value as Design)} className={SELECT}>
                    {DESIGNS.map((d) => <option key={d} value={d}>{DESIGN_NAMES[d]}</option>)}
                  </select>
                </Row>
              )}
              {hasPalettes(props.design) && (
                <Row title={L.palette} setting="palette" stacked>
                  <PaletteSwatches />
                </Row>
              )}
              {hasPalettes(props.design) && !mobile && (
                <Row title={L.corners} setting="corners">
                  <CornersSlider design={props.design} />
                </Row>
              )}
              {!mobile && !isRemoteMode() && (
                <Row title={L.assistant} setting="assistant">
                  <select
                    aria-label={L.assistant}
                    value={!bot.visible ? "hidden" : bot.jokes ? "playful" : "quiet"}
                    onChange={(e) => {
                      setBotPref("visible", e.target.value !== "hidden");
                      if (e.target.value !== "hidden") setBotPref("jokes", e.target.value === "playful");
                    }}
                    className={SELECT}
                  >
                    <option value="playful">{L.assistantShown}</option>
                    <option value="quiet">{L.assistantQuiet}</option>
                    <option value="hidden">{L.assistantHidden}</option>
                  </select>
                </Row>
              )}
              <Row title={L.glassEffect} setting="glass">
                <select aria-label={L.glassEffect} value={glass ? "on" : "off"} onChange={(e) => setGlass(e.target.value === "on")} className={SELECT}>
                  <option value="off">{L.glassOff}</option>
                  <option value="on">{L.glassOn}</option>
                </select>
              </Row>
            </div>
            <div className={`border-t ${BOV}`}>
              <Legacy>
                <AlertsSection alerts={props.alerts} onAlerts={props.onAlerts} />
                <StartupSection />
                {!isRemoteMode() && <VoiceSection />}
                {isRemoteMode() && <PhonePushSection connected={props.connected} send={props.send} />}
              </Legacy>
            </div>
          </Panel>

          <Panel id="sw-set-agents" title={L.agents}>{props.agents}</Panel>

          {!isRemoteMode() && (
            <Panel id="sw-set-providers" title={L.providers}>
              <Legacy><ProvidersSection state={props.providers ?? null} openCode={props.engines?.statuses.find((s) => s.engine === "opencode")?.state} connected={props.connected} send={props.send} /></Legacy>
            </Panel>
          )}

          <Panel id="sw-set-behavior" title={L.agentBehavior}>
            <Legacy>
              <ClaudeExtrasSection preferences={props.preferences} connected={props.connected} send={props.send} />
              <AcpAgentsSection state={props.acpAgents ?? null} connected={props.connected} send={props.send} />
              <section aria-labelledby="set-handoff" className="field">
                <h3 id="set-handoff">{L.engineSwitching}</h3>
                <label className="check-row">
                  <input type="checkbox" checked={props.preferences?.handoff ?? true} disabled={!props.connected || !props.preferences} onChange={(e) => props.send({ type: "set-preference", key: "handoff", value: e.target.checked })} />
                  {L.carryContext}
                </label>
              </section>
              <EngineChoiceSection preferences={props.preferences} engines={props.readyEngines ?? []} connected={props.connected} send={props.send} />
              <ParallelSection preferences={props.preferences} connected={props.connected} send={props.send} />
              <DelegationSection preferences={props.preferences} connected={props.connected} send={props.send} />
              <AgentProjectsSection preferences={props.preferences} connected={props.connected} send={props.send} />
              <AutoCompactSection preferences={props.preferences} connected={props.connected} send={props.send} />
              <LargeReadsSection preferences={props.preferences} connected={props.connected} send={props.send} />
              <OutputStyleSection preferences={props.preferences} connected={props.connected} send={props.send} />
            </Legacy>
          </Panel>

          <Panel id="sw-set-security" title={L.securityAndPermissions}>
            <Legacy>
              <DefaultPolicy mode={defaultApprovalMode()} />
              <div className={`border-t ${BOV} pt-gutter-md empty:hidden`}>
                <TrustSection list={props.trustList} connected={props.connected} send={props.send} />
              </div>
            </Legacy>
            <AuditLog log={props.auditLog ?? null} connected={props.connected} onLoad={(query, limit) => props.send({ type: "get-audit-log", query, limit })} />
          </Panel>

          {!isRemoteMode() && (
            <Panel id="sw-set-remote" title={L.remoteAccess}>
              <Legacy><RemoteSection connected={props.connected} send={props.send} titled /></Legacy>
            </Panel>
          )}

          <section id="sw-set-git" aria-label={L.githubAccount} data-sw-glass="panel" className={`${CARD} p-gutter-md flex items-center justify-between gap-gutter-md scroll-mt-gutter-md`}>
            <div className="flex items-center gap-gutter-sm">
              <Ms n="commit" className={`text-icon-lg ${TS}`} />
              <div>
                <p className={`font-label text-label-lg ${TS}`}>Git</p>
                <p className={`font-mono text-mono-sm ${TV}`}>
                  {!git ? L.checking : git.installed ? <><span dir="ltr">{git.version ?? ""}</span> · {L.gitInstalled}</> : (serverText(git.message) ?? L.gitMissing)}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-gutter-xs">
              <button type="button" title={L.recheck} aria-label={L.recheck} disabled={props.checking || !props.connected} onClick={props.onRecheck} className={`inline-flex size-8 items-center justify-center rounded-sm ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high disabled:opacity-40`}>
                <Ms n="sync" className="text-icon-md" />
              </button>
            </div>
          </section>

          <Panel id="sw-set-shortcuts" title={L.shortcuts}>
            <ShortcutsPanel />
          </Panel>

          <Panel id="sw-set-cost" title={L.cost}>
            <Legacy>
              <section aria-labelledby="set-cost" className="field">
                <h3 id="set-cost" className="sr-only">{L.cost}</h3>
                <TotalCost sessions={props.sessions} />
              </section>
            </Legacy>
          </Panel>
        </div>
      </div>
    </main>
  );
}

function Panel(props: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={props.id} aria-label={props.title} data-sw-glass="panel" className={`${CARD} scroll-mt-gutter-md`}>
      <div className={`px-gutter-md py-gutter-sm border-b ${BOV}`}>
        <h2 className={`font-title text-title-md ${TS}`}>{props.title}</h2>
      </div>
      {props.children}
    </section>
  );
}

function Row(props: { title: string; setting?: string; /** المحتوى تحت العنوان بعرض البطاقة */ stacked?: boolean; children: ReactNode }) {
  return (
    <div data-setting={props.setting} className={`p-gutter-md ${props.stacked ? "space-y-gutter-sm" : "flex items-center justify-between gap-gutter-md"}`}>
      <p className={`font-label text-label-lg ${TS}`}>{props.title}</p>
      {props.children}
    </div>
  );
}

/** مكوّنات إعدادات SeeWork نفسها داخل بطاقة التصميم (تنسيقها في seework.css تحت .sw-legacy) */
function Legacy(props: { children: ReactNode }) {
  return <div className="sw-legacy p-gutter-md space-y-gutter-md">{props.children}</div>;
}
