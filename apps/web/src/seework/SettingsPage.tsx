/**
 * الإعدادات (docs/seework-design/stitch/seework_7): أقسام على اليمين وبطاقات الإعدادات على اليسار.
 * - «عام والمظهر» صفوف التصميم نفسها (اللغة، المظهر، شكل الواجهة) ببيانات Kecode.
 * - باقي إعدادات Kecode (المحرّكات، الوكلاء المضافة، الموافقات، المجلدات الموثوقة، الوصول عن بعد، التحديثات، التكلفة)
 *   ما لها شاشة في التصميم: تنعرض داخل بطاقات التصميم بنفس مكوّناتها عشان ما تضيع أي ميزة.
 * - «حساب GitHub» في التصميم: Kecode ما يسجّل دخول GitHub، فالبطاقة تعرض حالة git الحقيقية.
 * - الاختصارات: اختصارات Kecode الفعلية.
 * - أوامر فتح قسم (openSettings("set-eng")…) تلقى نفس المعرّفات هنا.
 */
import { useState, type ReactNode } from "react";
import type { ClientCommand, Engine, SessionInfo, TrustEntry, UpdateInfo, Preferences } from "@kecode/shared";
import { isRemoteMode } from "../deviceAuth";
import { PhonePushSection } from "../PhonePush";
import { EngineChoiceSection } from "../AutoEngine";
import { OpenCodeSection } from "../OpenCodeKey";
import { AutoCompactSection, AgentProjectsSection, LargeReadsSection, AlertsSection, ApprovalDefaultSection, ClaudeExtrasSection, ClaudeSection, DelegationSection, TotalCost, TrustSection } from "../Settings";
import { OutputStyleSection } from "../OutputStyle";
import { RemoteSection } from "../RemoteAccess";
import { EngineCards } from "../EngineUi";
import { AcpAgentsSection, type AcpAgentsState } from "../AcpAgents";
import { UpdatesSection } from "../Updates";
import { activeLang, selectLang } from "../locale";
import type { AlertSettings } from "../alerts";
import type { Theme } from "../theme";
import type { EnginesInfo } from "../useServer";
import { Ms } from "./Ms";
import { serverText } from "../composerLocale";
import { AuditLog } from "./AuditLog";
import type { AuditLogData } from "../useServer";
import { L } from "./strings";
import { useGlass } from "./glass";
import { DEFAULT_DESIGN, type Design, DESIGNS } from "./design";
import { PaletteSwatches } from "./PaletteRow";
import { DefaultPolicy } from "./DefaultPolicy";
import { defaultApprovalMode } from "../approvalMode";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const BOV = "border-light-outline-variant dark:border-dark-outline-variant";
const CARD = `rounded-md border ${BOV} bg-light-surface-container-low dark:bg-dark-surface-container-low`;
const DIVIDE = "divide-y divide-light-outline-variant dark:divide-dark-outline-variant";
const SELECT = `h-8 rounded-sm border ${BOV} bg-light-surface-container dark:bg-dark-surface-container px-gutter-sm font-label text-label-sm ${TS} focus:outline-none`;

type OpenCodeKeyState = Parameters<typeof OpenCodeSection>[0]["state"];
type ClaudeAuthState = Parameters<typeof ClaudeSection>[0]["auth"];
type KeyTestState = Parameters<typeof ClaudeSection>[0]["keyTest"];

const CATEGORIES = [
  { id: "sw-set-general", get label() { return L.generalAndTheme; } },
  { id: "sw-set-agents", get label() { return L.agentsAndModels; } },
  { id: "sw-set-security", get label() { return L.securityAndPermissions; } },
  { id: "sw-set-git", get label() { return L.githubAccount; } },
  { id: "sw-set-shortcuts", get label() { return L.shortcuts; } },
  { id: "sw-set-updates", get label() { return L.updatesAndCost; } },
] as const;

const SHORTCUTS: Array<[string, () => string]> = [
  ["Ctrl+K", () => L.keySearch],
  ["Y", () => L.keyApprove],
  ["N", () => L.keyReject],
  ["Enter", () => L.keySend],
  ["Shift+Enter", () => L.keyNewLine],
  ["Ctrl+`", () => L.keyTerminal],
  ["Ctrl+Shift+C", () => L.keyCopy],
  ["Ctrl+Shift+V", () => L.keyPaste],
  ["Esc", () => L.keyEscape],
];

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
  claudeAuth: ClaudeAuthState;
  openCodeKey?: OpenCodeKeyState;
  keyTest: KeyTestState;
  onClearKeyTest: () => void;
  connected: boolean;
  send: (cmd: ClientCommand) => boolean;
  trustList: { entries: TrustEntry[]; error?: string } | null;
  acpAgents?: AcpAgentsState | null;
  updates?: UpdateInfo | null;
  preferences?: Preferences | null;
  readyEngines?: Engine[];
  onOpenUpdate: () => void;
  auditLog?: AuditLogData | null;
}) {
  const [current, setCurrent] = useState<string>(CATEGORIES[0].id);
  const [glass, setGlass] = useGlass();
  const lang = activeLang();
  const git = props.engines?.git;
  const go = (id: string) => {
    setCurrent(id);
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <main className="flex-1 min-w-0 overflow-y-auto px-gutter-xl py-gutter-lg bg-light-surface dark:bg-dark-surface">
      <div className="max-w-5xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg">
        <aside aria-label={L.settingsSections} className="lg:col-span-3 space-y-gutter-xs lg:sticky lg:top-0 self-start">
          {CATEGORIES.map((c) => (
            <button key={c.id} type="button" aria-current={current === c.id || undefined} onClick={() => go(c.id)} className={current === c.id ? `w-full px-gutter-md py-gutter-sm rounded-sm bg-light-surface-container-low dark:bg-dark-surface-container-low border ${BOV} text-start font-label text-label-lg ${TS}` : `w-full px-gutter-md py-gutter-sm rounded-sm border border-transparent text-start font-label text-label-lg ${TV} hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low`}>{c.label}</button>
          ))}
        </aside>

        <div className="lg:col-span-9 space-y-gutter-md">
          <Panel id="sw-set-general" title={L.generalAndTheme}>
            <div className={DIVIDE}>
              <Row title={L.interfaceLanguage} sub={L.interfaceLanguageSub}>
                <select aria-label={L.interfaceLanguage} value={lang} onChange={(e) => selectLang(e.target.value as "ar" | "en")} className={SELECT}>
                  <option value="ar">{L.arabicOption}</option>
                  <option value="en">English (LTR)</option>
                </select>
              </Row>
              <Row title={L.defaultTheme} sub={L.defaultThemeSub}>
                <select aria-label={L.defaultTheme} value={props.theme} onChange={(e) => props.onTheme(e.target.value as Theme)} className={SELECT}>
                  <option value="dark">{L.dark}</option>
                  <option value="light">{L.light}</option>
                </select>
              </Row>
              {props.onDesign && (
                <Row title={L.design} sub={L.designSub} setting="design">
                  <select aria-label={L.design} value={props.design ?? DEFAULT_DESIGN} onChange={(e) => props.onDesign!(e.target.value as Design)} className={SELECT}>
                    {DESIGNS.map((d) => <option key={d} value={d}>{L.designName(d)}</option>)}
                  </select>
                </Row>
              )}
              {props.design === "artk2" && (
                <Row title={L.artk2Palette} sub={L.artk2PaletteSub} setting="palette">
                  <PaletteSwatches />
                </Row>
              )}
              <Row title={L.glassEffect} sub={L.glassEffectSub} setting="glass">
                <select aria-label={L.glassEffect} value={glass ? "on" : "off"} onChange={(e) => setGlass(e.target.value === "on")} className={SELECT}>
                  <option value="off">{L.glassOff}</option>
                  <option value="on">{L.glassOn}</option>
                </select>
              </Row>
            </div>
            <div className={`border-t ${BOV}`}>
              <Legacy>
                <AlertsSection alerts={props.alerts} onAlerts={props.onAlerts} />
                {isRemoteMode() && <PhonePushSection connected={props.connected} send={props.send} />}
              </Legacy>
            </div>
          </Panel>

          <Panel id="sw-set-agents" title={L.agentsAndModels}>
            <Legacy>
              <section aria-labelledby="set-eng" className="field">
                <div className="row">
                  <h3 id="set-eng">{L.engines}</h3>
                  <button type="button" className="btn small push" disabled={props.checking} onClick={props.onRecheck}>
                    {props.checking ? L.rechecking : L.recheck}
                  </button>
                </div>
                <EngineCards engines={props.engines} inSettings />
              </section>
              <ClaudeSection auth={props.claudeAuth} keyTest={props.keyTest} onClearKeyTest={props.onClearKeyTest} connected={props.connected} send={props.send} />
              <OpenCodeSection state={props.openCodeKey ?? null} connected={props.connected} send={props.send} />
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
              <DelegationSection preferences={props.preferences} connected={props.connected} send={props.send} />
              <AgentProjectsSection preferences={props.preferences} connected={props.connected} send={props.send} />
              <AutoCompactSection preferences={props.preferences} connected={props.connected} send={props.send} />
              <LargeReadsSection preferences={props.preferences} connected={props.connected} send={props.send} />
              <OutputStyleSection preferences={props.preferences} connected={props.connected} send={props.send} />
            </Legacy>
          </Panel>

          <Panel id="sw-set-security" title={L.securityAndPermissions}>
            <Legacy>
              <ApprovalDefaultSection />
              <DefaultPolicy mode={defaultApprovalMode()} />
              <TrustSection list={props.trustList} connected={props.connected} send={props.send} />
              <RemoteSection connected={props.connected} send={props.send} />
            </Legacy>
            <AuditLog log={props.auditLog ?? null} connected={props.connected} onLoad={(query, limit) => props.send({ type: "get-audit-log", query, limit })} />
          </Panel>

          <section id="sw-set-git" aria-label={L.githubAccount} data-sw-glass="panel" className={`${CARD} p-gutter-md flex items-center justify-between gap-gutter-md scroll-mt-gutter-md`}>
            <div className="flex items-center gap-gutter-sm">
              <Ms n="commit" className={`text-[18px] ${TS}`} />
              <div>
                <p className={`font-label text-label-lg ${TS}`}>Git</p>
                <p className={`font-mono text-mono-sm ${TV}`}>
                  {!git ? L.checking : git.installed ? <><span dir="ltr">{git.version ?? ""}</span> · {L.gitInstalled}</> : (serverText(git.message) ?? L.gitMissing)}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-gutter-xs">
              <button type="button" title={L.recheck} aria-label={L.recheck} disabled={props.checking || !props.connected} onClick={props.onRecheck} className={`inline-flex size-8 items-center justify-center rounded-sm ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high disabled:opacity-40`}>
                <Ms n="sync" className="text-[15px]" />
              </button>
            </div>
          </section>

          <Panel id="sw-set-shortcuts" title={L.shortcuts}>
            <div className={DIVIDE}>
              {SHORTCUTS.map(([keys, label]) => (
                <div key={keys} className="px-gutter-md py-gutter-sm flex items-center justify-between gap-gutter-md">
                  <span className={`font-body text-body-sm ${TS}`}>{label()}</span>
                  <kbd dir="ltr" className={`rounded-sm border ${BOV} bg-light-surface-container dark:bg-dark-surface-container px-gutter-xs font-mono text-mono-sm ${TV}`}>{keys}</kbd>
                </div>
              ))}
            </div>
          </Panel>

          <Panel id="sw-set-updates" title={L.updatesAndCost}>
            <Legacy>
              <UpdatesSection info={props.updates ?? null} connected={props.connected} send={props.send} onOpenPanel={props.onOpenUpdate} />
              <section aria-labelledby="set-cost" className="field">
                <h3 id="set-cost">{L.cost}</h3>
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

function Row(props: { title: string; sub: string; setting?: string; children: ReactNode }) {
  return (
    <div data-setting={props.setting} className="p-gutter-md flex items-center justify-between gap-gutter-md">
      <div>
        <p className={`font-label text-label-lg ${TS}`}>{props.title}</p>
        <p className={`font-body text-body-sm ${TV}`}>{props.sub}</p>
      </div>
      {props.children}
    </div>
  );
}

/** مكوّنات إعدادات Kecode نفسها داخل بطاقة التصميم (تنسيقها في seework.css تحت .sw-legacy) */
function Legacy(props: { children: ReactNode }) {
  return <div className="sw-legacy p-gutter-md space-y-gutter-md">{props.children}</div>;
}
