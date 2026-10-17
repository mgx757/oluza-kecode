import { useState } from "react";
import { ENGINES, type EngineState, type EngineStatus } from "@kecode/shared";
import type { EnginesInfo } from "./useServer";

export const STATE_LABEL: Record<EngineState, string> = {
  ready: "جاهز",
  "not-installed": "غير مثبّت",
  "needs-login": "يحتاج تسجيل دخول",
  unsupported: "إصدار غير مدعوم",
  unknown: "غير معروف",
  error: "تعذّر الفحص",
};

/** أمر الطرفية المناسب للحالة: التثبيت إذا غير مثبّت، وتسجيل الدخول إذا يحتاج أو غير معروف */
export function hintFor(s: EngineStatus): { title: string; command?: string } | null {
  if (s.state === "ready") return null;
  if (s.state === "not-installed") return { title: "للتثبيت، شغّل في الطرفية:", command: s.installCommand };
  if (s.state === "needs-login") return { title: "لتسجيل الدخول، شغّل في الطرفية:", command: s.loginCommand };
  if (s.state === "unsupported") return { title: `${s.message ?? "إصدار غير مدعوم."} للتحديث، شغّل في الطرفية:`, command: s.installCommand };
  if (s.state === "unknown") return { title: s.message ?? "الحالة غير معروفة.", command: s.loginCommand };
  return { title: s.message ?? "حدث خطأ أثناء الفحص." };
}

export function CopyButton({ text }: { text: string }) {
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
      {done ? "تم النسخ" : "نسخ"}
    </button>
  );
}

/** بطاقات المحرّكات وحالتها (شاشة الترحيب والإعدادات) */
export function EngineCards({ engines }: { engines: EnginesInfo | null }) {
  return (
    <div className="engine-cards">
      {ENGINES.map((e) => {
        const st = engines?.statuses.find((x) => x.engine === e.id);
        const hint = st ? hintFor(st) : null;
        const soon = !e.available;
        const ready = st?.state === "ready";
        return (
          <div key={e.id} className={`engine-card ${soon ? "soon" : ""}`}>
            <strong>{e.label}</strong>
            <span className={`engine-state ${ready ? "ready" : ""}`}>
              <i aria-hidden="true" />
              {soon ? "قريباً" : st ? STATE_LABEL[st.state] : "جاري الفحص…"}
            </span>
            {st?.version && (
              <span className="mono muted" dir="ltr">
                {st.version}
              </span>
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
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
