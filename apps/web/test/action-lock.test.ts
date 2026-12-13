import { mergeBlockReason } from "../src/sessionUi";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { emptyUsage, type AskQuestion, type SessionInfo } from "@kecode/shared";
import { SessionView } from "../src/App";
import { FeedEntry } from "../src/Chat";
import { ACK_TIMEOUT_MESSAGE, LOST_BEFORE_ACK_MESSAGE, NOT_SENT_MESSAGE, OFFLINE_MESSAGE, PromptTracker, sendIfOpen } from "../src/promptAck";
import type { Decision, FeedItem } from "../src/useServer";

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
    createElement(SessionView, { session: s, title: "ج", feed, send: () => true, sendPrompt: async () => {}, connected, showChanges: true, onShowChanges: () => {}, engines: null, checking: false, onPickFolder: () => {}, onSelectSession: () => {}, onPickEngine: () => {}, sessions: [], fetchCommands: async () => [], onOpenSettings: () => {}, models: [] }),
  );

/** أزرار بنص معيّن، وهل كل واحد منها معطّل */
const buttons = (html: string, text: string) => [...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].filter((m) => m[2] === text).map((m) => /\sdisabled=""/.test(m[1]));
const decisionDisabled = (html: string) => [...html.matchAll(/<button([^>]*class="[^"]*approval-action[^"]*"[^>]*)>/g)].map((m) => /\sdisabled=""/.test(m[1]));

describe("approval card controls and details", () => {
  const card = (item: FeedItem) => renderToStaticMarkup(createElement(FeedEntry, { item, sessionId: "s1", cwd: "C:\\project", engine: "codex", worktree: true, send: () => {} }));
  const edit = (state: Decision, auto?: true): FeedItem => ({
    kind: "edit", key: "e1", state, auto,
    edit: { id: "e1", tool: "Edit", filePath: "src/old.ts", movePath: "src/new.ts", before: "old line", after: "new line",
      more: [{ tool: "Delete", filePath: "src/unused.ts", before: "removed line", after: "" }] },
  });

  it("shows the operation, command, target metadata, actual command cwd, and icon-only actions", () => {
    const html = card({ kind: "request", key: "r", state: "pending", request: { id: "r", tool: "Shell", input: { command: 'git status --short', cwd: "C:\\project\\src", path: "src/check.ts", description: "راجع حالة النسخة" } } });
    for (const detail of ["Shell", "git status --short", "src/check.ts", "C:\\project\\src", "Codex", "راجع حالة النسخة", "نسخة الجلسة"]) {
      expect(html).toContain(detail);
    }
    const actions = [...html.matchAll(/<button([^>]*approval-action[^>]*)>(.*?)<\/button>/g)];
    expect(actions).toHaveLength(2);
    for (const [i, label] of ["موافقة", "رفض"].entries()) {
      expect(actions[i][1]).toContain(`aria-label="${label}"`);
      expect(actions[i][1]).toContain(`title="${label}"`);
      expect(actions[i][2]).toMatch(/^<svg[^>]*aria-hidden="true"/);
    }
    expect(html).not.toContain("سبب الرفض");
  });

  it("keeps file paths visible on an automatically approved card with its diff folded", () => {
    const html = card(edit("approved", true));
    for (const detail of ["src/old.ts → src/new.ts", "src/unused.ts", "نقل ملف", "حذف ملف", "C:\\project", "Codex", "وافق تلقائياً"]) expect(html).toContain(detail);
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("old line");
    expect(decisionDisabled(html)).toEqual([]);
  });

  it.each([["approved", "تمت الموافقة"], ["rejected", "مرفوض"], ["cancelled", "أُلغي"], ["restart", "أُلغي بسبب إعادة التشغيل"]] as const)(
    "keeps the %s state visible without controls",
    (state, text) => {
      const html = card(edit(state));
      expect(html).toContain(text);
      expect(decisionDisabled(html)).toEqual([]);
    },
  );

  it("disables both decisions and shortcuts while a submitted request awaits the server", () => {
    const item = edit("pending");
    const html = card({ ...item, submitted: true } as FeedItem);
    expect(decisionDisabled(html)).toEqual([true, true]);
    expect(html).toContain("أُرسل القرار…");
    expect(html).not.toContain("aria-keyshortcuts");
  });
});

it("Plan Mode shows the server proposal, locks offline actions and disables the terminal", () => {
  const s = session({ status: "idle", planMode: true, pendingPlan: { id: "rev", text: "Review the files" } });
  for (const connected of [true, false]) {
    const html = render(s, connected);
    expect(html).toContain("Review the files");
    for (const label of ["تنفيذ الخطة", "تعديل", "إلغاء الخطة"]) expect(buttons(html, label)).toEqual([!connected]);
    expect(html).toMatch(/aria-label="الطرفية"[^>]*disabled/);
    expect(html).toMatch(/aria-label="وضع التخطيط" aria-pressed="true"[^>]*><svg[^>]*aria-hidden="true"/);
  }
});

it("places the pending approval bar directly above the composer even for one request", () => {
  const html = render(session());
  const footer = html.indexOf('<footer class="composer">');
  const bar = html.indexOf("pending-approval-bar");
  const input = html.indexOf("command-composer", footer);
  expect(footer).toBeGreaterThanOrEqual(0);
  expect(bar).toBeGreaterThan(footer);
  expect(input).toBeGreaterThan(bar);
});

describe("قفل الإرسال والموافقات أثناء الدمج أو الحذف", () => {
  it("جاري الدمج: الموافقة والرفض والإجابة معطّلة مع نص «جاري الدمج…»، والكتابة مفتوحة والإرسال يضيف للانتظار", () => {
    const html = render(session({ workspaceOp: "merging" }));
    expect(html).not.toMatch(/<textarea[^>]*disabled=""/);
    // الجلسة واقفة والدمج شغّال: زر الإرسال يضيف للانتظار
    expect(render(session({ workspaceOp: "merging", status: "idle" }))).toContain('aria-label="أضف للانتظار"');
    expect(html).toContain('<p class="notice-bar" role="status">جاري الدمج…</p>');
    expect(decisionDisabled(html)).toEqual([true, true]);
    expect(html).toMatch(/<fieldset class="q-block" disabled="">/);
  });

  it("جاري حذف الجلسة: نفس القفل بنصّه", () => {
    const html = render(session({ workspaceOp: "deleting" }));
    expect(html).toMatch(/<textarea[^>]*disabled=""[^>]*placeholder="جاري حذف الجلسة…"/);
    expect(decisionDisabled(html)).toEqual([true, true]);
  });

  it("الاتصال مقطوع: الإرسال والموافقات والإجابة مفتوحة (تنحفظ في صندوق الصادر)، وحالة الاتصال في المؤشر العام", () => {
    const html = render(session({ status: "idle" }), false);
    // حالة الاتصال في المؤشر العام، مو شريط قفل في الجلسة
    expect(html).not.toContain(OFFLINE_MESSAGE);
    expect(html).toMatch(/<button[^>]*class="composer-submit send"[^>]*title="غير متصل: تنرسل لما يرجع الاتصال \(Enter\)"/);
    expect(html).not.toMatch(/<textarea[^>]*disabled=""/);
    expect(decisionDisabled(html)).toEqual([false, false]);
    expect(html).not.toMatch(/<fieldset class="q-block" disabled="">/);
  });

  it("يعرض زر الطرفية دون زر استهلاك الجلسة في شريط المحادثة", () => {
    const html = render(session({ restored: true }));
    expect(html).toContain('aria-label="الطرفية"');
    expect(html).not.toContain('aria-label="استهلاك الجلسة"');
  });

  it("بدون عملية: كل شي مفتوح", () => {
    const html = render(session());
    expect(html).not.toContain("جاري الدمج");
    expect(html).not.toMatch(/<textarea[^>]*disabled=""/);
    expect(decisionDisabled(html)).toEqual([false, false]);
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

describe("«حفظ ودمج» في قائمة الجلسة", () => {
  it("يتعطّل أثناء الدمج والحذف والدور الشغّال وانقطاع الاتصال", () => {
    expect(mergeBlockReason(session({ status: "idle" }), true)).toBeNull();
    expect(mergeBlockReason(session({ status: "idle", workspaceOp: "merging" }), true)).toBe("جاري الدمج…");
    expect(mergeBlockReason(session({ status: "running" }), true)).toBeTruthy();
    expect(mergeBlockReason(session({ status: "idle" }), false)).toBeTruthy();
  });
});
