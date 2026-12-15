import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Feed } from "../src/Chat";
import { ArmDelay } from "../src/armDelay";
import { bulkApprovable } from "../src/risk";
import { SeeworkUi } from "../src/seework/ui";
import type { FeedItem } from "../src/useServer";

const CWD = "D:\\work\\proj";
const OUT = "D:\\other\\repo";
const read = (key: string, file_path: string): FeedItem => ({ kind: "request", key, state: "pending", request: { id: key, tool: "Read", input: { file_path } } });
const card = (sw: boolean, items: FeedItem[]) => renderToStaticMarkup(createElement(SeeworkUi.Provider, { value: sw }, createElement(ArmDelay.Provider, { value: 0 }, createElement(Feed, { feed: items, sessionId: "s", cwd: CWD, engine: "claude-code", worktree: false, running: false, send() {} }))));
/** رأس البطاقة وأزرارها بدون صفوف القراءة (كل صف له أزراره) */
const groupPart = (html: string) => html.replace(/<ul class="reads-list">[\s\S]*<\/ul>/, "");

describe("«موافقة على الكل» في بطاقة القراءات", () => {
  it("القراءة برا المشروع (بالمسار أو بمجلد العمل) ما تدخل في أي موافقة جماعية", () => {
    const req = (input: Record<string, unknown>) => ({ id: "r", tool: "Bash", input });
    expect(bulkApprovable(req({ command: "cat a.ts" }), CWD)).toBe(true);
    expect(bulkApprovable(req({ command: "cat a.ts", cwd: `${CWD}\\src` }), CWD)).toBe(true);
    expect(bulkApprovable(req({ command: "cat a.ts", cwd: OUT }), CWD)).toBe(false);
    expect(bulkApprovable({ id: "r", tool: "Read", input: { file_path: `${OUT}\\a` } }, CWD)).toBe(false);
  });

  it.each([true, false])("مختلطة: الزر يقول كم من كم · seework=%s", (sw) => {
    const html = groupPart(card(sw, [read("a", `${CWD}\\a`), read("b", `${CWD}\\b`), read("c", `${OUT}\\c`)]));
    expect(html).toMatch(/موافقة على (2|٢) من (3|٣)/);
    expect(html).toContain('aria-keyshortcuts="Y N"');
  });

  it.each([true, false])("كلها برا المشروع: رفض بس، بدون زر موافقة ولا Y · seework=%s", (sw) => {
    const html = groupPart(card(sw, [read("a", `${OUT}\\a`), read("b", `${OUT}\\b`)]));
    expect(html).toContain('aria-keyshortcuts="N"');
    expect(html).not.toMatch(/موافقة على الكل|Approve all|approval-action approve|bg-light-primary/);
    expect(html).toMatch(/رفض/);
  });

  it.each([true, false])("كلها داخل المشروع: «الكل» مثل قبل · seework=%s", (sw) => {
    const html = groupPart(card(sw, [read("a", `${CWD}\\a`), read("b", `${CWD}\\b`)]));
    expect(html).toContain('aria-keyshortcuts="Y N"');
    expect(html).toMatch(/موافقة على الكل|موافقة على كل الطلبات المتاحة/);
    expect(html).not.toMatch(/موافقة على (2|٢) من/);
  });
});
