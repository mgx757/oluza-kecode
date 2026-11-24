import { useState } from "react";
import { ENGINES, type EngineState, type EngineStatus } from "@seework/shared";
import { EngineLogo } from "./engineLogos";
import { IconCheck, IconCopy } from "./icons";
import type { EnginesInfo } from "./useServer";

export const STATE_LABEL: Record<EngineState, string> = {
  ready: "جاهز",
  "not-installed": "غير مثبّت",
  "needs-login": "يحتاج تسجيل دخول",
  "needs-api-key": "يحتاج مفتاح API",
  unsupported: "إصدار غير مدعوم",
  unknown: "غير معروف",
  error: "تعذّر الفحص",
};

/** طلب فتح الإعدادات من أي مكان (بطاقات المحرّكات وقائمة المحرّك)؛ App يستمع له */
const OPEN_SETTINGS = "seework:open-settings";
export const openSettings = () => window.dispatchEvent(new Event(OPEN_SETTINGS));
export function onOpenSettingsRequest(fn: () => void): () => void {
  window.addEventListener(OPEN_SETTINGS, fn);
  return () => window.removeEventListener(OPEN_SETTINGS, fn);
}

/** زر «فتح الإعدادات» لحالة «يحتاج مفتاح API» */
export function OpenSettingsButton() {
  return (
    <button type="button" className="btn small" onClick={openSettings}>
      فتح الإعدادات
    </button>
  );
}

/** أمر الطرفية المناسب للحالة: التثبيت إذا غير مثبّت، وتسجيل الدخول إذا يحتاج أو غير معروف؛ settings = زر يفتح الإعدادات */
export function hintFor(s: EngineStatus): { title: string; command?: string; settings?: boolean } | null {
  if (s.state === "ready") return null;
  if (s.state === "needs-api-key") return { title: s.message ?? "أدخل مفتاح API من الإعدادات.", settings: true };
  if (s.state === "not-installed") return { title: "للتثبيت، شغّل في الطرفية:", command: s.installCommand };
  if (s.state === "needs-login") return { title: "لتسجيل الدخول، شغّل في الطرفية:", command: s.loginCommand };
  if (s.state === "unsupported") return { title: `${s.message ?? "إصدار غير مدعوم."} للتحديث، شغّل في الطرفية:`, command: s.installCommand };
  if (s.state === "unknown") return { title: s.message ?? "الحالة غير معروفة.", command: s.loginCommand };
  return { title: s.message ?? "حدث خطأ أثناء الفحص." };
}

export function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  const label = done ? "تم النسخ" : "نسخ";
  return (
    <button
      type="button"
      className={`icon-btn small copy-icon ${done ? "done" : ""}`}
      aria-label={label}
      title={label}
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
      {done ? <IconCheck size={14} /> : <IconCopy size={14} />}
    </button>
  );
}

/** لون شارة الحالة: ok جاهز، warn يحتاج خطوة منك، err مشكلة، idle قريباً/جاري الفحص */
function tone(state: EngineState | undefined): "ok" | "warn" | "err" | "idle" {
  if (!state) return "idle";
  if (state === "ready") return "ok";
  if (state === "unsupported" || state === "error") return "err";
  return "warn";
}

/** بطاقات المحرّكات وحالتها (شاشة الترحيب والإعدادات)؛ inSettings = داخل الإعدادات نفسها، فما نعرض زر فتحها */
export function EngineCards({ engines, inSettings }: { engines: EnginesInfo | null; inSettings?: boolean }) {
  return (
    <div className="engine-cards">
      {ENGINES.map((e) => {
        const st = engines?.statuses.find((x) => x.engine === e.id);
        const hint = st ? hintFor(st) : null;
        const soon = !e.available;
        const t = soon ? "idle" : tone(st?.state);
        return (
          <div key={e.id} className={`engine-card eng-${e.id} ${soon ? "soon" : ""} ${t}`}>
            <span className="engine-logo">
              <EngineLogo engine={e.id} size={28} />
            </span>
            <div className="engine-id">
              <strong>{e.label}</strong>
              <span className="engine-ver mono" dir="ltr">
                {(!soon && st?.version) || " "}
              </span>
            </div>
            <span className={`engine-state ${t}`}>
              <i aria-hidden="true" />
              {soon ? "قريباً" : st ? STATE_LABEL[st.state] : "جاري الفحص…"}
            </span>
            {hint && !soon && (
              <div className="engine-hint">
                <span>{hint.title}</span>
                {hint.command && (
                  <div className="cmd-row">
                    <code dir="ltr">{hint.command}</code>
                    <CopyButton text={hint.command} />
                  </div>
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

/** شريط حالة المحرّكات في الترحيب: سطر واحد بدون بطاقات (شعار + اسم + حالة)؛ المحرّك اللي يحتاج خطوة يطلع أمره تحت الشريط */
export function EngineStrip({ engines, children }: { engines: EnginesInfo | null; children?: React.ReactNode }) {
  const rows = ENGINES.map((e) => {
    const st = engines?.statuses.find((x) => x.engine === e.id);
    const soon = !e.available;
    return { e, st, soon, t: soon ? "idle" : tone(st?.state), hint: st && !soon ? hintFor(st) : null };
  });
  const usable = rows.filter((r) => !r.soon);
  const readyCount = usable.filter((r) => r.t === "ok").length;
  const checking = !engines;
  return (
    <div className={`engine-strip-wrap ${checking ? "checking" : ""}`}>
      <p className="engine-caption" role="status">
        {checking ? "جاري فحص المحرّكات…" : readyCount === usable.length ? `كل المحرّكات جاهزة · ${readyCount} من ${usable.length}` : `${readyCount} من ${usable.length} محرّكات جاهزة`}
      </p>
      <div className="engine-strip" role="list" aria-label="حالة المحرّكات">
        {rows.map(({ e, st, soon, t }, i) => (
          <span key={e.id} role="listitem" className={`engine-chip eng-${e.id} ${soon ? "soon" : ""} ${t}`} style={{ "--i": i } as React.CSSProperties} aria-label={`${e.label}: ${soon ? "قريباً" : st ? STATE_LABEL[st.state] : "جاري الفحص"}`}>
            <span className="engine-chip-logo">
              <EngineLogo engine={e.id} size={22} />
            </span>
            <span className="engine-chip-id">
              <span className="engine-chip-name">{e.label}</span>
              {!soon && st?.version && (
                <span className="engine-chip-ver mono" dir="ltr">
                  {st.version}
                </span>
              )}
            </span>
            <span className={`engine-state ${t}`}>
              <i aria-hidden="true" />
              {soon ? "قريباً" : st ? STATE_LABEL[st.state] : "جاري الفحص…"}
            </span>
          </span>
        ))}
        {children}
      </div>
      {rows.map(({ e, hint }) =>
        hint ? (
          <div key={e.id} className="engine-need">
            <strong>{e.label}</strong>
            <span>{hint.title}</span>
            {hint.command && (
              <span className="cmd-row">
                <code dir="ltr">{hint.command}</code>
                <CopyButton text={hint.command} />
              </span>
            )}
            {hint.settings && <OpenSettingsButton />}
          </div>
        ) : null,
      )}
    </div>
  );
}
