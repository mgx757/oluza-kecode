import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SessionInfo } from "@seework/shared";
import { inboxApprovable, PendingDecision } from "../src/seework/Overview";
import type { FeedItem } from "../src/useServer";

const CWD = "D:\\work\\proj";
type Item = Extract<FeedItem, { kind: "edit" | "request" }>;
const req = (tool: string, input: Record<string, unknown>): Item => ({ kind: "request", key: "r", state: "pending", request: { id: "r", tool, input } });
const edit: Item = { kind: "edit", key: "e", state: "pending", edit: { id: "e", tool: "Write", filePath: `${CWD}\\a.ts`, before: "", after: "rm -rf /" } };
const session = { id: "s", cwd: CWD, engine: "claude-code" } as SessionInfo;
const render = (item: Item) => renderToStaticMarkup(createElement(PendingDecision, { decision: { session, item }, title: "t", send() {}, onOpen() {} }));

describe("«تنتظر قرارك» في النظرة العامة", () => {
  it("يوافق مباشرة بس على أمر أو قراءة ينعرضون كاملين وبدون أي تنبيه", () => {
    expect(inboxApprovable(req("Bash", { command: "npm test" }), CWD)).toBe(true);
    expect(inboxApprovable(req("Read", { file_path: `${CWD}\\a.ts` }), CWD)).toBe(true);
  });

  it("التعديل وأدوات MCP والخطر وخارج المشروع ومجلد عمل ثاني: «مراجعة» تفتح البطاقة", () => {
    expect(inboxApprovable(edit, CWD)).toBe(false);
    expect(inboxApprovable(req("mcp__github__delete_repo", { repo: "x" }), CWD)).toBe(false);
    expect(inboxApprovable(req("WebFetch", { url: "https://x.example" }), CWD)).toBe(false);
    expect(inboxApprovable(req("Bash", { command: "rm -rf build" }), CWD)).toBe(false);
    expect(inboxApprovable(req("Read", { file_path: "D:\\other\\secret.txt" }), CWD)).toBe(false);
    expect(inboxApprovable(req("Bash", { command: "npm test", cwd: "D:\\other" }), CWD)).toBe(false);
  });

  it("بدون زر موافقة لما الطلب ما ينعرض كامل، وزر الرفض باقي", () => {
    const html = render(edit);
    expect(html).not.toContain('aria-label="موافقة"');
    expect(html).toContain("data-inbox-review");
    expect(html).toContain('aria-label="رفض"');
    const ok = render(req("Bash", { command: "npm test" }));
    expect(ok).toContain('aria-label="موافقة"');
    expect(ok).not.toContain("data-inbox-review");
  });
});

describe("«تنتظر قرارك»: إعدادات الأمر", () => {
  it("أمر معه إعدادات ثانية (خلفية، بدون sandbox) يروح للمراجعة", () => {
    expect(inboxApprovable(req("Bash", { command: "npm test", description: "x" }), CWD)).toBe(true);
    expect(inboxApprovable(req("Bash", { command: "npm test", dangerouslyDisableSandbox: true }), CWD)).toBe(false);
    expect(inboxApprovable(req("Bash", { command: "npm start", run_in_background: true }), CWD)).toBe(false);
  });
});
