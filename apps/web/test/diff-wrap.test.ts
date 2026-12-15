import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Feed } from "../src/Chat";
import { linesBelow } from "../src/DiffView";
import { SeeworkUi } from "../src/seework/ui";
import type { Decision, FeedItem } from "../src/useServer";

const card = (sw: boolean, state: Decision) => {
  const item: FeedItem = { kind: "edit", key: "e", state, edit: { id: "e", tool: "Edit", filePath: "D:\\a\\x.ts", before: "a\n", after: `${"x".repeat(400)}\n` } };
  return renderToStaticMarkup(createElement(SeeworkUi.Provider, { value: sw }, createElement(Feed, { feed: [item], sessionId: "s", cwd: "D:\\a", engine: "claude-code", worktree: false, running: false, send() {} })));
};

describe("diff البطاقة المعلّقة", () => {
  it("«N سطر تحت»: الأسطر اللي نهايتها تحت الجزء الظاهر", () => {
    expect(linesBelow([20, 40, 60, 80], 60)).toBe(1);
    expect(linesBelow([20, 40, 60.5], 60)).toBe(0);
    expect(linesBelow([20, 40, 60, 80], 30)).toBe(3);
    expect(linesBelow([], 100)).toBe(0);
  });

  it.each([true, false])("المعلّقة تلتف، والمحسومة تبقى بالتمرير · seework=%s", (sw) => {
    expect(card(sw, "pending")).toContain('class="diff-body wrap"');
    const done = card(sw, "approved");
    expect(done).not.toContain("diff-body wrap");
  });

  it("CSS: السطر المعلّق يلتف", () => {
    const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.diff-body\.wrap \.diff-row \{[^}]*white-space: pre-wrap/);
    expect(css).toMatch(/\.diff-body\.wrap \.diff-row code \{[^}]*overflow-wrap: anywhere/);
  });
});
