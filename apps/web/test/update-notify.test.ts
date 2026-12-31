import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientCommand, ServerEvent, UpdateInfo } from "@seework/shared";
import { Sidebar } from "../src/Sidebar";
import { UpdatePanel } from "../src/Updates";
import { InstallPrompt, WhatsNew } from "../src/UpdatePrompts";
import { SwAbout } from "../src/seework/AboutPage";
import { notifyVersion, openReleasePage, outdatedEngines, updateErrorText } from "../src/updateModel";
import { openNotice, updateNotice } from "../src/seework/Shell";
import { emptyState, reducer } from "../src/useServer";

const PAGE = "https://github.com/mgx757/seework-releases/releases/tag/v0.3.0";
const SHA = "c".repeat(64);

const info = (over: Partial<UpdateInfo> = {}): UpdateInfo => ({
  current: "0.2.0",
  autoCheck: true,
  autoDownload: true,
  beta: false,
  checking: false,
  checkedAt: Date.UTC(2026, 11, 10, 9, 0),
  latest: { version: "0.3.0", publishedAt: "2026-12-10T08:00:00Z", notes: "### جديد\n- شي <img src=x onerror=alert(1)>", url: PAGE, sha256: SHA },
  available: true,
  skipped: [],
  ...over,
});

/** نافذة وهمية: window.open وجسر preload اختياري */
const fakeWindow = (bridge?: (url: string) => Promise<boolean>) => {
  const open = vi.fn();
  return { win: { open, ...(bridge ? { seework: { openReleasePage: bridge } } : {}) } as unknown as Window, open };
};

afterEach(() => vi.unstubAllGlobals());

describe("فتح صفحة الإصدار", () => {
  it("رابط من دومين آخر أو مستودع ثاني: ما ينفتح شي، لا عبر Electron ولا window.open", async () => {
    const bridge = vi.fn(async () => true);
    const { win, open } = fakeWindow(bridge);
    for (const url of ["https://evil.example/mgx757/seework-releases/releases", "https://github.com/mgx757/seework/releases", "http://github.com/mgx757/seework-releases", "javascript:alert(1)"]) {
      expect(await openReleasePage(url, win)).toBe(false);
    }
    expect(bridge).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it("في Electron: عبر preload، والنتيجة من العملية الرئيسية", async () => {
    const bridge = vi.fn(async () => true);
    const { win, open } = fakeWindow(bridge);
    expect(await openReleasePage(PAGE, win)).toBe(true);
    expect(bridge).toHaveBeenCalledWith(PAGE);
    expect(open).not.toHaveBeenCalled();
    // العملية الرئيسية رفضت أو فشل الاستدعاء
    expect(await openReleasePage(PAGE, fakeWindow(async () => false).win)).toBe(false);
    expect(await openReleasePage(PAGE, fakeWindow(() => Promise.reject(new Error("x"))).win)).toBe(false);
  });

  it("في المتصفح بدون preload: window.open بدون opener", async () => {
    const { win, open } = fakeWindow();
    expect(await openReleasePage(PAGE, win)).toBe(true);
    expect(open).toHaveBeenCalledWith(PAGE, "_blank", "noopener,noreferrer");
  });
});

describe("متى نشعر بالإصدار", () => {
  it("بس لما available، و«ذكّرني لاحقاً» يخفيه لنفس الرقم فقط", () => {
    expect(notifyVersion(info(), null)).toBe("0.3.0");
    expect(notifyVersion(info({ available: false }), null)).toBeNull();
    expect(notifyVersion(info(), "0.3.0")).toBeNull();
    expect(notifyVersion(info(), "0.2.9")).toBe("0.3.0");
    expect(notifyVersion(null, null)).toBeNull();
  });

  it("الـ reducer ما يتأثر بحدث updates (الحالة خارج الجلسات)", () => {
    const s = emptyState();
    expect(reducer(s, { type: "event", event: { type: "updates", info: info() } satisfies ServerEvent })).toBe(s);
  });
});

describe("لوحة الإصدار الجديد", () => {
  const render = (i = info(), engines = undefined as Parameters<typeof UpdatePanel>[0]["engines"]) =>
    renderToStaticMarkup(createElement(UpdatePanel, { info: i, engines, send: () => true, onRemindLater: () => {}, onClose: () => {} }));

  it("الإصدارين، والتاريخ، والملاحظات نصاً (HTML مهرّب)، وSHA256 مع نسخ، والأزرار الثلاثة", () => {
    const html = render();
    expect(html).toContain("0.2.0");
    expect(html).toContain("0.3.0");
    expect(html).toContain("2026");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<img");
    expect(html).toContain(SHA);
    expect(html).toContain("نسخ");
    for (const label of ["تنزيل", "ذكّرني لاحقًا", "تخطَّ هذا الإصدار"]) expect(html).toContain(label);
  });

  it("بدون SHA ما يظهر قسمه؛ والمحرّك الأقدم من الحد الأدنى يظهر في سطر", () => {
    const i = info();
    delete i.latest!.sha256;
    expect(render(i)).not.toContain("SHA256");
    const html = render(info(), [{ engine: "codex", state: "unsupported", version: "0.130.0" }, { engine: "claude-code", state: "ready", version: "2.0.0" }]);
    expect(html).toContain("أقدم من أقل إصدار مدعوم");
    expect(html).toContain("Codex");
    expect(html).toContain("0.130.0");
    expect(html).not.toContain("2.0.0");
  });

  it("outdatedEngines: من حالة unsupported بس", () => {
    expect(outdatedEngines([{ engine: "opencode", state: "unsupported", version: "2.4.3" }, { engine: "codex", state: "not-installed" }])).toEqual([{ label: "OpenCode", version: "2.4.3" }]);
    expect(outdatedEngines(undefined)).toEqual([]);
  });
});

describe("قسم التحديثات في «حول»", () => {
  const render = (i: UpdateInfo | null, connected = true) =>
    renderToStaticMarkup(createElement(SwAbout, { info: i, updater: { phase: "idle" }, running: 0, connected, send: (_c: ClientCommand) => true }));

  it("التحقق التلقائي، و«تحقق الآن»، وآخر وقت تحقق، والإصدار الجديد", () => {
    const html = render(info({ available: false }));
    expect(html).toContain("تحقق الآن");
    expect(html).toContain("لديك آخر إصدار");
    expect(html).toMatch(/role="switch"[^>]*checked=""/);
    expect(html).toContain("آخر تحقق");
  });

  it("إصدار جديد: يطلع في «حول» ومعه تنزيله، وبدونه ما يطلع", () => {
    const page = (i: UpdateInfo) => renderToStaticMarkup(createElement(SwAbout, { info: i, updater: { phase: "idle" }, running: 0, connected: true, send: () => true }));
    expect(page(info())).toContain("0.3.0");
    expect(page(info())).toContain("تنزيل");
    expect(page(info())).toContain("Saleh Almalki");
    expect(page(info())).toContain("data-new");
    // ملاحظات إصدار ثاني ما تنعرض على أنها نسخته
    expect(page(info({ available: false }))).not.toMatch(/data-new|وش الجديد/);
    expect(page(info({ available: false, current: "0.3.0" }))).toContain("ما الجديد في");
  });

  it("نسخة المتجر: بدون تحقق ولا خيارات تحديث، والإبلاغ والخصوصية موجودين", () => {
    const html = render(info({ store: true, available: false }));
    expect(html).toContain("يتحدّث تلقائياً من متجر مايكروسوفت");
    expect(html).not.toMatch(/تحقق الآن|role="switch"|seework-releases/);
    expect(html).toContain("/issues/new");
    expect(html).toContain("/docs/privacy.md");
  });

  it("النافذتين: تثبيت أو لاحقاً ومعها تنبيه المحادثات الشغّالة، وملاحظات الإصدار بدون HTML", () => {
    const noop = () => {};
    const ask = (running: number) => renderToStaticMarkup(createElement(InstallPrompt, { version: "0.3.0", running, onInstall: noop, onLater: noop }));
    expect(ask(0)).toContain("ثبّت الآن");
    expect(ask(0)).toContain("لاحقاً");
    expect(ask(0)).not.toContain("ستتوقف");
    expect(ask(2)).toContain("توجد 2 محادثة قيد التشغيل ستتوقف");
    const news = renderToStaticMarkup(createElement(WhatsNew, { release: info().latest!, onClose: noop }));
    expect(news).toContain("0.3.0");
    expect(news).not.toContain("<img src=x");
  });

  it("مطفي: المربع غير محدد؛ وأثناء التحقق الزر معطّل؛ والخطأ ينعرض نصاً", () => {
    expect(render(info({ autoCheck: false }))).toMatch(/^(?:(?!role="switch").)*role="switch" class="sw-switch"\/>/s);
    expect(render(info({ checking: true, available: false }))).toMatch(/class="about-main" disabled=""/);
    expect(render(info({ available: false, error: "لا يوجد اتصال بالإنترنت أو GitHub لا يرد." }))).toContain("لا يوجد اتصال بالإنترنت");
    expect(render(info({ checkedAt: undefined, available: false, latest: undefined }))).toContain("لم يتم التحقق بعد");
  });
});

describe("الشريط الجانبي", () => {
  const props = { drawer: { open: false, onClose: () => {} }, sessions: [], activeId: null, lost: {}, connected: true, titleOf: () => "t", onSelect: () => {}, onNewSession: () => {}, onQuickChat: () => {}, onPickFolder: () => {}, onDeleteSession: () => {}, sessionPreferences: {}, projectPreferences: {}, onSessionPreference: () => {}, onProjectPreference: () => {}, onOpenSettings: () => {} };

  it("نقطة على الإعدادات وسطر «إصدار جديد X.Y.Z» لما فيه إصدار، وولا شي بدونه", () => {
    const html = renderToStaticMarkup(createElement(Sidebar, { ...props, updateVersion: "0.3.0", onOpenUpdate: () => {} }));
    expect(html).toContain("has-dot");
    expect(html).toContain("sb-update");
    expect(html).toContain("0.3.0");
    const none = renderToStaticMarkup(createElement(Sidebar, { ...props, updateVersion: null, onOpenUpdate: () => {} }));
    expect(none).not.toContain("has-dot");
    expect(none).not.toContain("sb-update");
  });
});

describe("التحديث من داخل التطبيق", () => {
  const html = (i = info()) => renderToStaticMarkup(createElement(UpdatePanel, { info: i, send: () => true, onRemindLater: () => {}, onClose: () => {} }));
  const updater = { state: async () => null, download: async () => null, install: async () => null, cancel: async () => null, onChange: () => () => {} };

  it("زر «نزّل التحديث» في التطبيق المثبّت بس، وبشرط إن بصمة الملف منشورة", () => {
    expect(html()).not.toContain("نزّل التحديث");
    vi.stubGlobal("window", { seework: { updater } });
    try {
      const withSha = info();
      expect(html({ ...withSha, latest: { ...withSha.latest!, sha256: SHA } })).toContain("نزّل التحديث");
      expect(html({ ...withSha, latest: { ...withSha.latest!, sha256: undefined } })).not.toContain("نزّل التحديث");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("الجرس: إصدار جديد يفتح لوحة التحديث، وغيره يفتح محادثته", () => {
    expect(updateNotice(null)).toEqual([]);
    const [n] = updateNotice("0.3.0");
    expect(n!.title).toContain("0.3.0");
    const props = { onSelectSession: vi.fn(), onOpenUpdate: vi.fn() };
    openNotice(props, n!);
    expect([props.onOpenUpdate.mock.calls.length, props.onSelectSession.mock.calls.length]).toEqual([1, 0]);
    openNotice(props, { ...n!, sessionId: "s1" });
    expect(props.onSelectSession).toHaveBeenCalledWith("s1");
  });

  it("كل سبب فشل له رسالة", () => {
    const texts = ["checksum", "signature", "publisher", "disk", "unsupported", "network"].map(updateErrorText);
    expect(new Set(texts).size).toBe(6);
  });
});
