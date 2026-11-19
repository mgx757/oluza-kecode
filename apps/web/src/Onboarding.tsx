import { useEffect, useRef, useState } from "react";
import { ONBOARDING_STEPS, normalizeProfile, validateProfile, type ClientCommand, type OnboardingEvent, type OnboardingStep, type ProfileErrors } from "@kecode/shared";
import type { AlertSettings } from "./alerts";
import { CREDITS } from "./brand";
import type { GithubStatus } from "./githubModel";
import { IconCheck, KecodeIcon } from "./icons";
import { initialStep } from "./onboardingModel";
import type { ClaudeAuthState, KeyTestState } from "./Settings";
import type { Theme } from "./theme";
import type { DirListing, EnginesInfo } from "./useServer";
import "./onboarding.css";

/**
 * الإعداد الأول (#/welcome): ملء الشاشة بدون الشريطين. كل الأوامر للخادم المحلي فقط (WebSocket على localhost)؛
 * الاسم والبريد يُحفظون في مجلد البيانات ولا يُرسلون لأي جهة.
 */
export interface OnboardingProps {
  ob: { ev: OnboardingEvent; at: number } | null;
  engines: EnginesInfo | null;
  checking: boolean;
  github: GithubStatus | null;
  claudeAuth: ClaudeAuthState;
  keyTest: KeyTestState;
  onClearKeyTest: () => void;
  connected: boolean;
  send: (cmd: ClientCommand) => boolean;
  theme: Theme;
  onTheme: (t: Theme) => void;
  alerts: AlertSettings;
  onAlerts: (a: AlertSettings) => void;
  dirListing: DirListing | null;
  /** «ابدأ» نجح: نظرة عامة */
  onDone: () => void;
}

const FEATURES = [
  { icon: "M12 3 4.5 6v5.5c0 4.6 3.2 8.4 7.5 9.5 4.3-1.1 7.5-4.9 7.5-9.5V6z M8.8 12l2.2 2.2 4.2-4.4", title: "التحكم والأمان", text: "كل أمر خطر ينتظر موافقتك، مع تصنيف واضح لمستوى الخطر." },
  { icon: "M6 4v16 M18 4v16 M6 8h4 M6 14h4 M14 10h4 M14 16h4", title: "وكلاء بالتوازي", text: "Claude وCodex يشتغلون معاً، كل جلسة في نسخة worktree مستقلة." },
  { icon: "M5 4h14v16H5z M8.5 9l1.5 1.5L13 7.5 M8.5 15l1.5 1.5 3-3", title: "المهام والتخطيط", text: "قسّم الشغل لمهام بمعايير قبول، وشغّلها وراجعها قبل الدمج." },
  { icon: "M4 5h9 M8.5 3v2 M6 5c.5 3 3 6 6 7.5 M11 5c-.5 3-3 6-6 7.5 M13 20l4-9 4 9 M14.5 17h5", title: "واجهة عربية كاملة", text: "من اليمين لليسار، بالعربي من أول شاشة لآخر رسالة." },
];

function Ico({ d, size = 20 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

export function Onboarding(props: OnboardingProps) {
  const { ob, send, connected } = props;
  const ev = ob?.ev ?? null;
  const [step, setStep] = useState<OnboardingStep | null>(() => (ev ? initialStep(ev).step : null));
  const [dir, setDir] = useState<1 | -1>(1);
  const [furthest, setFurthest] = useState<OnboardingStep>(() => (ev ? initialStep(ev).furthest : 1));
  const headRef = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);

  // يكمل من الخطوة المحفوظة (أول حالة توصل فقط)؛ إعادة الإعداد بعد الإكمال تبدأ من الأول
  useEffect(() => {
    if (ev && step === null) {
      const from = initialStep(ev);
      setStep(from.step);
      setFurthest(from.furthest);
    }
  }, [ev, step]);

  // التركيز على عنوان الخطوة بعد التنقّل (قارئ الشاشة يعلن الخطوة الجديدة)
  useEffect(() => {
    if (moved.current) headRef.current?.focus();
  }, [step]);

  const go = (to: OnboardingStep, extra?: Omit<Extract<ClientCommand, { type: "onboarding-save" }>, "type" | "step">) => {
    if (!step) return;
    moved.current = true;
    setDir(to >= step ? 1 : -1);
    setStep(to);
    setFurthest((f) => (to > f ? to : f));
    send({ type: "onboarding-save", step: to, ...extra });
  };

  // الرجوع للنافذة يعيد فحص الأدوات (بعد ما يثبّت أو يسجّل دخول في الطرفية)
  const lastRefresh = useRef(0);
  useEffect(() => {
    if (step !== 2 && step !== 3) return;
    const refresh = () => {
      if (document.visibilityState === "hidden" || Date.now() - lastRefresh.current < 4000) return;
      lastRefresh.current = Date.now();
      send({ type: "check-engines" });
      send({ type: "github-status-get" });
      if (step === 3) send({ type: "onboarding-get" });
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [step, send]);

  // حالة GitHub تُطلب مرة لما نوصل الربط أو الجاهزية
  useEffect(() => {
    if (connected && (step === 2 || step === 3) && !props.github) send({ type: "github-status-get" });
  }, [connected, step]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = step ?? 1;
  const canJump = (id: OnboardingStep) => id !== current && id <= furthest && (id === 1 || !!ev?.profile);

  return (
    <div className="ob-root" data-page="welcome">
      <header className="ob-top">
        <span className="ob-brand">
          <span aria-hidden="true">
            <KecodeIcon size={28} />
          </span>
          <span className="brand-name">Kecode</span>
        </span>
        <nav aria-label="خطوات الإعداد" className="ob-steps-nav">
          <ol className="ob-steps">
            {ONBOARDING_STEPS.map((s) => {
              const state = s.id === current ? "current" : s.id < current || s.id <= furthest ? "done" : "todo";
              return (
                <li key={s.id} className={`ob-step ${state}`}>
                  <button type="button" disabled={s.id !== current && !canJump(s.id)} aria-current={s.id === current ? "step" : undefined} onClick={() => canJump(s.id) && go(s.id)}>
                    <span className="ob-step-num" aria-hidden="true">
                      {state === "done" && s.id !== current ? <IconCheck size={12} /> : s.id.toLocaleString("ar")}
                    </span>
                    <span className="ob-step-label">
                      <span className="sr-only">الخطوة {s.id.toLocaleString("ar")}: </span>
                      {s.label}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
        <div className="seg ob-theme" role="radiogroup" aria-label="المظهر">
          {(["dark", "light"] as const).map((t) => (
            <label key={t} className={props.theme === t ? "on" : ""}>
              <input type="radio" name="ob-theme" checked={props.theme === t} onChange={() => props.onTheme(t)} />
              {t === "dark" ? "داكن" : "فاتح"}
            </label>
          ))}
        </div>
      </header>

      <main className="ob-main">
        {!ev || step === null ? (
          <div className="ob-loading" role="status">
            {connected ? "جارٍ التحميل…" : "جارٍ الاتصال بالخادم المحلي…"}
          </div>
        ) : (
          <div key={step} className={`ob-panel ob-enter ${dir === 1 ? "fwd" : "back"}`}>
            {step === 1 && <StepWelcome {...props} ev={ev} at={ob!.at} headRef={headRef} onNext={(profile) => go(2, { profile })} />}
            {step === 2 && <p className="muted">ربط الأدوات قريباً.</p>}
            {step === 3 && <p className="muted">الجاهزية قريباً.</p>}
          </div>
        )}
      </main>
    </div>
  );
}

type HeadRef = React.RefObject<HTMLHeadingElement>;

/* ─────────────── الخطوة 1: مرحباً بك ─────────────── */

function StepWelcome(props: OnboardingProps & { ev: OnboardingEvent; at: number; headRef: HeadRef; onNext: (p: { name: string; email: string }) => void }) {
  const [name, setName] = useState(props.ev.profile?.name ?? "");
  const [email, setEmail] = useState(props.ev.profile?.email ?? "");
  const [errors, setErrors] = useState<ProfileErrors>({});
  const [tried, setTried] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const [sentAt, setSentAt] = useState(0);
  const serverError = props.ev.error && props.at >= sentAt && sentAt ? props.ev.error : null;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const errs = validateProfile({ name, email });
    setErrors(errs);
    setTried(true);
    if (errs.name) return nameRef.current?.focus();
    if (errs.email) return emailRef.current?.focus();
    setSentAt(Date.now());
    props.onNext(normalizeProfile({ name, email }));
  };
  // بعد أول محاولة: الأخطاء تتحدّث مع الكتابة
  const live = (n: string, m: string) => tried && setErrors(validateProfile({ name: n, email: m }));

  return (
    <form className="ob-step-body" onSubmit={submit} noValidate aria-labelledby="ob-h1">
      <div className="ob-hero">
        <KecodeIcon size={64} label="شعار Kecode" className="ob-logo" />
        <h1 id="ob-h1" ref={props.headRef} tabIndex={-1}>
          مرحباً بك في Kecode
        </h1>
        <p className="ob-pitch">أدر مشاريعك البرمجية بالوكلاء، بأمان، وبالعربي</p>
      </div>

      <ul className="ob-features" aria-label="أهم المزايا">
        {FEATURES.map((f) => (
          <li key={f.title} className="card ob-feature">
            <span className="ob-feature-ico">
              <Ico d={f.icon} />
            </span>
            <strong>{f.title}</strong>
            <span className="muted">{f.text}</span>
          </li>
        ))}
      </ul>

      <section className="card ob-form" aria-labelledby="ob-profile-h">
        <h2 id="ob-profile-h">عرّفنا عليك</h2>
        <div className="ob-fields">
          <div className="ob-field">
            <label htmlFor="ob-name">الاسم</label>
            <input
              id="ob-name"
              ref={nameRef}
              className="input"
              autoComplete="name"
              maxLength={80}
              required
              aria-required="true"
              aria-invalid={!!errors.name}
              aria-describedby={errors.name ? "ob-name-err" : undefined}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                live(e.target.value, email);
              }}
            />
            {errors.name && (
              <p id="ob-name-err" className="form-error">
                {errors.name}
              </p>
            )}
          </div>
          <div className="ob-field">
            <label htmlFor="ob-email">البريد الإلكتروني</label>
            <input
              id="ob-email"
              ref={emailRef}
              className="input"
              type="email"
              dir="ltr"
              autoComplete="email"
              inputMode="email"
              maxLength={254}
              required
              aria-required="true"
              aria-invalid={!!errors.email}
              aria-describedby={errors.email ? "ob-email-err" : undefined}
              placeholder="name@example.com"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                live(name, e.target.value);
              }}
            />
            {errors.email && (
              <p id="ob-email-err" className="form-error">
                {errors.email}
              </p>
            )}
          </div>
        </div>
        <p className="muted small-text ob-privacy">تُحفظ على جهازك فقط ولا تُرسل لأي جهة.</p>
        {serverError && (
          <p className="form-error" role="alert">
            {serverError}
          </p>
        )}
      </section>

      <p className="ob-credits muted small-text">
        من تطوير {CREDITS.org} · المطوّر {CREDITS.developer}{" "}
        <bdi dir="ltr" className="mono">
          {CREDITS.handle}
        </bdi>
      </p>

      <footer className="ob-actions">
        <span />
        <button type="submit" className="btn primary large" disabled={!props.connected}>
          التالي
        </button>
      </footer>
    </form>
  );
}
