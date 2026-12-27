import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LEGACY_NAME, type SessionInfo } from "@seework/shared";
import { PendingDecision } from "../src/seework/Overview";
import { MobileDrawer, SeeworkMobileShell } from "../src/seework/MobileShell";
import { SwProjectPage } from "../src/seework/ProjectPage";
import { projectKey } from "../src/sidebarModel";
import { HOME_PAGE, type ShellProps } from "../src/seework/Shell";
import { L } from "../src/seework/strings";
import type { FeedItem } from "../src/useServer";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const noop = () => {};
const shellProps = (over: Partial<ShellProps> = {}): ShellProps => ({
  page: "overview", onPage: noop, canBack: false, canForward: false, onBack: noop, onForward: noop, sessions: [], activeId: null, titleOf: () => "t",
  sessionPreferences: {}, projectPreferences: {}, onSessionPreference: noop, onProjectPreference: noop, onProjectSettings: noop, onSelectSession: noop,
  onNewChat: noop, onNewProject: noop, onNewSessionIn: noop, onDeleteSession: noop, theme: "dark", onTheme: noop, notices: [], children: null, ...over,
});
const shell = (over?: Partial<ShellProps>) => renderToStaticMarkup(createElement(SeeworkMobileShell, shellProps(over)));

describe("SeeWork للجوال: الهيكل", () => {
  it.each(["ar", "en"] as const)("%s: هوية SeeWork وتبويبات الرئيسية والمحادثات والطرفية، بدون الاسم السابق", (lang) => {
    stubLang(lang);
    const html = shell();
    expect(html).toContain("SeeWork");
    expect(html).not.toMatch(new RegExp(LEGACY_NAME, "i"));
    // تبويب البداية: «الرئيسية»، أو «المشاريع» لما «نظرة عامة» مخفية مؤقتاً (HIDDEN_PAGES)
    const homeTab = HOME_PAGE === "overview" ? L.home : L.projects;
    for (const label of [homeTab, L.chats, L.terminal, L.menu]) expect(html).toContain(label);
    expect(L.home).toBe(lang === "ar" ? "الرئيسية" : "Home");
    expect(L.menu).toBe(lang === "ar" ? "القائمة الجانبية" : "Menu");
  });

  it("الطرفية معطّلة بدون جلسة مفتوحة، وزر التغييرات يظهر بس لجلسة فيها نسخة مستقلة", () => {
    stubLang("en");
    expect(shell()).toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Terminal/s);
    const chat = shell({ page: "chat", chatTitle: "Fix it", changeCount: 3, chatTools: { changes: false, onChanges: noop, terminal: false, onTerminal: noop } });
    expect(chat).toContain("Fix it");
    expect(chat).toContain(L.agentChanges);
    expect(shell({ page: "chat", chatTitle: "Fix it" })).not.toContain(L.agentChanges);
  });

  it("الشريط والأزرار الأيقونية كلها 44px (size-11 أو h-11)", () => {
    stubLang("en");
    const html = shell();
    expect(html).not.toMatch(/size-(7|8|9)\b/);
    expect(html).toContain("size-11");
    expect(html).toContain("h-11");
    expect(html).toContain("env(safe-area-inset-top)");
  });
});

describe("SeeWork للجوال: «تنتظر قرارك» والموافقة باللمس", () => {
  const session = { id: "s", cwd: "D:\\p", engine: "claude-code" } as SessionInfo;
  const item = { kind: "request", key: "r", state: "pending", request: { id: "r", tool: "Bash", input: { command: "npm test" } } } as Extract<FeedItem, { kind: "request" }>;
  const render = () => renderToStaticMarkup(createElement(PendingDecision, { phone: true, decision: { session, item }, title: "t", send() {}, onOpen() {} }));

  it("«رفض» أول الصف و«موافقة» آخره، بينهما المسافة، كل واحد 44px", () => {
    stubLang("en");
    const html = render();
    expect(html.indexOf(L.reject)).toBeGreaterThan(0);
    expect(html.indexOf(L.reject)).toBeLessThan(html.indexOf(`<span>${L.approve}</span>`));
    expect(html).toContain("justify-between");
    expect(html.match(/h-11/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("الأزرار معطّلة أول 500ms (البطاقة طلعت للتو)، وبدون سحب للموافقة", () => {
    stubLang("en");
    const html = render();
    expect(html.match(/aria-disabled="true"/g)?.length).toBe(2);
    expect(html).not.toMatch(/onTouch|swipe|draggable/i);
  });
});

/* ===== سلامة اللمس: «رفض» و«موافقة» ما يكونون جنب بعض ===== */
import { Feed } from "../src/Chat";
import { ArmDelay } from "../src/armDelay";
import { SeeworkUi } from "../src/seework/ui";
import { Reveal } from "../src/hiddenChars";
import { Welcome } from "../src/Welcome";
import { ConnectionStatus } from "../src/OutboxView";

const CWD = "D:\\work\\proj";
const read = (key: string, name: string): FeedItem => ({ kind: "request", key, state: "pending", request: { id: key, tool: "Read", input: { file_path: `${CWD}\\src\\${name}` } } });
const reads = (delay?: number) => renderToStaticMarkup(createElement(SeeworkUi.Provider, { value: true }, createElement(ArmDelay.Provider, { value: delay ?? 500 }, createElement(Feed, { feed: [read("a", "a.ts"), read("b", "b.ts")], sessionId: "s", cwd: CWD, engine: "claude-code", worktree: false, running: false, send() {} }))));

describe("صفوف القراءة: رفض في البداية، المسار بينهم، موافقة في النهاية", () => {
  it.each(["ar", "en"] as const)("%s: في كل صف رفض ثم المسار ثم موافقة", (lang) => {
    stubLang(lang);
    const rows = reads().split('<li class="reads-row pending">').slice(1);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      const reject = row.indexOf("approval-action reject");
      const head = row.indexOf('class="reads-head"');
      const approve = row.indexOf("approval-action approve");
      expect(reject, "reject").toBeGreaterThan(-1);
      expect(reject).toBeLessThan(head);
      expect(head).toBeLessThan(approve);
      expect(row).toContain('data-decision-row="apart"');
    }
  });

  it("التسليح 500ms باقي على أزرار الصف (aria-disabled لين تتسلّح)", () => {
    stubLang("en");
    const rows = reads().split('<li class="reads-row pending">').slice(1);
    for (const row of rows) expect(row.match(/approval-action (reject|approve)[^>]*aria-disabled="true"/g) ?? row.match(/aria-disabled="true"[^>]*approval-action|approval-action[^>]*aria-disabled="true"/g)).toBeTruthy();
    expect(reads(0)).not.toMatch(/approval-action[^>]*aria-disabled/);
  });

  it("«تنتظر قرارك» على سطح المكتب: رفض قبل موافقة", () => {
    stubLang("en");
    const session = { id: "s", cwd: "D:\\p", engine: "claude-code" } as SessionInfo;
    const item = { kind: "request", key: "r", state: "pending", request: { id: "r", tool: "Bash", input: { command: "npm test" } } } as Extract<FeedItem, { kind: "request" }>;
    const html = renderToStaticMarkup(createElement(PendingDecision, { decision: { session, item }, title: "t", send() {}, onOpen() {} }));
    expect(html.indexOf('aria-label="Reject"')).toBeGreaterThan(0);
    expect(html.indexOf('aria-label="Reject"')).toBeLessThan(html.indexOf('aria-label="Approve"'));
    expect(html).toContain("justify-between");
  });
});

describe("المسارات الطويلة: تنكسر عند حدود المجلدات", () => {
  it("<wbr> بعد كل \\ و/ والنص نفسه ما يتغيّر", () => {
    const html = renderToStaticMarkup(createElement(Reveal, { text: "C:\\projects\\seework-demo\\src/styles\\mobile.css" }));
    expect(html).toBe("C:\\<wbr/>projects\\<wbr/>seework-demo\\<wbr/>src/<wbr/>styles\\<wbr/>mobile.css");
    expect(html.replaceAll("<wbr/>", "")).toBe("C:\\projects\\seework-demo\\src/styles\\mobile.css");
  });

  it("نص بلا فواصل يبقى كما هو", () => {
    expect(renderToStaticMarkup(createElement(Reveal, { text: "npm test" }))).toBe("npm test");
  });
});

describe("هوية SeeWork وحالة الاتصال", () => {
  it.each(["ar", "en"] as const)("%s: شاشة الترحيب تقول SeeWork مو الاسم السابق", (lang) => {
    stubLang(lang);
    const html = renderToStaticMarkup(createElement(Welcome, { sessions: [], engines: null, checking: false, connected: true, onPickFolder: noop, onQuickChat: noop, onRecheck: noop, onOpenProject: noop }));
    expect(html).toContain("SeeWork");
    expect(html).not.toMatch(new RegExp(LEGACY_NAME, "i"));
  });

  it("على الجوال نقطة الاتصال ما تنرسم لين يجهز مكانها في الشريط العلوي، وما هي ثابتة بالزاوية", () => {
    stubLang("en");
    const dot = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(ConnectionStatus, { connection: { state: "connected" } as never, onRetryNow: noop, ...props }));
    expect(dot({ inline: true, slot: null })).toBe("");
    expect(dot({})).toContain('class="conn-status connected"');
  });
});

describe("SeeWork للجوال: المثبّت في الدرج وصفحة المشروع", () => {
  const ses = (id: string, cwd: string, t: number) => ({ id, cwd, engine: "claude-code", createdAt: t, lastActivity: t, status: "idle", workspace: { originalDir: cwd, scratch: false } }) as unknown as SessionInfo;
  const a = ses("a", "C:\\proj\\alpha", 3);
  const b = ses("b", "C:\\proj\\beta", 2);
  const drawer = (over: Partial<ShellProps>) =>
    renderToStaticMarkup(createElement(MobileDrawer, { ...shellProps({ sessions: [a, b], titleOf: (s: SessionInfo) => `chat-${s.id}`, ...over }), onClose: noop, onGo: noop }));

  it("بدون شي مثبّت ما يطلع قسم «مثبتة»", () => {
    stubLang("ar");
    expect(drawer({})).not.toContain(`aria-label="${L.pinned}"`);
  });

  it("المشروع والمحادثة المثبّتين يطلعون في «مثبتة»، والمحادثة المثبّتة ما تتكرر في «الأخيرة»", () => {
    stubLang("ar");
    const html = drawer({ sessionPreferences: { a: { pinned: true } }, projectPreferences: { [projectKey("C:\\proj\\beta")]: { pinned: true, name: "Beta!" } } });
    const pinned = html.slice(html.indexOf(`aria-label="${L.pinned}"`), html.indexOf(L.recentChats));
    expect(pinned).toContain("Beta!");
    expect(pinned).toContain("chat-a");
    expect(html.slice(html.indexOf(L.recentChats))).not.toContain("chat-a");
    expect(html.slice(html.indexOf(L.recentChats))).toContain("chat-b");
  });

  it("صفحة المشروع على الجوال: زر ⋯ ظاهر وكل الأزرار 44px؛ وعلى سطح المكتب ⋯ يطلع مع hover", () => {
    stubLang("ar");
    const page = (phone: boolean) =>
      renderToStaticMarkup(
        createElement(SwProjectPage, {
          phone, dir: "C:\\proj\\alpha", sessions: [a], pinned: false, lost: {}, titleOf: () => "t", chatPinned: () => false, onOpenSession: noop,
          composer: null, onPinChat: noop, onRenameChat: noop, onDeleteChat: noop, onPin: noop, onSettings: noop,
        }),
      );
    const phone = page(true);
    expect(phone).not.toMatch(/size-(7|8)\b/);
    expect(phone).not.toContain("opacity-0");
    expect(page(false)).toContain("opacity-0 group-hover:opacity-100");
  });
});
