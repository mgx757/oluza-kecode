import { useEffect, useRef, useState } from "react";
import { ONBOARDING_STEPS, normalizeProfile, validateProfile, type ClientCommand, type OnboardingEvent, type OnboardingStep, type ProfileErrors } from "@kecode/shared";
import type { AlertSettings } from "./alerts";
import { CREDITS } from "./brand";
import { CopyButton } from "./EngineUi";
import { EngineLogo } from "./engineLogos";
import { FolderPicker } from "./FolderPicker";
import type { GithubStatus } from "./githubModel";
import { IconCheck, IconWarn, KecodeIcon } from "./icons";
import { GIT_DOWNLOAD_URL, GIT_INSTALL, engineCard, initialStep, githubCard, notifPermission, readiness, readinessSummary, type NotifPermission, type ReadinessItem, type ToolCard } from "./onboardingModel";
import { ClaudeSection, type ClaudeAuthState, type KeyTestState } from "./Settings";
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
            {step === 2 && <StepConnect {...props} headRef={headRef} onBack={() => go(1)} onNext={() => go(3)} />}
            {step === 3 && <StepReady {...props} ev={ev} at={ob!.at} headRef={headRef} onBack={() => go(2)} onJump={(s) => go(s)} />}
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

/* ─────────────── الخطوة 2: ربط الأدوات ─────────────── */

function StatusPill({ card }: { card: ToolCard }) {
  return (
    <span className={`engine-state ${card.tone}`} role="status">
      <i aria-hidden="true" />
      {card.label}
    </span>
  );
}

function CmdRow({ card }: { card: ToolCard }) {
  if (!card.command) return null;
  return (
    <div className="engine-hint">
      <span>{card.commandTitle}</span>
      <div className="cmd-row">
        <code dir="ltr">{card.command}</code>
        <CopyButton text={card.command} />
      </div>
    </div>
  );
}

function Facts({ card }: { card: ToolCard }) {
  if (!card.facts?.length) return null;
  return (
    <dl className="ob-facts">
      {card.facts.map((f) => (
        <div key={f.label}>
          <dt>{f.label}</dt>
          <dd>{f.ltr ? <bdi dir="ltr">{f.value}</bdi> : f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ToolBox(props: { id: string; logo: React.ReactNode; title: string; card: ToolCard; busy: boolean; onRecheck?: () => void; soon?: boolean; children?: React.ReactNode }) {
  if (props.soon)
    return (
      <section className="card ob-tool soon" aria-labelledby={`ob-tool-${props.id}`} aria-disabled="true">
        <span className="engine-logo">{props.logo}</span>
        <h3 id={`ob-tool-${props.id}`}>{props.title}</h3>
        <StatusPill card={props.card} />
      </section>
    );
  return (
    <section className={`card ob-tool ${props.card.tone}`} aria-labelledby={`ob-tool-${props.id}`}>
      <div className="ob-tool-head">
        <span className="engine-logo">{props.logo}</span>
        <div className="ob-tool-id">
          <h3 id={`ob-tool-${props.id}`}>{props.title}</h3>
          {props.card.detail && !props.card.facts && (
            <span className="muted small-text ob-tool-detail">
              <bdi>{props.card.detail}</bdi>
            </span>
          )}
        </div>
        <StatusPill card={props.card} />
      </div>
      <Facts card={props.card} />
      <CmdRow card={props.card} />
      {props.children}
      {props.onRecheck && (
        <div className="ob-tool-foot">
          <button type="button" className="btn small" disabled={props.busy} onClick={props.onRecheck} aria-label={`إعادة فحص ${props.title}`}>
            {props.busy ? "جارٍ الفحص…" : "إعادة الفحص"}
          </button>
        </div>
      )}
    </section>
  );
}

const GH_LOGO = "M12 2.5a9.5 9.5 0 0 0-3 18.5c.5.1.6-.2.6-.5v-1.7c-2.6.6-3.2-1.2-3.2-1.2-.4-1.1-1-1.4-1-1.4-.9-.6 0-.6 0-.6 1 .1 1.5 1 1.5 1 .9 1.5 2.3 1.1 2.8.8.1-.6.4-1.1.7-1.3-2.1-.2-4.3-1-4.3-4.6 0-1 .4-1.9 1-2.6-.1-.2-.4-1.2.1-2.5 0 0 .8-.3 2.6 1a9 9 0 0 1 4.8 0c1.8-1.3 2.6-1 2.6-1 .5 1.3.2 2.3.1 2.5.6.7 1 1.6 1 2.6 0 3.7-2.2 4.4-4.3 4.6.3.3.6.9.6 1.8v2.6c0 .3.2.6.7.5A9.5 9.5 0 0 0 12 2.5";

function StepConnect(props: OnboardingProps & { headRef: HeadRef; onBack: () => void; onNext: () => void }) {
  const { send, engines } = props;
  const [ghAsked, setGhAsked] = useState(0);
  const ghBusy = ghAsked > 0 && Date.now() - ghAsked < 15_000 && !props.github;
  const st = (id: string) => engines?.statuses.find((s) => s.engine === id);
  const checkAll = () => {
    send({ type: "check-engines" });
    send({ type: "github-status-get" });
    setGhAsked(Date.now());
  };
  const claude = engineCard(st("claude-code"));
  return (
    <div className="ob-step-body" aria-labelledby="ob-h2">
      <div className="ob-head">
        <h1 id="ob-h2" ref={props.headRef} tabIndex={-1}>
          ربط الأدوات
        </h1>
        <p className="muted">كل أداة اختيارية وتقدر تربطها بعدين من الإعدادات. ثبّت أو سجّل دخول من الطرفية، وارجع هنا: الحالة تتحدّث تلقائياً.</p>
        <button type="button" className="btn small ob-check-all" disabled={!props.connected || props.checking} onClick={checkAll}>
          {props.checking ? "جارٍ الفحص…" : "تحقق من الكل"}
        </button>
      </div>

      <div className="ob-tools">
        <ToolBox id="gh" title="GitHub" logo={<Ico d={GH_LOGO} size={26} />} card={githubCard(props.github)} busy={ghBusy} onRecheck={() => (send({ type: "github-status-get" }), setGhAsked(Date.now()))} />
        <ToolBox id="claude" title="Claude" logo={<EngineLogo engine="claude-code" size={26} />} card={claude} busy={props.checking} onRecheck={() => send({ type: "check-engines" })}>
          {claude.tone !== "ok" && props.claudeAuth && (
            <details className="ob-claude-auth" open={st("claude-code")?.state === "needs-api-key" || undefined}>
              <summary>تسجيل الدخول أو مفتاح API</summary>
              <ClaudeSection auth={props.claudeAuth} keyTest={props.keyTest} onClearKeyTest={props.onClearKeyTest} connected={props.connected} send={send} />
            </details>
          )}
        </ToolBox>
        <ToolBox id="codex" title="Codex" logo={<EngineLogo engine="codex" size={26} />} card={engineCard(st("codex"))} busy={props.checking} onRecheck={() => send({ type: "check-engines" })} />
        <ToolBox id="cursor" title="Cursor" logo={<EngineLogo engine="cursor" size={26} />} card={{ tone: "idle", label: "قريباً" }} busy={false} soon />
      </div>

      <footer className="ob-actions">
        <button type="button" className="btn large" onClick={props.onBack}>
          السابق
        </button>
        <button type="button" className="btn primary large" onClick={props.onNext}>
          التالي
        </button>
      </footer>
    </div>
  );
}

/* ─────────────── الخطوة 3: الجاهزية ─────────────── */

function Mark({ status }: { status: ReadinessItem["status"] }) {
  const label = status === "ok" ? "تم" : status === "warn" ? "اختياري" : status === "err" ? "مطلوب" : "جارٍ الفحص";
  return (
    <span className={`ob-mark ${status}`} role="img" aria-label={label}>
      {status === "ok" ? <IconCheck size={14} /> : status === "warn" ? <IconWarn size={14} /> : status === "err" ? <Ico d="M7 7l10 10M17 7 7 17" size={14} /> : <span className="ob-dot" />}
    </span>
  );
}

function StepReady(props: OnboardingProps & { ev: OnboardingEvent; at: number; headRef: HeadRef; onBack: () => void; onJump: (s: OnboardingStep) => void }) {
  const { send, engines, ev } = props;
  const [perm, setPerm] = useState<NotifPermission>(notifPermission);
  const [picking, setPicking] = useState(false);
  const [completingAt, setCompletingAt] = useState(0);
  const st = (id: string) => engines?.statuses.find((s) => s.engine === id);

  // حالة الإذن تتغيّر من إعدادات المتصفح: نعيد قراءتها لما ترجع النافذة
  useEffect(() => {
    const read = () => setPerm(notifPermission());
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, []);

  // «ابدأ» نجح: الخادم بث حالة فيها completedAt بعد طلبنا
  useEffect(() => {
    if (completingAt && props.at >= completingAt && ev.state.completedAt && !ev.error) props.onDone();
  }, [completingAt, props.at]); // eslint-disable-line react-hooks/exhaustive-deps
  const startError = completingAt && props.at >= completingAt ? ev.error : undefined;

  const items = readiness({
    profile: ev.profile,
    git: engines?.git,
    checked: !!engines,
    github: props.github,
    claude: st("claude-code"),
    codex: st("codex"),
    dataDir: ev.dataDir,
    dataDirWritable: ev.dataDirWritable,
    notify: perm,
    projectsDir: ev.state.projectsDir,
  });
  const summary = readinessSummary(items);

  const requestNotify = async () => {
    if (typeof Notification === "undefined") return;
    const p = await Notification.requestPermission();
    setPerm(p as NotifPermission);
    if (p === "granted") props.onAlerts({ ...props.alerts, notify: true });
  };

  const fixButton = (it: ReadinessItem) => {
    const f = it.fix;
    if (!f) return null;
    switch (f.kind) {
      case "step":
        return (
          <button type="button" className="btn small" onClick={() => props.onJump(f.step)}>
            {f.label}
          </button>
        );
      case "notify":
        return (
          <button type="button" className="btn small" onClick={() => void requestNotify()}>
            طلب الإذن
          </button>
        );
      case "folder":
        return (
          <button type="button" className="btn small" disabled={!props.connected} onClick={() => setPicking(true)}>
            {f.label}
          </button>
        );
      case "recheck":
        return (
          <button type="button" className="btn small" disabled={!props.connected} onClick={() => send({ type: "onboarding-get" })}>
            إعادة الفحص
          </button>
        );
      case "git":
        return (
          <button type="button" className="btn small" disabled={!props.connected || props.checking} onClick={() => send({ type: "check-engines" })}>
            {props.checking ? "جارٍ الفحص…" : "إعادة الفحص"}
          </button>
        );
    }
  };

  return (
    <div className="ob-step-body" aria-labelledby="ob-h3">
      <div className="ob-head">
        <h1 id="ob-h3" ref={props.headRef} tabIndex={-1}>
          الجاهزية
        </h1>
        <p className="muted">نظرة أخيرة قبل البدء. Git وحده مطلوب، والباقي تقدر تكمله بعدين.</p>
      </div>

      <ul className="card ob-checklist" aria-label="قائمة الجاهزية">
        {items.map((it) => (
          <li key={it.id} className={`ob-check ${it.status}`} data-check={it.id}>
            <Mark status={it.status} />
            <div className="ob-check-text">
              <strong>
                {it.label}
                {it.blocking && it.status !== "ok" && <span className="ob-required"> (مطلوب)</span>}
              </strong>
              <span className="muted small-text">
                {it.id === "datadir" || it.id === "projects" || it.id === "git" ? <bdi dir={it.status === "ok" ? "ltr" : undefined}>{it.detail}</bdi> : it.detail}
              </span>
              {it.id === "git" && it.status === "err" && (
                <div className="ob-git-fix">
                  <a className="btn small primary" href={GIT_DOWNLOAD_URL} target="_blank" rel="noreferrer noopener">
                    تنزيل Git
                  </a>
                  <span className="muted small-text">أو في الطرفية:</span>
                  <div className="cmd-row">
                    <code dir="ltr">{GIT_INSTALL}</code>
                    <CopyButton text={GIT_INSTALL} />
                  </div>
                </div>
              )}
            </div>
            <div className="ob-check-fix">{fixButton(it)}</div>
          </li>
        ))}
      </ul>

      <p className={`ob-summary ${summary.canStart ? (summary.remaining ? "warn" : "ok") : "err"}`} role="status" aria-live="polite">
        {summary.text}
      </p>
      {startError && (
        <p className="form-error" role="alert">
          {startError}
        </p>
      )}

      <footer className="ob-actions">
        <button type="button" className="btn large" onClick={props.onBack}>
          السابق
        </button>
        <button
          type="button"
          className="btn primary large"
          disabled={!summary.canStart || !props.connected || (!!completingAt && !startError)}
          aria-describedby={!summary.canStart ? "ob-start-why" : undefined}
          onClick={() => {
            setCompletingAt(Date.now());
            send({ type: "onboarding-complete" });
          }}
        >
          ابدأ
        </button>
        {!summary.canStart && (
          <span id="ob-start-why" className="sr-only">
            {summary.text}
          </span>
        )}
      </footer>

      <FolderPicker
        open={picking}
        initialPath={ev.state.projectsDir ?? ""}
        listing={props.dirListing}
        requestList={(path) => send({ type: "list-dir", path })}
        chooseLabel="اختيار هذا المجلد"
        onClose={() => setPicking(false)}
        onChoose={(path) => {
          send({ type: "onboarding-save", projectsDir: path });
          setPicking(false);
        }}
      />
    </div>
  );
}
