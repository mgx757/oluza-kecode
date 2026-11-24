import { validateProfile, type EngineStatus, type GitStatus, type OnboardingEvent, type OnboardingStep, type UserProfile } from "@seework/shared";
import type { GithubStatus } from "./githubModel";

/** الإعداد الأول: منطق بلا واجهة (التوجيه، حالات البطاقات، قائمة الجاهزية) */

/** يفتح الإعداد عند التشغيل؟ ما اكتمل بعد، أو SEEWORK_ONBOARDING=1 */
export const needsOnboarding = (ev: Pick<OnboardingEvent, "state" | "forced"> | null): boolean => !!ev && (ev.forced || !ev.state.completedAt);

/**
 * التوجيه عند التشغيل: أول حالة توصل من الخادم تقرر مرة وحدة. ما نسحب المستخدم لو فتح رابطاً غير الصفحة الافتراضية
 * بنفسه بعد ما اكتمل الإعداد؛ قبل الإكمال (أو مع الإجبار) الإعداد يفتح مهما كان الرابط.
 */
export function firstRunRedirect(ev: Pick<OnboardingEvent, "state" | "forced"> | null, page: string, decided: boolean): "welcome" | null {
  if (decided || !ev || page === "welcome") return null;
  return needsOnboarding(ev) ? "welcome" : null;
}

/** من أين يبدأ: يكمل من الخطوة المحفوظة؛ بعد الإكمال (إعادة الإعداد) من الأول وكل الخطوات مفتوحة */
export function initialStep(ev: Pick<OnboardingEvent, "state">): { step: OnboardingStep; furthest: OnboardingStep } {
  return ev.state.completedAt ? { step: 1, furthest: 3 } : { step: ev.state.step, furthest: ev.state.step };
}

export type Tone = "ok" | "warn" | "err" | "idle";

export interface ToolCard {
  tone: Tone;
  label: string;
  /** سطر إضافي: الحساب أو الإصدار أو السبب */
  detail?: string;
  /** أمر طرفية مع زر نسخ */
  command?: string;
  commandTitle?: string;
  /** تفاصيل البطاقة الجاهزة (طريقة الدخول، الحساب، الإصدار، الصلاحيات) بدل الفراغ */
  facts?: CardFact[];
}

export interface CardFact {
  label: string;
  value: string;
  /** قيمة لاتينية (بريد، إصدار، صلاحيات): تُعرض من اليسار */
  ltr?: boolean;
  /** سطر ثانوي بخط أصغر (المسار) */
  small?: boolean;
}

/** مسار الأداة المحلول (يظهر في كل بطاقة عرفنا فيها مكان الأداة) */
const pathFact = (p: string | undefined): CardFact[] => (p ? [{ label: "المسار", value: p, ltr: true, small: true }] : []);

/** يضيف سطر المسار لبطاقة */
function withPath(card: ToolCard, p: string | undefined): ToolCard {
  const facts = [...(card.facts ?? []), ...pathFact(p)];
  return facts.length ? { ...card, facts } : card;
}

export const GH_INSTALL = "winget install GitHub.cli";
export const GH_LOGIN = "gh auth login";
export const GIT_INSTALL = "winget install --id Git.Git -e";
export const GIT_DOWNLOAD_URL = "https://git-scm.com/downloads/win";

export function githubCard(st: GithubStatus | null): ToolCard {
  const card = githubCardBase(st);
  return st ? withPath(card, st.path) : card;
}

function githubCardBase(st: GithubStatus | null): ToolCard {
  if (!st) return { tone: "idle", label: "جارٍ الفحص…" };
  if (st.error && st.state !== "ready") return { tone: "err", label: "تعذّر الفحص", detail: st.error };
  if (st.state === "missing") return { tone: "warn", label: "غير مثبّت", command: GH_INSTALL, commandTitle: "للتثبيت، شغّل في الطرفية:" };
  if (st.state === "logged-out") return { tone: "warn", label: "غير مسجّل", command: GH_LOGIN, commandTitle: "لتسجيل الدخول، شغّل في الطرفية:" };
  const facts: CardFact[] = [];
  if (st.login) facts.push({ label: "الحساب", value: st.login, ltr: true });
  if (st.scopes) facts.push(st.scopes.length ? { label: "الصلاحيات", value: st.scopes.join(", "), ltr: true } : { label: "الصلاحيات", value: "بدون صلاحيات إضافية" });
  return { tone: "ok", label: "جاهز", ...(st.login ? { detail: st.login } : {}), ...(facts.length ? { facts } : {}) };
}

/** تفاصيل محرّك جاهز: Claude = طريقة الدخول + البريد + الإصدار؛ Codex = الإصدار + طريقة الدخول */
export function engineFacts(st: EngineStatus): CardFact[] {
  const facts: CardFact[] = [];
  const version = st.version ? { label: "الإصدار", value: `v${st.version}`, ltr: true } : null;
  if (st.engine === "claude-code") {
    const viaKey = st.auth === "apiKey";
    facts.push({ label: "الدخول", value: viaKey ? "مفتاح API" : "حساب Claude" });
    if (!viaKey && st.account) facts.push({ label: "الحساب", value: st.account, ltr: true });
    if (version) facts.push(version);
  } else {
    if (version) facts.push(version);
    if (st.loginVia) facts.push({ label: "الدخول", value: st.loginVia === "apiKey" ? "مفتاح API" : "حساب ChatGPT" });
    if (st.account) facts.push({ label: "الحساب", value: st.account, ltr: true });
  }
  return facts;
}

/** حالة محرّك من فحص المحرّكات نفسه (المصدر الوحيد)؛ بدون فحص بعد = «جارٍ الفحص» */
export function engineCard(st: EngineStatus | undefined): ToolCard {
  if (!st) return { tone: "idle", label: "جارٍ الفحص…" };
  return withPath(engineCardBase(st), st.path);
}

function engineCardBase(st: EngineStatus): ToolCard {
  switch (st.state) {
    case "ready":
      return { tone: "ok", label: "جاهز", facts: engineFacts(st) };
    case "not-installed":
      return { tone: "warn", label: "غير مثبّت", command: st.installCommand, commandTitle: "للتثبيت، شغّل في الطرفية:" };
    case "needs-login":
      return { tone: "warn", label: "غير مسجّل", command: st.loginCommand, commandTitle: "لتسجيل الدخول، شغّل في الطرفية:" };
    case "needs-api-key":
      return { tone: "warn", label: "يحتاج مفتاح API", detail: st.message };
    case "unsupported":
      return { tone: "err", label: "إصدار غير مدعوم", detail: st.message, command: st.installCommand, commandTitle: "للتحديث، شغّل في الطرفية:" };
    case "unknown":
      return { tone: "warn", label: "غير معروف", detail: st.message, command: st.loginCommand, commandTitle: "جرّب تسجيل الدخول:" };
    default:
      return { tone: "err", label: "تعذّر الفحص", detail: st.message };
  }
}

export type NotifPermission = "granted" | "denied" | "default" | "unsupported";

export type ReadinessFix =
  | { kind: "step"; step: OnboardingStep; label: string }
  | { kind: "git" }
  | { kind: "notify" }
  | { kind: "folder"; label: string }
  | { kind: "recheck" };

export interface ReadinessItem {
  id: "profile" | "git" | "github" | "engines" | "datadir" | "notify" | "projects";
  label: string;
  status: "ok" | "warn" | "err" | "pending";
  detail: string;
  /** يمنع «ابدأ» لين يصير ok */
  blocking?: boolean;
  fix?: ReadinessFix;
}

export interface ReadinessInput {
  profile: UserProfile | null;
  git: GitStatus | undefined;
  /** فحص المحرّكات وصل؟ (git يجي معه) */
  checked: boolean;
  github: GithubStatus | null;
  claude: EngineStatus | undefined;
  codex: EngineStatus | undefined;
  dataDir: string;
  dataDirWritable: boolean;
  notify: NotifPermission;
  projectsDir: string | undefined;
}

const engineLine = (name: string, st: EngineStatus | undefined) => `${name}: ${engineCard(st).label}`;

export function readiness(i: ReadinessInput): ReadinessItem[] {
  const profileOk = !!i.profile && !Object.keys(validateProfile(i.profile)).length;
  const anyEngine = i.claude?.state === "ready" || i.codex?.state === "ready";
  const gh = githubCard(i.github);
  return [
    {
      id: "profile",
      label: "الملف الشخصي",
      status: profileOk ? "ok" : "warn",
      detail: profileOk ? i.profile!.name : "أدخل اسمك وبريدك (يبقون على جهازك).",
      ...(profileOk ? {} : { fix: { kind: "step", step: 1, label: "إكمال الملف" } as const }),
    },
    !i.checked
      ? { id: "git", label: "Git مثبّت", status: "pending", detail: "جارٍ الفحص…", blocking: true }
      : i.git?.installed
        ? { id: "git", label: "Git مثبّت", status: "ok", detail: i.git.version ? `v${i.git.version}` : "مثبّت" }
        : { id: "git", label: "Git مثبّت", status: "err", blocking: true, detail: i.git?.message ?? "SeeWork يحتاج git لنسخ الجلسات المعزولة ولقطات التراجع. ثبّته ثم أعد الفحص.", fix: { kind: "git" } },
    {
      id: "github",
      label: "GitHub",
      status: gh.tone === "ok" ? "ok" : i.github ? "warn" : "pending",
      detail: gh.tone === "ok" ? `متصل${gh.detail ? ` كـ ${gh.detail}` : ""}` : `${gh.label}. اختياري: للاستيراد وطلبات الدمج.`,
      ...(gh.tone === "ok" ? {} : { fix: { kind: "step", step: 2, label: "ربط GitHub" } as const }),
    },
    {
      id: "engines",
      label: "Claude أو Codex",
      status: !i.checked ? "pending" : anyEngine ? "ok" : "warn",
      detail: anyEngine
        ? `${engineLine("Claude", i.claude)} · ${engineLine("Codex", i.codex)}`
        : `ما فيه محرّك جاهز بعد. تقدر تبدأ وتستكشف، بس الجلسات والمهام تحتاج Claude أو Codex جاهز. (${engineLine("Claude", i.claude)} · ${engineLine("Codex", i.codex)})`,
      ...(anyEngine ? {} : { fix: { kind: "step", step: 2, label: "ربط محرّك" } as const }),
    },
    i.dataDirWritable
      ? { id: "datadir", label: "مجلد البيانات قابل للكتابة", status: "ok", detail: i.dataDir }
      : { id: "datadir", label: "مجلد البيانات قابل للكتابة", status: "err", detail: `ما نقدر نكتب في ${i.dataDir}. الإعدادات والجلسات ما راح تنحفظ. تأكد من الصلاحيات أو حدد SEEWORK_DATA_DIR.`, fix: { kind: "recheck" } },
    {
      id: "notify",
      label: "التنبيهات",
      status: i.notify === "granted" ? "ok" : "warn",
      detail:
        i.notify === "granted"
          ? "مسموحة: نبّهك لما يحتاج وكيل موافقتك."
          : i.notify === "denied"
            ? "المتصفح مانعها. فعّلها من إعدادات الموقع في المتصفح."
            : i.notify === "unsupported"
              ? "المتصفح ما يدعم الإشعارات."
              : "اختياري: إشعار لما يحتاج وكيل موافقتك والنافذة مو ظاهرة.",
      ...(i.notify === "default" ? { fix: { kind: "notify" } as const } : {}),
    },
    {
      id: "projects",
      label: "مجلد المشاريع الافتراضي",
      status: i.projectsDir ? "ok" : "warn",
      detail: i.projectsDir ?? "اختياري: منه يبدأ متصفح المجلدات والنسخ من GitHub.",
      fix: { kind: "folder", label: i.projectsDir ? "تغيير" : "اختيار مجلد" },
    },
  ];
}

export interface ReadinessSummary {
  canStart: boolean;
  /** عدد الخطوات الاختيارية الباقية (غير ok وغير مانعة) */
  remaining: number;
  text: string;
}

const STEPS_WORD = (n: number) => (n === 1 ? "خطوة اختيارية واحدة" : n === 2 ? "خطوتان اختياريتان" : n <= 10 ? `${n} خطوات اختيارية` : `${n} خطوة اختيارية`);

export function readinessSummary(items: ReadinessItem[]): ReadinessSummary {
  const blocked = items.filter((x) => x.blocking && x.status !== "ok");
  const remaining = items.filter((x) => !x.blocking && x.status !== "ok").length;
  if (blocked.length) {
    const pending = blocked.every((x) => x.status === "pending");
    return { canStart: false, remaining, text: pending ? "جارٍ فحص الجاهزية…" : "ثبّت Git أولاً، ثم أعد الفحص." };
  }
  return { canStart: true, remaining, text: remaining ? `باقي ${STEPS_WORD(remaining)}` : "جاهز للبدء" };
}

/** إذن الإشعارات الحالي (بدون طلب) */
export function notifPermission(): NotifPermission {
  try {
    return typeof Notification === "undefined" ? "unsupported" : (Notification.permission as NotifPermission);
  } catch {
    return "unsupported";
  }
}

/** الأوامر المسموحة للإعداد الأول: كلها للخادم المحلي (WebSocket على localhost) */
export const ONBOARDING_COMMANDS = ["onboarding-get", "onboarding-save", "onboarding-complete", "check-engines", "github-status-get", "list-dir", "set-claude-auth", "save-claude-key", "delete-claude-key", "test-claude-key"] as const;
