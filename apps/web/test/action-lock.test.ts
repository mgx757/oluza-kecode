import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { emptyUsage, type AskQuestion, type SessionInfo } from "@kecode/shared";
import { SessionView } from "../src/App";
import { ReviewPage } from "../src/Review";
import { ACK_TIMEOUT_MESSAGE, LOST_BEFORE_ACK_MESSAGE, NOT_SENT_MESSAGE, OFFLINE_MESSAGE, PromptTracker, sendIfOpen } from "../src/promptAck";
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

const render = (s: SessionInfo, connected = true) =>
  renderToStaticMarkup(
    createElement(SessionView, { session: s, title: "ج", feed, send: () => true, sendPrompt: async () => {}, connected, engines: null, checking: false, onPickFolder: () => {}, onPickEngine: () => {}, sessions: [], fetchCommands: async () => [], onOpenSettings: () => {}, models: [] }),
  );

const review = (s: SessionInfo, connected = true) =>
  renderToStaticMarkup(
    createElement(ReviewPage, { session: s, sessions: [s], titleOf: () => "ج", lost: {}, connected, patch: null, send: () => {}, onSelect: () => {}, onMerge: () => {}, onPullRequest: () => {}, onUsage: () => {}, onDelete: () => {}, onNavigate: () => {}, onOpenChat: () => {} }),
  );

describe("«حفظ ودمج» في صفحة المراجعة فقط", () => {
  it("رأس المحادثة فيه رابط «راجع وادمج» بدون زر دمج", () => {
    const html = render(session());
    expect(html).toContain("راجع وادمج");
    expect(html).not.toContain("حفظ ودمج");
  });
  it("الدمج شغّال أو الاتصال مقطوع: زر الدمج معطّل، وبدونهم مفتوح", () => {
    const off = /<button[^>]*class="btn small primary merge"[^>]*disabled=""/;
    expect(review(session({ workspaceOp: "merging" }))).toMatch(off);
    expect(review(session({ status: "idle" }), false)).toMatch(off);
    expect(review(session({ status: "idle" }))).not.toMatch(off);
  });
});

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
    expect(html).not.toContain("btn primary merge");
    expect(html).toContain('href="#/review/s1"');
  });

  it("جاري حذف الجلسة: نفس القفل بنصّه", () => {
    const html = render(session({ workspaceOp: "deleting" }));
    expect(html).toMatch(/<textarea[^>]*disabled=""[^>]*placeholder="جاري حذف الجلسة…"/);
    expect(buttons(html, "موافقة")).toEqual([true]);
  });

  it("الاتصال مقطوع: شريط «غير متصل»، والإرسال والموافقات والإجابة معطّلة، والكتابة مسموحة", () => {
    const html = render(session({ status: "idle" }), false);
    expect(html).toContain(`<p class="notice-bar" role="status">${OFFLINE_MESSAGE}</p>`);
    expect(html).toMatch(/<button[^>]*class="round-btn send"[^>]*disabled=""/);
    expect(html).not.toMatch(/<textarea[^>]*disabled=""/);
    expect(buttons(html, "موافقة")).toEqual([true]);
    expect(html).toMatch(/<fieldset class="q-block" disabled="">/);
    expect(html).not.toContain("btn primary merge");
    expect(html).toContain('href="#/review/s1"');
  });

  it("جلسة مستعادة بعد تلف ملفها: علامة «مستعادة» في الشريط العلوي، وغيرها بدونها", () => {
    expect(render(session({ restored: true }))).toMatch(/<span class="pill restored"[^>]*>\s*مستعادة\s*<\/span>/);
    expect(render(session())).not.toContain("مستعادة");
  });

  it("بدون عملية: كل شي مفتوح", () => {
    const html = render(session());
    expect(html).not.toContain("جاري الدمج");
    expect(html).not.toMatch(/<textarea[^>]*disabled=""/);
    expect(buttons(html, "موافقة")).toEqual([false]);
    expect(html).not.toMatch(/<fieldset class="q-block" disabled="">/);
    expect(html).not.toContain(OFFLINE_MESSAGE);
  });
});

/** WebSocket وهمي: الحالة نتحكم فيها، والرسائل تنحفظ */
const socket = (readyState: number) => {
  const sent: Record<string, unknown>[] = [];
  return { readyState, sent, send: (d: string) => void sent.push(JSON.parse(d)) };
};
const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 3;
const prompt = { type: "prompt" as const, sessionId: "s1", text: "رسالة طويلة" };

describe("الإرسال وقت الانقطاع (promptAck)", () => {
  it("sendIfOpen يرسل فقط والاتصال مفتوح، بدل ما يرمي (CONNECTING) أو يتجاهل بصمت (CLOSED)", () => {
    for (const st of [CONNECTING, CLOSED]) {
      const ws = socket(st);
      expect(sendIfOpen(ws, { type: "approve", sessionId: "s1", id: "r1" })).toBe(false);
      expect(ws.sent).toEqual([]);
    }
    expect(sendIfOpen(null, { type: "interrupt", sessionId: "s1" })).toBe(false);
    const ws = socket(OPEN);
    expect(sendIfOpen(ws, { type: "approve", sessionId: "s1", id: "r1" })).toBe(true);
    expect(ws.sent).toEqual([{ type: "approve", sessionId: "s1", id: "r1" }]);
  });

  it("الرسالة ما تُعتبر مرسلة إلا بعد prompt-ack بنفس clientId", async () => {
    const t = new PromptTracker();
    const ws = socket(OPEN);
    let done = false;
    const p = t.send(ws, prompt).then(() => (done = true));
    const clientId = ws.sent[0].clientId as string;
    expect(clientId).toBeTruthy();
    await Promise.resolve();
    expect(done).toBe(false);
    // تأكيد لرسالة ثانية ما يحسم هذي
    expect(t.handle({ type: "prompt-ack", sessionId: "s1", clientId: "other" })).toBe(true);
    await Promise.resolve();
    expect(done).toBe(false);
    expect(t.handle({ type: "prompt-ack", sessionId: "s1", clientId })).toBe(true);
    await p;
    expect(done).toBe(true);
  });

  it("الاتصال مقفل أو يتصل: الرسالة تُرفض فوراً وما ينرسل شي", async () => {
    const t = new PromptTracker();
    for (const st of [CONNECTING, CLOSED]) {
      const ws = socket(st);
      await expect(t.send(ws, prompt)).rejects.toThrow(NOT_SENT_MESSAGE);
      expect(ws.sent).toEqual([]);
    }
  });

  it("انقطع الاتصال قبل التأكيد: الرسالة تُرفض (فيبقى النص في المربع)", async () => {
    const t = new PromptTracker();
    const p = t.send(socket(OPEN), prompt);
    t.disconnected();
    await expect(p).rejects.toThrow(LOST_BEFORE_ACK_MESSAGE);
  });

  it("رفض الخادم (error بنفس clientId) يرجع برسالته، وما يمر على المحادثة؛ والخطأ بدون clientId يمر", async () => {
    const t = new PromptTracker();
    const ws = socket(OPEN);
    const p = t.send(ws, prompt);
    const clientId = ws.sent[0].clientId as string;
    expect(t.handle({ type: "error", sessionId: "s1", message: "جاري حفظ ودمج النسخة", clientId })).toBe(true);
    await expect(p).rejects.toThrow("جاري حفظ ودمج النسخة");
    expect(t.handle({ type: "error", sessionId: "s1", message: "خطأ ثاني" })).toBe(false);
  });

  it("بدون تأكيد خلال المهلة: تُرفض", async () => {
    vi.useFakeTimers();
    try {
      const t = new PromptTracker(1000);
      const p = t.send(socket(OPEN), prompt);
      const check = expect(p).rejects.toThrow(ACK_TIMEOUT_MESSAGE);
      vi.advanceTimersByTime(1001);
      await check;
    } finally {
      vi.useRealTimers();
    }
  });
});
