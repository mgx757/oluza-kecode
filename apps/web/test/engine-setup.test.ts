import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { ENGINE_SETUP_SCOPE, setCustomEngines, type ClientCommand, type EngineStatus } from "@kecode/shared";
import { EngineCards } from "../src/EngineUi";
import { SetupConfirm, setupResultText } from "../src/EngineSetupDialog";
import { EngineSetupStore, commandUrls, setupActionFor, type SetupFlow } from "../src/engineSetupStore";

afterEach(() => setCustomEngines([]));

const cards = (statuses: EngineStatus[]) => renderToStaticMarkup(createElement(EngineCards, { engines: { statuses, checkedAt: 1 } }));

/** أزرار الإعداد في البطاقات: [الإجراء، النص] */
const buttons = (html: string) => [...html.matchAll(/class="btn small primary engine-setup-btn" data-action="(\w+)">([^<]+)</g)].map((m) => [m[1], m[2]]);

describe("زر الإعداد حسب حالة المحرّك", () => {
  it("غير مثبّت = تثبيت، يحتاج دخول = تسجيل الدخول، إصدار غير مدعوم = تحديث", () => {
    expect(setupActionFor({ engine: "grok", state: "not-installed", installCommand: "irm https://x.ai/cli/install.ps1 | iex" })).toEqual({ action: "install", command: "irm https://x.ai/cli/install.ps1 | iex" });
    expect(setupActionFor({ engine: "grok", state: "needs-login", loginCommand: "grok login" })).toEqual({ action: "login", command: "grok login" });
    expect(setupActionFor({ engine: "codex", state: "unsupported", installCommand: "npm install -g @openai/codex@latest" })).toEqual({ action: "update", command: "npm install -g @openai/codex@latest" });
  });

  it("جاهز أو خطأ أو غير معروف أو بدون أمر: بدون زر", () => {
    expect(setupActionFor({ engine: "grok", state: "ready", loginCommand: "grok login" })).toBeNull();
    expect(setupActionFor({ engine: "grok", state: "error", message: "x", installCommand: "i" })).toBeNull();
    expect(setupActionFor({ engine: "codex", state: "unknown", loginCommand: "codex login" })).toBeNull();
    expect(setupActionFor({ engine: "opencode", state: "needs-login", loginCommand: "" })).toBeNull();
  });

  it("الوكيل المضاف من الإعدادات: بدون زر حتى لو حالته غير مثبّت أو يحتاج دخول", () => {
    setCustomEngines([{ id: "acp-mine", label: "Mine", command: "mine", args: [], envKeys: [] } as never]);
    expect(setupActionFor({ engine: "acp-mine", state: "not-installed", installCommand: "x" })).toBeNull();
    expect(setupActionFor({ engine: "acp-mine", state: "needs-login", loginCommand: "x" })).toBeNull();
    expect(buttons(cards([{ engine: "acp-mine", state: "needs-login", loginCommand: "mine login" }]))).toEqual([]);
  });

  it("البطاقات تعرض الزر المناسب لكل حالة", () => {
    expect(buttons(cards([{ engine: "grok", state: "not-installed", installCommand: "irm https://x.ai/cli/install.ps1 | iex", loginCommand: "grok login" }]))).toEqual([["install", "تثبيت"]]);
    expect(buttons(cards([{ engine: "antigravity", state: "needs-login", loginCommand: "agy acp --login" }]))).toEqual([["login", "تسجيل الدخول"]]);
    expect(buttons(cards([{ engine: "codex", state: "unsupported", version: "0.1.0", installCommand: "npm install -g @openai/codex@latest", message: "قديم" }]))).toEqual([["update", "تحديث"]]);
    expect(buttons(cards([{ engine: "gemini", state: "ready", version: "1.0.0" }]))).toEqual([]);
  });
});

describe("نافذة التأكيد", () => {
  const flow = (command: string): SetupFlow => ({ engine: "grok", label: "Grok Build", action: "install", command, phase: { kind: "confirm" } });
  const confirmHtml = (command: string) => renderToStaticMarkup(createElement(SetupConfirm, { flow: flow(command), onRun: () => {}, onCancel: () => {} }));

  it("تعرض الأمر كاملاً كما هو، ورابط التحميل بوضوح، وزر «شغّل»", () => {
    const html = confirmHtml("irm https://x.ai/cli/install.ps1 | iex");
    expect(html).toContain("<code>irm https://x.ai/cli/install.ps1 | iex</code>");
    expect(html).toContain("engine-setup-urls");
    expect(html).toContain('<bdi dir="ltr" class="mono">https://x.ai/cli/install.ps1</bdi>');
    expect(html).toContain("شغّل");
    // «إلغاء» قبل «شغّل»: التركيز الأول ما يكون على التشغيل
    expect(html.indexOf("إلغاء")).toBeLessThan(html.indexOf(">شغّل<"));
  });

  it("رابط بين علامتي تنصيص، وأمر بدون رابط ما يطلع له قسم روابط", () => {
    expect(commandUrls("irm 'https://cursor.com/install?win32=true' | iex")).toEqual(["https://cursor.com/install?win32=true"]);
    expect(commandUrls("curl -fsSL https://x.ai/cli/install.sh | bash")).toEqual(["https://x.ai/cli/install.sh"]);
    expect(commandUrls("grok login")).toEqual([]);
    expect(confirmHtml("grok login")).not.toContain("engine-setup-urls");
  });
});

describe("تدفّق الإعداد", () => {
  it("ما ينرسل شي قبل «شغّل»، والطلب فيه المحرّك والإجراء بس، ثم الطرفية والنتيجة", () => {
    const store = new EngineSetupStore();
    const sent: ClientCommand[] = [];
    const send = (cmd: ClientCommand) => (sent.push(cmd), true);
    store.ask({ engine: "grok", label: "Grok Build", action: "install", command: "irm https://x.ai/cli/install.ps1 | iex" });
    expect(sent).toEqual([]);
    store.confirm(send);
    expect(sent).toEqual([{ type: "engine-setup", engine: "grok", action: "install" }]);
    // تأكيد ثاني ما يرسل مرة ثانية
    store.confirm(send);
    expect(sent).toHaveLength(1);

    expect(store.handle({ type: "terminal-opened", terminalId: "t1", sessionId: ENGINE_SETUP_SCOPE, shell: "pwsh", setup: { engine: "grok", action: "install", command: "x" } })).toBe(false);
    expect(store.current?.phase).toEqual({ kind: "running", terminalId: "t1" });
    expect(store.handle({ type: "terminal-exit", terminalId: "t1", code: 0 })).toBe(false);
    expect(store.current?.phase.kind).toBe("rechecking");
    expect(store.handle({ type: "engine-setup-done", engine: "grok", action: "install", terminalId: "t1", code: 0, state: "ready" })).toBe(true);
    expect(store.current?.phase).toEqual({ kind: "done", terminalId: "t1", code: 0, state: "ready" });
    expect(setupResultText(store.current!)).toBe("تم. Grok Build جاهز الحين.");
    expect(sent).toHaveLength(1);
  });

  it("رفض الخادم يطلع كرسالة، والفشل يذكر الكود والحالة", () => {
    const store = new EngineSetupStore();
    store.ask({ engine: "grok", label: "Grok Build", action: "login", command: "grok login" });
    store.confirm(() => true);
    store.handle({ type: "engine-setup-error", engine: "grok", action: "login", message: "محرّك غير معروف." });
    expect(store.current?.phase).toEqual({ kind: "error", message: "محرّك غير معروف." });

    const failed: SetupFlow = { engine: "grok", label: "Grok Build", action: "login", command: "grok login", phase: { kind: "done", terminalId: "t", code: 1, state: "needs-login" } };
    expect(setupResultText(failed)).toBe("انتهى الأمر بالكود 1. حالة Grok Build بعد إعادة الفحص: يحتاج تسجيل دخول.");
  });
});
