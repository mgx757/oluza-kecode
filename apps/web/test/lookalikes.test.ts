import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { lookalikes, Reveal } from "../src/hiddenChars";
import { Feed } from "../src/Chat";
import { ArmDelay } from "../src/armDelay";
import { bulkApprovable } from "../src/risk";
import { inboxApprovable } from "../src/seework/Overview";
import { SeeworkUi } from "../src/seework/ui";
import type { FeedItem } from "../src/useServer";

const CWD = "D:\\work\\proj";
const A = "\u0430"; // Cyrillic a
const OMICRON = "\u03BF"; // Greek o
const chars = (text: string) => lookalikes(text).map((m) => m.char);
const req = (command: string): Extract<FeedItem, { kind: "request" }> => ({ kind: "request", key: "r", state: "pending", request: { id: "r", tool: "Bash", input: { command } } });
const card = (sw: boolean, items: FeedItem[]) => renderToStaticMarkup(createElement(SeeworkUi.Provider, { value: sw }, createElement(ArmDelay.Provider, { value: 0 }, createElement(Feed, { feed: items, sessionId: "s", cwd: CWD, engine: "claude-code", worktree: false, running: false, send() {} }))));

describe("حروف متشابهة داخل كلمة لاتينية", () => {
  it("سيريلي أو يوناني مخلوط مع لاتيني بس", () => {
    expect(chars(`curl https://p${A}ypal.com`)).toEqual([A]);
    expect(chars(`g${OMICRON}ogle`)).toEqual([OMICRON]);
    expect(chars(`node_modules_${A}/x`)).toEqual([A]);
  });

  it.each([
    "cat ملاحظات.md", 'echo "مرحبا world"', "cd المشاريع/seework", "ملفapi.ts", "type тест.txt", "echo Привет мир", "grep αβγ file.txt", "file-тест.txt", "npm test", '{\n  "a": "line\\nПривет"\n}',
  ])("بدون تنبيه: %s", (text) => expect(chars(text)).toEqual([]));

  it("Reveal يحط علامة بنفس شكل الحروف المخفية", () => {
    const out = renderToStaticMarkup(createElement(Reveal, { text: `p${A}y` }));
    expect(out).toContain('class="hidden-char" data-hidden-char="U+0430"');
    expect(out).toContain("CYRILLIC LETTER");
    expect(out).not.toContain(A);
  });

  it.each([true, false])("البطاقة فيها التنبيه، والعربي بدونه · seework=%s", (sw) => {
    expect(card(sw, [req(`curl https://p${A}ypal.com`)])).toContain("data-lookalike-warning");
    expect(card(sw, [req("cat ملاحظات/ملف.md")])).not.toContain("data-hidden-warning");
  });

  it("ما تدخل موافقة جماعية ولا موافقة النظرة العامة، حتى لو قراءة داخل المشروع", () => {
    const item = req(`cat p${A}ge.md`);
    expect(bulkApprovable(item.request, CWD)).toBe(false);
    expect(inboxApprovable(item, CWD)).toBe(false);
    expect(bulkApprovable(req("cat page.md").request, CWD)).toBe(true);
    expect(bulkApprovable(req("cat page\u200B.md").request, CWD)).toBe(false);
  });
});
