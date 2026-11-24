import { useState } from "react";
import { type ClaudeAuthInfo, type ClaudeKeyTest, type ClientCommand } from "@seework/shared";
import { CREDITS, SEEWORK_VERSION } from "./brand";
import { SeeWorkIcon } from "./icons";
import { checkForUpdate, type UpdateResult } from "./updates";


export type ClaudeAuthState = { info: ClaudeAuthInfo; error?: string; at: number } | null;
export type KeyTestState = { result: ClaudeKeyTest; message: string } | null;

const KEY_TEST_LABEL: Record<ClaudeKeyTest, string> = { valid: "صالح", invalid: "غير صالح", unreachable: "تعذّر الاتصال" };

/** طريقة المفتاح تخفي الأسرار عن أوامر الوكيل (CLAUDE_CODE_SUBPROCESS_ENV_SCRUB في الخادم) */
export const SCRUB_NOTE = "في هذا الوضع، تُخفى المتغيّرات السرية عن الأوامر التي يشغّلها الوكيل، فقد تحتاج تشغيل أوامر مثل npm publish من الطرفية بنفسك.";

/**
 * قسم Claude: طريقة الاتصال (تسجيل الدخول أو مفتاح API)، ومفتاح API.
 * المفتاح يروح للخادم مرة وحدة عند الحفظ وينمسح من الحقل؛ الواجهة ما تخزّنه ولا يرجع لها (آخر 4 أحرف بس)
 */
export function ClaudeSection(props: { auth: ClaudeAuthState; keyTest: KeyTestState; onClearKeyTest: () => void; connected: boolean; send: (cmd: ClientCommand) => boolean }) {
  const [key, setKey] = useState("");
  const [sentAt, setSentAt] = useState(0);
  // ننتظر نتيجة اختبار طلبناه: تنتهي أول ما توصل النتيجة
  const [waitingTest, setWaitingTest] = useState(false);
  const testing = waitingTest && !props.keyTest;
  const info = props.auth?.info;
  // الخطأ يخص آخر أمر أرسلناه من هنا
  const error = props.auth?.error && props.auth.at >= sentAt ? props.auth.error : null;
  const offline = !props.connected;
  if (!info) return null;
  const run = (cmd: ClientCommand) => {
    setSentAt(Date.now());
    props.onClearKeyTest();
    return props.send(cmd);
  };
  const apiKey = info.mode === "apiKey";
  return (
    <section aria-labelledby="set-claude" className="field">
      <h3 id="set-claude">Claude</h3>
      <div className="seg" role="radiogroup" aria-label="طريقة الاتصال بـ Claude">
        {(["claudeLogin", "apiKey"] as const).map((m) => (
          <label key={m} className={info.mode === m ? "on" : ""}>
            <input type="radio" name="claude-auth" checked={info.mode === m} disabled={offline} onChange={() => run({ type: "set-claude-auth", mode: m })} />
            {m === "apiKey" ? "مفتاح API" : "تسجيل دخول Claude Code"}
          </label>
        ))}
      </div>
      {apiKey ? (
        <>
          {info.keySaved ? (
            <p className="key-saved">
              المفتاح: <span className="mono" dir="ltr">محفوظ ••••{info.keyHint}</span>
            </p>
          ) : (
            <p className="muted small-text">ما فيه مفتاح محفوظ. أنشئ مفتاحاً من Claude Console والصقه هنا.</p>
          )}
          <form
            className="row key-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (!key.trim()) return;
              if (run({ type: "save-claude-key", key: key.trim() })) setKey("");
            }}
          >
            <label htmlFor="set-claude-key" className="sr-only">
              مفتاح API
            </label>
            <input
              id="set-claude-key"
              className="input mono grow"
              type="password"
              autoComplete="off"
              spellCheck={false}
              dir="ltr"
              placeholder={info.keySaved ? "مفتاح جديد بدل المحفوظ" : "sk-ant-…"}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <button type="submit" className="btn small primary" disabled={offline || !key.trim()}>
              حفظ المفتاح
            </button>
          </form>
          <p className="muted small-text">{SCRUB_NOTE}</p>
          <div className="row">
            <button
              type="button"
              className="btn small"
              disabled={offline || !info.keySaved || testing}
              onClick={() => {
                if (run({ type: "test-claude-key" })) setWaitingTest(true);
              }}
            >
              {testing ? "جاري الاختبار…" : "اختبار المفتاح"}
            </button>
            <button type="button" className="btn small danger" disabled={offline || !info.keySaved} onClick={() => run({ type: "delete-claude-key" })}>
              حذف المفتاح
            </button>
            {props.keyTest && (
              <span className={`key-test ${props.keyTest.result}`} role="status">
                {KEY_TEST_LABEL[props.keyTest.result]}: {props.keyTest.message}
              </span>
            )}
          </div>
        </>
      ) : (
        <p className="muted small-text">يستخدم SeeWork تسجيل دخول Claude Code الموجود على هذا الجهاز.</p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {info.storeError && (
        <p className="form-error" role="alert">
          {info.storeError}
        </p>
      )}
      <p className="muted small-text">المفتاح يُحفظ في مخزن كلمات المرور في نظامك، ولا يغادر جهازك إلا إلى Anthropic.</p>
    </section>
  );
}

/** «حول SeeWork»: الإصدار، وفحص التحديث (من GitHub مباشرة) */
export function AboutCard() {
  const [update, setUpdate] = useState<UpdateResult | "checking" | null>(null);
  const check = () => {
    if (update === "checking") return;
    setUpdate("checking");
    void checkForUpdate(SEEWORK_VERSION || "0.0.0").then(setUpdate);
  };
  return (
    <section aria-labelledby="set-about" className="card settings-card about-box">
      <div className="row">
        <SeeWorkIcon size={48} />
        <div className="about-title">
          <h2 id="set-about" className="brand-name">
            SeeWork
          </h2>
          <span className="mono muted" dir="ltr">
            {SEEWORK_VERSION ? `v${SEEWORK_VERSION}` : ""}
          </span>
        </div>
        <button type="button" className="btn small push" disabled={update === "checking"} onClick={check}>
          {update === "checking" ? "جاري البحث…" : "فحص التحديث"}
        </button>
      </div>
      <p className="about-credits muted small-text">
        من تطوير {CREDITS.org} · المطوّر {CREDITS.developer}{" "}
        <bdi dir="ltr" className="mono">
          {CREDITS.handle}
        </bdi>
        {(CREDITS.website || CREDITS.contact) && (
          <>
            <br />
            {[CREDITS.website && `الموقع: ${CREDITS.website}`, CREDITS.contact && `التواصل: ${CREDITS.contact}`].filter(Boolean).join(" · ")}
          </>
        )}
      </p>
      {update && update !== "checking" && (
        <p className="about-update" role="status" aria-live="polite">
          {update.kind === "latest" ? (
            "أنت على آخر إصدار."
          ) : update.kind === "available" ? (
            <>
              فيه إصدار جديد <bdi dir="ltr" className="mono">v{update.latest}</bdi>{" "}
              <a href={update.url} target="_blank" rel="noreferrer noopener">
                فتح صفحة الإصدار
              </a>
            </>
          ) : update.kind === "none" ? (
            "ما فيه إصدارات منشورة بعد."
          ) : (
            update.message
          )}
        </p>
      )}
    </section>
  );
}
