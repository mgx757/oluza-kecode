import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "@kecode/shared";
import { PendingDecision } from "../src/seework/Overview";
import { SeeworkMobileShell } from "../src/seework/MobileShell";
import type { ShellProps } from "../src/seework/Shell";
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
  it.each(["ar", "en"] as const)("%s: هوية SeeWork وتبويبات الرئيسية والمحادثات والطرفية، بدون Kecode", (lang) => {
    stubLang(lang);
    const html = shell();
    expect(html).toContain("SeeWork");
    expect(html).not.toMatch(/Kecode|Oluza|OLUZA/i);
    for (const label of [L.home, L.chats, L.terminal, L.menu]) expect(html).toContain(label);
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
