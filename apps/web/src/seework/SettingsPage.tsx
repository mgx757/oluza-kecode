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
import type { ClientCommand, SessionInfo, TrustEntry, UpdateInfo, Preferences } from "@kecode/shared";
import { AlertsSection, ApprovalDefaultSection, ClaudeSection, DelegationSection, TotalCost, TrustSection } from "../Settings";
import { RemoteSection } from "../RemoteAccess";
import { EngineCards } from "../EngineUi";
import { AcpAgentsSection, type AcpAgentsState } from "../AcpAgents";
import { UpdatesSection } from "../Updates";
import { activeLang, selectLang } from "../locale";
import { activeSkin, glassOff, selectSkin, setGlassOff, SKINS, type Skin } from "../skin";
import type { AlertSettings } from "../alerts";
import type { Theme } from "../theme";
import type { EnginesInfo } from "../useServer";
import { Ms } from "./Ms";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const BOV = "border-light-outline-variant dark:border-dark-outline-variant";
const CARD = `rounded-md border ${BOV} bg-light-surface-container-low dark:bg-dark-surface-container-low`;
const DIVIDE = "divide-y divide-light-outline-variant dark:divide-dark-outline-variant";
const SELECT = `h-8 rounded-sm border ${BOV} bg-light-surface-container dark:bg-dark-surface-container px-gutter-sm font-label text-label-sm ${TS} focus:outline-none`;
const SKIN_LABEL: Record<Skin, string> = { classic: "الشكل الكلاسيكي", v2: "الشكل الجديد (تجريبي)", seework: "SeeWork (تجريبي)" };

type ClaudeAuthState = Parameters<typeof ClaudeSection>[0]["auth"];
type KeyTestState = Parameters<typeof ClaudeSection>[0]["keyTest"];

const CATEGORIES = [
  { id: "sw-set-general", label: "عام والمظهر" },
  { id: "sw-set-agents", label: "الوكلاء والنماذج" },
  { id: "sw-set-security", label: "الأمان والصلاحيات" },
  { id: "sw-set-git", label: "حساب GitHub" },
  { id: "sw-set-shortcuts", label: "الاختصارات" },
  { id: "sw-set-updates", label: "التحديثات والتكلفة" },
] as const;

const SHORTCUTS: Array<[string, string]> = [
  ["Ctrl+K", "بحث سريع في المشاريع والمحادثات"],
  ["Y", "موافقة على الطلب المعروض"],
  ["N", "رفض الطلب المعروض"],
  ["Enter", "إرسال الرسالة"],
  ["Shift+Enter", "سطر جديد في الرسالة"],
  ["Ctrl+`", "فتح الطرفية أو إخفاؤها"],
  ["Ctrl+Shift+C", "نسخ من الطرفية"],
  ["Ctrl+Shift+V", "لصق في الطرفية"],
  ["Esc", "إغلاق النافذة أو القائمة المفتوحة"],
];

export function SwSettings(props: {
  sessions: SessionInfo[];
  engines: EnginesInfo | null;
  checking: boolean;
  theme: Theme;
  onTheme: (t: Theme) => void;
  alerts: AlertSettings;
  onAlerts: (a: AlertSettings) => void;
  onRecheck: () => void;
  claudeAuth: ClaudeAuthState;
  keyTest: KeyTestState;
  onClearKeyTest: () => void;
  connected: boolean;
  send: (cmd: ClientCommand) => boolean;
  trustList: { entries: TrustEntry[]; error?: string } | null;
  acpAgents?: AcpAgentsState | null;
  updates?: UpdateInfo | null;
  preferences?: Preferences | null;
  onOpenUpdate: () => void;
}) {
  const [current, setCurrent] = useState<string>(CATEGORIES[0].id);
  const [skin, setSkin] = useState(activeSkin);
  const [solid, setSolid] = useState(glassOff);
  const lang = activeLang();
  const git = props.engines?.git;
  const go = (id: string) => {
    setCurrent(id);
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <main className="flex-1 min-w-0 overflow-y-auto px-gutter-xl py-gutter-lg bg-light-surface dark:bg-dark-surface">
      <div className="max-w-5xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg">
        <aside aria-label="أقسام الإعدادات" className="lg:col-span-3 space-y-gutter-xs lg:sticky lg:top-0 self-start">
          {CATEGORIES.map((c) => (
            <button key={c.id} type="button" aria-current={current === c.id || undefined} onClick={() => go(c.id)} className={current === c.id ? `w-full px-gutter-md py-gutter-sm rounded-sm bg-light-surface-container-low dark:bg-dark-surface-container-low border ${BOV} text-right font-label text-label-lg ${TS}` : `w-full px-gutter-md py-gutter-sm rounded-sm border border-transparent text-right font-label text-label-lg ${TV} hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low`}>{c.label}</button>
          ))}
        </aside>

        <div className="lg:col-span-9 space-y-gutter-md">
          <Panel id="sw-set-general" title="عام والمظهر">
            <div className={DIVIDE}>
              <Row title="لغة الواجهة" sub="تفعيل الاتجاه العربي الأصلي (RTL)">
                <select aria-label="لغة الواجهة" value={lang} onChange={(e) => selectLang(e.target.value as "ar" | "en")} className={SELECT}>
                  <option value="ar">العربية (RTL)</option>
                  <option value="en">English (LTR)</option>
                </select>
              </Row>
              <Row title="المظهر الافتراضي" sub="ألوان SeeWork الداكنة أو الفاتحة">
                <select aria-label="المظهر الافتراضي" value={props.theme} onChange={(e) => props.onTheme(e.target.value as Theme)} className={SELECT}>
                  <option value="dark">داكن</option>
                  <option value="light">فاتح</option>
                </select>
              </Row>
              <Row title="شكل الواجهة" sub="SeeWork أو أشكال Kecode السابقة">
                <select
                  aria-label="شكل الواجهة"
                  value={skin}
                  onChange={(e) => {
                    const v = e.target.value as Skin;
                    selectSkin(v);
                    setSkin(v);
                  }}
                  className={SELECT}
                >
                  {SKINS.map((v) => <option key={v} value={v}>{SKIN_LABEL[v]}</option>)}
                </select>
              </Row>
              <Row title="تقليل الشفافية" sub="أسطح صلبة بدل الزجاج في «الشكل الجديد»">
                <input
                  type="checkbox"
                  aria-label="تقليل الشفافية"
                  checked={solid}
                  onChange={(e) => {
                    setGlassOff(e.target.checked);
                    setSolid(e.target.checked);
                  }}
                  className="size-4"
                />
              </Row>
            </div>
            <div className={`border-t ${BOV}`}>
              <Legacy>
                <AlertsSection alerts={props.alerts} onAlerts={props.onAlerts} />
              </Legacy>
            </div>
          </Panel>

          <Panel id="sw-set-agents" title="الوكلاء والنماذج">
            <Legacy>
              <section aria-labelledby="set-eng" className="field">
                <div className="row">
                  <h3 id="set-eng">المحرّكات</h3>
                  <button type="button" className="btn small push" disabled={props.checking} onClick={props.onRecheck}>
                    {props.checking ? "جارٍ الفحص…" : "إعادة الفحص"}
                  </button>
                </div>
                <EngineCards engines={props.engines} inSettings />
              </section>
              <ClaudeSection auth={props.claudeAuth} keyTest={props.keyTest} onClearKeyTest={props.onClearKeyTest} connected={props.connected} send={props.send} />
              <AcpAgentsSection state={props.acpAgents ?? null} connected={props.connected} send={props.send} />
              <section aria-labelledby="set-handoff" className="field">
                <h3 id="set-handoff">تبديل المحرّك</h3>
                <label className="check-row">
                  <input type="checkbox" checked={props.preferences?.handoff ?? true} disabled={!props.connected || !props.preferences} onChange={(e) => props.send({ type: "set-preference", key: "handoff", value: e.target.checked })} />
                  انقل سياق المحادثة للمحرّك الجديد (المهمة والخطة والتعديلات والأوامر والرسائل، بدون مخرجات الأدوات)
                </label>
              </section>
              <DelegationSection preferences={props.preferences} connected={props.connected} send={props.send} />
            </Legacy>
          </Panel>

          <Panel id="sw-set-security" title="الأمان والصلاحيات">
            <Legacy>
              <ApprovalDefaultSection />
              <TrustSection list={props.trustList} connected={props.connected} send={props.send} />
              <RemoteSection connected={props.connected} send={props.send} />
            </Legacy>
          </Panel>

          <section id="sw-set-git" aria-label="حساب GitHub" className={`${CARD} p-gutter-md flex items-center justify-between gap-gutter-md scroll-mt-gutter-md`}>
            <div className="flex items-center gap-gutter-sm">
              <Ms n="commit" className={`text-[18px] ${TS}`} />
              <div>
                <p className={`font-label text-label-lg ${TS}`}>Git</p>
                <p className={`font-mono text-mono-sm ${TV}`}>
                  {!git ? "جاري الفحص…" : git.installed ? <><span dir="ltr">{git.version ?? ""}</span> · مثبّت</> : (git.message ?? "غير مثبّت")}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-gutter-xs">
              <button type="button" title="إعادة الفحص" aria-label="إعادة الفحص" disabled={props.checking || !props.connected} onClick={props.onRecheck} className={`inline-flex size-8 items-center justify-center rounded-sm ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high disabled:opacity-40`}>
                <Ms n="sync" className="text-[15px]" />
              </button>
            </div>
          </section>

          <Panel id="sw-set-shortcuts" title="الاختصارات">
            <div className={DIVIDE}>
              {SHORTCUTS.map(([keys, label]) => (
                <div key={keys} className="px-gutter-md py-gutter-sm flex items-center justify-between gap-gutter-md">
                  <span className={`font-body text-body-sm ${TS}`}>{label}</span>
                  <kbd dir="ltr" className={`rounded-sm border ${BOV} bg-light-surface-container dark:bg-dark-surface-container px-gutter-xs font-mono text-mono-sm ${TV}`}>{keys}</kbd>
                </div>
              ))}
            </div>
          </Panel>

          <Panel id="sw-set-updates" title="التحديثات والتكلفة">
            <Legacy>
              <UpdatesSection info={props.updates ?? null} connected={props.connected} send={props.send} onOpenPanel={props.onOpenUpdate} />
              <section aria-labelledby="set-cost" className="field">
                <h3 id="set-cost">التكلفة</h3>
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
    <section id={props.id} aria-label={props.title} className={`${CARD} scroll-mt-gutter-md`}>
      <div className={`px-gutter-md py-gutter-sm border-b ${BOV}`}>
        <h2 className={`font-title text-title-md ${TS}`}>{props.title}</h2>
      </div>
      {props.children}
    </section>
  );
}

function Row(props: { title: string; sub: string; children: ReactNode }) {
  return (
    <div className="p-gutter-md flex items-center justify-between gap-gutter-md">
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
