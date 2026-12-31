import { useState } from "react";
import { ENGINES, type EngineState, type EngineStatus } from "@seework/shared";
import { EngineIcon } from "./icons";
import type { EnginesInfo } from "./useServer";
import { composerText as tx } from "./composerLocale";
import { EngineErrorMessage, engineErrorText } from "./EngineErrorMessage";
import { canLoginInApp, engineSetupStore, setupActionFor } from "./engineSetupStore";

const SETUP_BUTTON = { install: ["تثبيت", "Install"], login: ["تسجيل الدخول", "Sign in"], update: ["تحديث", "Update"] } as const;

const STATE_LABELS: Record<EngineState, [string, string]> = {
  ready: ["متصل", "Connected"],
  "not-installed": ["غير مثبّت", "Not installed"],
  "needs-login": ["يحتاج إلى تسجيل دخول", "Needs sign-in"],
  "needs-api-key": ["يحتاج إلى مفتاح API", "Needs an API key"],
  unsupported: ["إصدار غير مدعوم", "Unsupported version"],
  unknown: ["غير معروف", "Unknown"],
  error: ["تعذّر الفحص", "Check failed"],
};

/** اسم حالة المحرّك بلغة الواجهة */
export const stateLabel = (state: EngineState) => tx(...STATE_LABELS[state]);

export { openSettings, onOpenSettingsRequest } from "./settingsNav";
import { openAgents } from "./settingsNav";
import { engineTrouble } from "./EngineAlert";

/** زر «فتح الإعدادات» لحالة «يحتاج مفتاح API» */
export function OpenSettingsButton() {
  return (
    <button type="button" className="btn small" onClick={() => openAgents()}>
      {tx("فتح الإعدادات", "Open settings")}
    </button>
  );
}

/** أمر الطرفية المناسب للحالة: التثبيت إذا غير مثبّت، وتسجيل الدخول إذا يحتاج أو غير معروف؛ settings = زر يفتح الإعدادات */
export function hintFor(s: EngineStatus): { title: string; command?: string; settings?: boolean } | null {
  if (s.state === "ready" || s.state === "error") return null;
  if (s.state === "needs-api-key") return { title: tx("أدخل مفتاح API في الإعدادات.", "Add an API key in Settings."), settings: true };
  // وكيل ACP مضاف ما له أمر تثبيت: سبب الفحص نفسه (مثل «ما لقينا الأمر …»)
  if (s.state === "not-installed") return { title: !s.installCommand && s.message ? s.message : engineErrorText("missing_dependency"), command: s.installCommand || undefined };
  // دخول خاص بـ SeeWork: الأمر في طرفية عادية يسجّل في الأداة نفسها مو هنا، فما نعرضه للنسخ
  if (s.state === "needs-login" && ENGINES.find((e) => e.id === s.engine)?.caps.ownLogin) return { title: tx("سجّل الدخول لاستخدام المحرّك. دخوله في SeeWork مستقل عن الطرفية وClaude Desktop.", "Sign in to use this engine. Its sign-in in SeeWork is separate from your terminal and Claude Desktop.") };
  // Codex: زر «تسجيل الدخول» يسجّل بدون طرفية (والأمر للي يفضّل الطرفية)
  if (s.state === "needs-login" && canLoginInApp(s.engine)) return { title: tx("سجّل الدخول لاستخدام المحرّك.", "Sign in to use this engine."), command: s.loginCommand };
  if (s.state === "needs-login") return { title: tx("سجّل الدخول من الطرفية ثم أعد الفحص.", "Sign in from the terminal, then recheck."), command: s.loginCommand };
  if (s.state === "unsupported") return { title: engineErrorText("unsupported_version"), command: s.installCommand };
  return { title: tx("تعذّر تحديد حالة المحرّك.", "The engine status could not be determined."), command: s.loginCommand };
}

export function CopyButton({ text, label }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn small"
      onClick={() => {
        void navigator.clipboard
          .writeText(text)
          .then(() => {
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          })
          .catch(() => {});
      }}
    >
      {done ? tx("تم النسخ", "Copied") : label ?? tx("نسخ", "Copy")}
    </button>
  );
}

/** بطاقات المحرّكات وحالتها (شاشة الترحيب والإعدادات)؛ inSettings = داخل الإعدادات نفسها، فما نعرض زر فتحها */
export function EngineCards({ engines, inSettings }: { engines: EnginesInfo | null; inSettings?: boolean }) {
  return (
    <div className="engine-cards">
      {ENGINES.map((e) => {
        const st = engines?.statuses.find((x) => x.engine === e.id);
        const hint = st ? hintFor(st) : null;
        // «تثبيت» أو «تسجيل الدخول» أو «تحديث» حسب الحالة: يفتح التأكيد بس (EngineSetupDialog)
        const setup = st && e.available ? setupActionFor(st) : null;
        const soon = !e.available;
        const ready = st?.state === "ready";
        return (
          <div key={e.id} className={`engine-card ${soon ? "soon" : ""}`}>
            <div className="engine-card-title"><EngineIcon engine={e.id} size={22} /><strong>{e.label}</strong></div>
            <span className={`engine-state ${ready ? "ready" : ""}`}>
              <i aria-hidden="true" />
              {soon ? tx("قريباً", "Coming soon") : st ? stateLabel(st.state) : tx("جارٍ الفحص…", "Checking…")}
            </span>
            {st?.issue && <span className="muted small-text">{engineTrouble(st)}</span>}
            {st?.version && (
              <span className="mono muted" dir="ltr">
                {st.version}
              </span>
            )}
            {st?.state === "error" && !soon && (
              <div className="engine-hint" role="status">
                <EngineErrorMessage message={st.message} engine={e.id} inSettings={inSettings} context={tx("تعذّر فحص المحرّك.", "Couldn’t check the engine.")} />
              </div>
            )}
            {hint && !soon && (
              <div className="engine-hint">
                <span>{hint.title}</span>
                {hint.command && (
                  <div className="cmd-row">
                    <code dir="ltr">{hint.command}</code>
                    <CopyButton text={hint.command} />
                  </div>
                )}
                {setup && (
                  <button type="button" className="btn small primary engine-setup-btn" data-action={setup.action} onClick={() => engineSetupStore.ask({ engine: e.id, label: e.label, ...setup })}>
                    {tx(SETUP_BUTTON[setup.action][0], SETUP_BUTTON[setup.action][1])}
                  </button>
                )}
                {hint.settings && !inSettings && <OpenSettingsButton />}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
