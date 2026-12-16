/**
 * التهيئة الأولى (docs/seework-design/stitch/seework_8): أول تشغيل بدون أي جلسة.
 * - المصدر: مجلد محلي (منتقي المجلدات) أو مستودع GitHub (نافذة الاستنساخ).
 * - الوكيل الافتراضي: يصير المحرّك اللي تبدأ فيه الجلسات الجديدة (نفس «آخر محرّك»). غير الجاهز ما ينختار.
 * - «تخطي الآن» يفتح نظرة عامة، وما ترجع التهيئة بعدها.
 */
import { useState } from "react";
import { DEFAULT_MODEL, ENGINES, type Engine } from "@kecode/shared";
import type { EnginesInfo } from "../useServer";
import { stateLabel } from "../EngineUi";
import { lastModel } from "../models";
import { EngineIcon } from "../icons";
import { Ms } from "./Ms";
import { L } from "./strings";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const BOV = "border-light-outline-variant dark:border-dark-outline-variant";
const ON = "border-light-outline dark:border-dark-outline bg-light-surface-container dark:bg-dark-surface-container";
const OFF = `${BOV} bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest hover:border-light-outline dark:hover:border-dark-outline`;
export const ONBOARDED_KEY = "seework.onboarded";

export function SwOnboarding(props: {
  engines: EnginesInfo | null;
  initialEngine: Engine;
  connected: boolean;
  onStart: (source: "local" | "github", engine: Engine) => void;
  onSkip: () => void;
}) {
  const [source, setSource] = useState<"local" | "github">("local");
  const [engine, setEngine] = useState<Engine>(props.initialEngine);
  const agents = ENGINES.filter((e) => e.available);
  const ready = (id: Engine) => props.engines?.statuses.find((x) => x.engine === id)?.state === "ready";
  const sourceCard = (id: "local" | "github", icon: "create_new_folder" | "cloud_download", title: string, sub: string) => (
    <button type="button" aria-pressed={source === id} onClick={() => setSource(id)} className={`rounded-sm border p-gutter-md text-start space-y-gutter-xs ${source === id ? ON : OFF}`}>
      <div className="flex items-center justify-between">
        <Ms n={icon} className={`text-[16px] ${TS}`} />
        {source === id && <Ms n="check_circle" className="text-[15px] text-success" />}
      </div>
      <p className={`font-label text-label-lg ${TS}`}>{title}</p>
      <p className={`font-body text-body-sm ${TV}`}>{sub}</p>
    </button>
  );

  return (
    <main className="flex-1 flex items-center justify-center px-gutter-xl py-gutter-xl overflow-y-auto">
      <div data-sw-glass="panel" className={`w-full max-w-2xl rounded-md border ${BOV} bg-light-surface-container-low dark:bg-dark-surface-container-low p-gutter-xl space-y-gutter-lg`}>
        <div className={`flex items-center justify-between border-b ${BOV} pb-gutter-md`}>
          <div>
            <h1 className={`font-title text-headline-md ${TS}`}>{L.welcome}</h1>
            <p className={`font-body text-body-sm ${TV} mt-gutter-xs`}>{L.welcomeSub}</p>
          </div>
          <span className={`rounded-sm bg-light-surface-container dark:bg-dark-surface-container px-gutter-sm py-gutter-xs font-label text-label-sm ${TV}`}>{L.stepOneOfTwo}</span>
        </div>

        <section aria-label={L.linkWorkspaceAria} className="space-y-gutter-sm">
          <h2 className={`font-title text-title-md ${TS}`}>{L.linkWorkspace}</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
            {sourceCard("local", "create_new_folder", L.localFolder, L.localFolderSub)}
            {sourceCard("github", "cloud_download", L.githubRepo, L.githubRepoSub)}
          </div>
        </section>

        <section aria-label={L.chooseAgentAria} className="space-y-gutter-sm">
          <h2 className={`font-title text-title-md ${TS}`}>{L.defaultAgent}</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-gutter-sm">
            {agents.map((e) => {
              const st = props.engines?.statuses.find((x) => x.engine === e.id);
              const ok = ready(e.id);
              const model = e.models ? lastModel(e.id) : DEFAULT_MODEL;
              return (
                <button key={e.id} type="button" aria-pressed={engine === e.id} disabled={!ok} title={ok ? undefined : st ? stateLabel(st.state) : L.checking} onClick={() => setEngine(e.id)} className={`rounded-sm border p-gutter-sm text-start space-y-gutter-xs disabled:opacity-50 disabled:cursor-not-allowed ${engine === e.id ? ON : OFF}`}>
                  <div className="flex items-center justify-between gap-gutter-xs">
                    <EngineIcon engine={e.id} size={14} />
                    {ok && engine !== e.id && model !== DEFAULT_MODEL
                      ? <span className={`font-mono text-mono-sm ${TV} truncate`} dir="ltr">{model}</span>
                      : <span className={`font-label text-label-sm ${TV} truncate`}>{ok ? (engine === e.id ? L.isDefault : "") : st ? stateLabel(st.state) : ""}</span>}
                  </div>
                  <p className={`font-label text-label-lg ${TS}`}>{e.label}</p>
                </button>
              );
            })}
          </div>
        </section>

        <div className={`pt-gutter-md border-t ${BOV} flex items-center justify-between gap-gutter-md`}>
          <button type="button" onClick={props.onSkip} className={`font-label text-label-sm ${TV} hover:text-light-on-surface dark:hover:text-dark-on-surface`}>{L.skipForNow}</button>
          <button type="button" disabled={!props.connected || !ready(engine)} onClick={() => props.onStart(source, engine)} className="h-8 inline-flex items-center gap-gutter-xs rounded-sm bg-light-primary dark:bg-dark-primary px-gutter-md font-label text-label-sm text-light-on-primary dark:text-dark-on-primary hover:opacity-90 disabled:opacity-40">
            <span>{L.startInSeeWork}</span>
            <Ms n="arrow_back" className="text-[14px] ms-flip" />
          </button>
        </div>
      </div>
    </main>
  );
}
