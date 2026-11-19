import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { validateProfile, type EngineStatus, type OnboardingEvent } from "@kecode/shared";
import { Onboarding, type OnboardingProps } from "../src/Onboarding";
import { hashFor, parseHash } from "../src/nav";
import { ONBOARDING_COMMANDS, engineCard, firstRunRedirect, githubCard, initialStep, needsOnboarding, readiness, readinessSummary, type ReadinessInput } from "../src/onboardingModel";
import { AboutCard, SettingsPage } from "../src/Settings";
import { CREDITS } from "../src/brand";
import type { EnginesInfo } from "../src/useServer";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

const ev = (over: Partial<OnboardingEvent> = {}, state: Partial<OnboardingEvent["state"]> = {}): OnboardingEvent => ({
  type: "onboarding",
  state: { step: 1, ...state },
  profile: null,
  dataDir: "C:\\Users\\me\\AppData\\Local\\Kecode",
  dataDirWritable: true,
  forced: false,
  ...over,
});

const ready = (engine: EngineStatus["engine"]): EngineStatus => ({ engine, state: "ready", version: "1.0.0" });
const engines = (git: boolean, statuses: EngineStatus[] = [ready("claude-code")]): EnginesInfo => ({ statuses, checkedAt: 1, git: git ? { installed: true, version: "2.45.0" } : { installed: false, message: "git غير مثبّت على هذا الجهاز." } });

function render(e: OnboardingEvent | null, over: Partial<OnboardingProps> = {}) {
  const sent: unknown[] = [];
  const props: OnboardingProps = {
    ob: e ? { ev: e, at: 1 } : null,
    engines: engines(true),
    checking: false,
    github: { type: "github-status", state: "ready", login: "octo" },
    claudeAuth: { info: { mode: "claudeLogin", keySaved: false }, at: 0 },
    keyTest: null,
    onClearKeyTest: () => {},
    connected: true,
    send: (c) => (sent.push(c), true),
    theme: "dark",
    onTheme: () => {},
    alerts: { sound: true, volume: 0.5, notify: false },
    onAlerts: () => {},
    dirListing: null,
    onDone: () => {},
    ...over,
  };
  return { html: renderToStaticMarkup(createElement(Onboarding, props)), sent };
}

const button = (html: string, label: string) => {
  const end = html.indexOf(`>${label}</button>`);
  return end < 0 ? null : html.slice(html.lastIndexOf("<button", end), end + 1);
};

describe("التوجيه عند أول تشغيل", () => {
  it("#/welcome مسار مستقل خارج القائمة", () => {
    expect(parseHash("#/welcome")).toEqual({ page: "welcome" });
    expect(hashFor({ page: "welcome" })).toBe("#/welcome");
  });
  it("بدون completedAt → الإعداد؛ مع completedAt → يبقى على نظرة عامة", () => {
    expect(firstRunRedirect(ev(), "overview", false)).toBe("welcome");
    expect(firstRunRedirect(ev({}, { completedAt: 5 }), "overview", false)).toBeNull();
    expect(needsOnboarding(ev({}, { completedAt: 5 }))).toBe(false);
  });
  it("KECODE_ONBOARDING=1 يجبر الإعداد حتى بعد الإكمال", () => {
    expect(firstRunRedirect(ev({ forced: true }, { completedAt: 5 }), "overview", false)).toBe("welcome");
  });
  it("القرار مرة وحدة: بعد ما تقرر، وقبل وصول الحالة، وعلى #/welcome نفسه ما فيه توجيه", () => {
    expect(firstRunRedirect(ev(), "overview", true)).toBeNull();
    expect(firstRunRedirect(null, "overview", false)).toBeNull();
    expect(firstRunRedirect(ev(), "welcome", false)).toBeNull();
  });
  it("ملء الشاشة: بدون الشريط العلوي والجانبي", () => {
    const { html } = render(ev());
    expect(html).toContain('data-page="welcome"');
    expect(html).not.toMatch(/vx-top-nav|vx-sidebar|vx-shell/);
  });
  it("المظهر: زر الشمس/القمر نفسه اللي في الشريط الجانبي، بدل «داكن / فاتح»", () => {
    const { html } = render(ev());
    expect(html).toMatch(/class="vx-side-button theme-selected vx-theme-toggle"[^>]*aria-label="التبديل إلى الفاتح"/);
    expect(html).not.toMatch(/radiogroup|>داكن<|>فاتح</);
  });
});

describe("يكمل من حيث وقف", () => {
  it("الخطوة المحفوظة هي اللي تنفتح", () => {
    expect(initialStep(ev({}, { step: 2 }))).toEqual({ step: 2, furthest: 2 });
    expect(render(ev({ profile: { name: "صالح", email: "s@example.com" } }, { step: 2 })).html).toContain("ربط الأدوات");
    expect(render(ev({ profile: { name: "صالح", email: "s@example.com" } }, { step: 3 })).html).toContain("قائمة الجاهزية");
  });
  it("الملف الشخصي المحفوظ يعبّي النموذج", () => {
    const { html } = render(ev({ profile: { name: "صالح المالكي", email: "s@example.com" } }));
    expect(html).toContain('value="صالح المالكي"');
    expect(html).toContain('value="s@example.com"');
  });
  it("قبل وصول الحالة: تحميل بدل خطوة", () => {
    expect(render(null).html).toContain("جارٍ التحميل");
  });
  it("مؤشر الخطوات: الحالية aria-current، واللي بعدها معطّلة", () => {
    const { html } = render(ev());
    expect(html).toContain('aria-current="step"');
    expect(button(html, "الربط")).toBeNull(); // النص داخل span؛ نتحقق بالعدد
    expect((html.match(/<button type="button" disabled=""/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });
});

describe("نموذج الملف الشخصي", () => {
  it("الاسم مطلوب و2–60 حرفاً (بعد قص المسافات)", () => {
    expect(validateProfile({ name: "", email: "a@b.co" }).name).toMatch(/مطلوب/);
    expect(validateProfile({ name: "  ص ", email: "a@b.co" }).name).toMatch(/2/);
    expect(validateProfile({ name: "ص".repeat(61), email: "a@b.co" }).name).toMatch(/60/);
    expect(validateProfile({ name: "صا", email: "a@b.co" })).toEqual({});
    expect(validateProfile({ name: "ص".repeat(60), email: "a@b.co" })).toEqual({});
  });
  it("البريد مطلوب وبصيغة صحيحة", () => {
    expect(validateProfile({ name: "صالح", email: "" }).email).toMatch(/مطلوب/);
    for (const bad of ["a", "a@b", "a@@b.co", "a b@c.co", "@b.co", "a@.co"]) expect(validateProfile({ name: "صالح", email: bad }).email).toBeTruthy();
    for (const ok of ["a@b.co", "me.name+x@sub.example.sa"]) expect(validateProfile({ name: "صالح", email: ok })).toEqual({});
  });
  it("الحقول مطلوبة ومربوطة بعناوينها، وملاحظة الخصوصية تحت النموذج", () => {
    const { html } = render(ev());
    expect(html).toContain('for="ob-name"');
    expect(html).toContain('for="ob-email"');
    expect(html.match(/aria-required="true"/g)).toHaveLength(2);
    expect(html).toContain("تُحفظ على جهازك فقط ولا تُرسل لأي جهة.");
  });
  it("الترحيب: الشعار والعنوان والجملة والمزايا الأربع والاعتمادات", () => {
    const { html } = render(ev());
    for (const t of ["مرحباً بك في Kecode", "أدر مشاريعك البرمجية بالوكلاء، بأمان، وبالعربي", "التحكم والأمان", "وكلاء بالتوازي", "المهام والتخطيط", "واجهة عربية كاملة", "من تطوير Oluza", "صالح المالكي", "@swi323"]) expect(html).toContain(t);
  });
});

describe("ربط الأدوات", () => {
  it("GitHub: غير مثبّت / غير مسجّل / متصل مع اسم الحساب", () => {
    expect(githubCard({ type: "github-status", state: "missing" })).toMatchObject({ tone: "warn", command: "winget install GitHub.cli" });
    expect(githubCard({ type: "github-status", state: "logged-out" })).toMatchObject({ command: "gh auth login" });
    expect(githubCard({ type: "github-status", state: "ready", login: "octo" })).toMatchObject({ tone: "ok", detail: "octo" });
  });
  it("المحرّكات من فحص المحرّكات: أوامر التثبيت والدخول مع النسخ", () => {
    expect(engineCard({ engine: "codex", state: "not-installed", installCommand: "npm i -g @openai/codex" })).toMatchObject({ label: "غير مثبّت", command: "npm i -g @openai/codex" });
    expect(engineCard({ engine: "codex", state: "needs-login", loginCommand: "codex login" })).toMatchObject({ command: "codex login" });
    expect(engineCard(undefined).tone).toBe("idle");
  });
  it("البطاقات الجاهزة تعرض تفاصيل بدل الفراغ", () => {
    const facts = (c: { facts?: { label: string; value: string }[] }) => Object.fromEntries((c.facts ?? []).map((f) => [f.label, f.value]));
    expect(facts(engineCard({ engine: "claude-code", state: "ready", version: "2.1.300", auth: "claudeLogin", account: "me@example.com" }))).toEqual({ الدخول: "حساب Claude", الحساب: "me@example.com", الإصدار: "v2.1.300" });
    // بالمفتاح: بريد حساب الأداة ما يخص هذا الاتصال
    expect(facts(engineCard({ engine: "claude-code", state: "ready", version: "2.1.300", auth: "apiKey", account: "me@example.com" }))).toEqual({ الدخول: "مفتاح API", الإصدار: "v2.1.300" });
    expect(facts(engineCard({ engine: "codex", state: "ready", version: "0.162.1", loginVia: "account" }))).toEqual({ الإصدار: "v0.162.1", الدخول: "حساب ChatGPT" });
    expect(facts(githubCard({ type: "github-status", state: "ready", login: "octo", scopes: ["repo", "read:org"] }))).toEqual({ الحساب: "octo", الصلاحيات: "repo, read:org" });
    expect(engineCard({ engine: "codex", state: "not-installed" }).facts).toBeUndefined();
    // المسار المحلول يظهر (LTR، صغير) حتى لو الأداة ما سجّلت دخول
    expect(engineCard({ engine: "codex", state: "needs-login", path: "C:\npm\codex.cmd" }).facts).toEqual([{ label: "المسار", value: "C:\npm\codex.cmd", ltr: true, small: true }]);
    expect(githubCard({ type: "github-status", state: "ready", login: "octo", path: "/opt/homebrew/bin/gh" }).facts?.at(-1)).toMatchObject({ label: "المسار", value: "/opt/homebrew/bin/gh", ltr: true });
  });
  it("Cursor «قريباً» معطّل، «تحقق من الكل» موجود، و«التالي» دائماً مفعّل", () => {
    const { html } = render(ev({ profile: { name: "صالح", email: "s@example.com" } }, { step: 2 }), { engines: null, github: null });
    expect(html).toMatch(/class="card ob-tool soon"[^>]*aria-disabled="true"/);
    expect(html).toContain("قريباً");
    expect(button(html, "تحقق من الكل")).not.toBeNull();
    expect(button(html, "التالي")).not.toContain("disabled");
  });
  it("Claude غير جاهز: تسجيل الدخول أو المفتاح من نفس قسم الإعدادات", () => {
    const { html } = render(ev({}, { step: 2 }), { engines: engines(true, [{ engine: "claude-code", state: "needs-login", loginCommand: "claude" }]) });
    expect(html).toContain("تسجيل الدخول أو مفتاح API");
    expect(html).toContain('name="claude-auth"');
  });
});

describe("الجاهزية وGit المانع", () => {
  const base: ReadinessInput = {
    profile: { name: "صالح", email: "s@example.com" },
    git: { installed: true, version: "2.45.0" },
    checked: true,
    github: { type: "github-status", state: "ready", login: "octo" },
    claude: ready("claude-code"),
    codex: undefined,
    dataDir: "D",
    dataDirWritable: true,
    notify: "granted",
    projectsDir: "C:\\dev",
  };
  it("كل شي جاهز → «جاهز للبدء»", () => {
    expect(readinessSummary(readiness(base))).toEqual({ canStart: true, remaining: 0, text: "جاهز للبدء" });
  });
  it("بدون git: «ابدأ» ممنوع مهما كان الباقي", () => {
    const items = readiness({ ...base, git: { installed: false } });
    expect(items.find((i) => i.id === "git")).toMatchObject({ status: "err", blocking: true });
    expect(readinessSummary(items).canStart).toBe(false);
  });
  it("قبل وصول الفحص: ممنوع أيضاً (جارٍ الفحص)", () => {
    expect(readinessSummary(readiness({ ...base, checked: false, git: undefined }))).toMatchObject({ canStart: false, text: "جارٍ فحص الجاهزية…" });
  });
  it("محرّك واحد جاهز يكفي؛ بدون محرّك ⚠ مسموح مع شرح", () => {
    expect(readiness({ ...base, claude: undefined, codex: ready("codex") }).find((i) => i.id === "engines")?.status).toBe("ok");
    const none = readiness({ ...base, claude: { engine: "claude-code", state: "needs-login" }, codex: undefined });
    const eng = none.find((i) => i.id === "engines")!;
    expect(eng.status).toBe("warn");
    expect(eng.detail).toMatch(/تحتاج Claude أو Codex/);
    expect(readinessSummary(none)).toMatchObject({ canStart: true, remaining: 1, text: "باقي خطوة اختيارية واحدة" });
  });
  it("الخطوات الاختيارية تنعد", () => {
    const s = readinessSummary(readiness({ ...base, github: { type: "github-status", state: "missing" }, notify: "default", projectsDir: undefined }));
    expect(s).toMatchObject({ canStart: true, remaining: 3, text: "باقي 3 خطوات اختيارية" });
  });
  it("زر «ابدأ» معطّل بدون git ورابط التثبيت ظاهر؛ مفعّل مع git", () => {
    const profile = { name: "صالح", email: "s@example.com" };
    const blocked = render(ev({ profile }, { step: 3 }), { engines: engines(false) }).html;
    expect(button(blocked, "ابدأ")).toContain("disabled");
    expect(blocked).toContain("https://git-scm.com/downloads/win");
    expect(blocked).toContain("winget install --id Git.Git -e");
    const ok = render(ev({ profile }, { step: 3 })).html;
    expect(button(ok, "ابدأ")).not.toContain("disabled");
  });
  it("أزرار الإصلاح: الإشعارات تطلب الإذن، والمجلد يفتح الاختيار", () => {
    const items = readiness({ ...base, notify: "default", projectsDir: undefined });
    expect(items.find((i) => i.id === "notify")?.fix).toEqual({ kind: "notify" });
    expect(items.find((i) => i.id === "projects")?.fix).toMatchObject({ kind: "folder" });
    expect(readiness({ ...base, github: null }).find((i) => i.id === "github")?.fix).toMatchObject({ kind: "step", step: 2 });
  });
});

describe("لا شي يطلع للشبكة من الإعداد الأول", () => {
  const files = ["../src/Onboarding.tsx", "../src/onboardingModel.ts", "../../../packages/shared/src/onboarding.ts", "../../server/src/onboarding.ts"];
  it("ما فيه fetch ولا XHR ولا sendBeacon ولا WebSocket جديد ولا فحص تحديث", () => {
    for (const f of files) {
      const src = read(f).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      expect(src, f).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|sendBeacon|new\s+WebSocket|EventSource|checkForUpdate|node:https?|from "https?"|net\.connect/);
    }
  });
  it("كل الأوامر المرسلة من الصفحة للخادم المحلي ومن القائمة المسموحة", () => {
    const src = read("../src/Onboarding.tsx");
    const types = [...src.matchAll(/send\(\{\s*type:\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(types.length).toBeGreaterThan(0);
    for (const t of types) expect(ONBOARDING_COMMANDS as readonly string[]).toContain(t);
  });
  it("الرابط الخارجي الوحيد صفحة تنزيل git ويفتحه المستخدم بنفسه", () => {
    const src = read("../src/onboardingModel.ts") + read("../src/Onboarding.tsx");
    expect([...new Set(src.match(/https?:\/\/[^\s"'`)]+/g))]).toEqual(["https://git-scm.com/downloads/win"]);
  });
});

describe("إعادة الإعداد من الإعدادات", () => {
  it("زر «إعادة الإعداد» في الإعدادات", () => {
    const html = renderToStaticMarkup(
      createElement(SettingsPage, {
        sessions: [],
        engines: null,
        checking: false,
        theme: "dark",
        onTheme: () => {},
        alerts: { sound: true, volume: 0.5, notify: false },
        onAlerts: () => {},
        notifTypes: { approvals: true, questions: true, done: true, errors: true, tasks: true } as never,
        onNotifTypes: () => {},
        onRecheck: () => {},
        claudeAuth: null,
        keyTest: null,
        onClearKeyTest: () => {},
        connected: true,
        send: () => true,
        brain: null,
        onRerunOnboarding: () => {},
      }),
    );
    expect(button(html, "إعادة الإعداد")).not.toBeNull();
    expect(html).toContain("@swi323");
  });
  it("بعد الإكمال تبدأ من الخطوة الأولى وكل الخطوات مفتوحة", () => {
    expect(initialStep(ev({}, { step: 3, completedAt: 9 }))).toEqual({ step: 1, furthest: 3 });
    const { html } = render(ev({ profile: { name: "صالح", email: "s@example.com" } }, { step: 3, completedAt: 9 }));
    expect(html).toContain("مرحباً بك في Kecode");
  });
});

describe("الاعتمادات في «حول»", () => {
  it("الموقع والتواصل ما يظهرون وهم فاضيين (بدون «قريباً»)", () => {
    const html = renderToStaticMarkup(createElement(AboutCard));
    expect(html).toContain(CREDITS.developer);
    expect(html).not.toMatch(/الموقع:|التواصل:|قريباً/);
  });
});
