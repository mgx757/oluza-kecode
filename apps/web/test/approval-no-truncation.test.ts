import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Feed } from "../src/Chat";
import { ArmDelay } from "../src/armDelay";
import { SeeworkUi } from "../src/seework/ui";
import type { FeedItem } from "../src/useServer";

const css = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");
/** كل قواعد CSS اللي المحدد فيها يطابق النمط */
const rules = (sheet: string, selector: RegExp) => [...sheet.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => selector.test(m[1])).map((m) => m[2]);
const CLIPS = /text-overflow:\s*ellipsis|white-space:\s*nowrap|max-(block-size|height)\s*:|line-clamp/;

describe("بطاقة الموافقة ما تقصّ الأمر أو المسار", () => {
  it("CSS: الأمر ومدخلات الأداة وأهداف القراءة ومسار «خارج المشروع» ومسارات الملفات بدون «…» ولا حد طول", () => {
    const all = ["styles.css", "skin-v2.css", "skin-seework.css", "mobile.css", "seework/seework.css"].map(css).join("\n");
    const selectors = /\.approval-command|\.approval-card \.tool-input|\.reads-target|\.risk-path|\.approval-files|\.approval-cwd|summary bdi|\.sw-approval-body/;
    const found = rules(all, selectors);
    expect(found.length).toBeGreaterThan(3);
    for (const body of found) expect(body).not.toMatch(CLIPS);
  });

  it("SeeWork: عنوان البطاقة (اسم الأداة) وسطر مجلد العمل يلتفون بدل truncate", () => {
    const tool = "mcp__very_long_server_name__delete_everything_in_the_production_database";
    const item: FeedItem = { kind: "request", key: "r", state: "pending", request: { id: "r", tool, input: { cwd: "D:\\a\\very\\deep\\folder" } } };
    const html = renderToStaticMarkup(createElement(SeeworkUi.Provider, { value: true }, createElement(ArmDelay.Provider, { value: 0 }, createElement(Feed, { feed: [item], sessionId: "s", cwd: "D:\\a", engine: "claude-code", worktree: false, running: false, send() {} }))));
    const head = html.match(/<h3[^>]*data-approval-head[^>]*>/)?.[0] ?? "";
    const meta = html.match(/<span[^>]*data-approval-meta[^>]*>/)?.[0] ?? "";
    expect(head).not.toBe("");
    expect(meta).not.toBe("");
    for (const tag of [head, meta]) expect(tag).not.toMatch(/\btruncate\b/);
    expect(html).toContain(tool);
  });
});
