import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { emptyUsage, type AskQuestion, type SessionInfo } from "@kecode/shared";
import { SessionView } from "../src/App";
import type { FeedItem } from "../src/useServer";

const question: AskQuestion = { question: "أي مكتبة؟", header: "المكتبة", multiSelect: false, options: [{ label: "dayjs", description: "" }] };

const feed: FeedItem[] = [
  { kind: "request", key: "r1", request: { id: "r1", tool: "Bash", input: { command: "npm install left-pad" } }, state: "pending" },
  { kind: "question", key: "q1", questions: [question], state: "pending" },
];

const session = (extra: Partial<SessionInfo> = {}): SessionInfo => ({
  id: "s1",
  cwd: "C:\\data\\wt\\s1",
  workspace: { mode: "worktree", originalDir: "C:\\p", git: true, worktreePath: "C:\\data\\wt\\s1", branch: "kecode/s1", baseBranch: "main", state: "active" },
  engine: "claude-code",
  status: "awaiting-approval",
  usage: emptyUsage(),
  createdAt: 1,
  lastActivity: 2,
  ...extra,
});

const render = (s: SessionInfo) =>
  renderToStaticMarkup(
    createElement(SessionView, { session: s, title: "ج", feed, send: () => {}, engines: null, checking: false, onPickFolder: () => {}, onPickEngine: () => {}, models: [] }),
  );

/** أزرار بنص معيّن، وهل كل واحد منها معطّل */
const buttons = (html: string, text: string) => [...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].filter((m) => m[2] === text).map((m) => /\sdisabled=""/.test(m[1]));

describe("قفل الإرسال والموافقات أثناء الدمج أو الحذف", () => {
  it("جاري الدمج: مربع الكتابة وأزرار الموافقة والرفض والإجابة معطّلة، مع نص «جاري الدمج…»", () => {
    const html = render(session({ workspaceOp: "merging" }));
    expect(html).toMatch(/<textarea[^>]*disabled=""[^>]*placeholder="جاري الدمج…"/);
    expect(html).toContain('<p class="notice-bar" role="status">جاري الدمج…</p>');
    expect(buttons(html, "موافقة")).toEqual([true]);
    expect(buttons(html, "رفض مع سبب…")).toEqual([true]);
    expect(html).toMatch(/<fieldset class="q-block" disabled="">/);
    expect(html).toMatch(/<button[^>]*class="btn primary merge"[^>]*disabled=""/);
  });

  it("جاري حذف النسخة: نفس القفل بنصّه", () => {
    const html = render(session({ workspaceOp: "discarding" }));
    expect(html).toMatch(/<textarea[^>]*disabled=""[^>]*placeholder="جاري حذف النسخة…"/);
    expect(buttons(html, "موافقة")).toEqual([true]);
  });

  it("بدون عملية: كل شي مفتوح", () => {
    const html = render(session());
    expect(html).not.toContain("جاري الدمج");
    expect(html).not.toMatch(/<textarea[^>]*disabled=""/);
    expect(buttons(html, "موافقة")).toEqual([false]);
    expect(html).not.toMatch(/<fieldset class="q-block" disabled="">/);
  });
});
