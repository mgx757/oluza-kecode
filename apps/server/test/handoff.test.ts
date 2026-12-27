import { describe, expect, it } from "vitest";
import { emptyUsage, type HistoryEvent } from "@seework/shared";
import { buildHandoff, clipText, EXECUTE_PLAN_PREFIX } from "../src/handoff.js";

const sid = "s1";
const user = (text: string, extra: Partial<Extract<HistoryEvent, { type: "user-text" }>> = {}): HistoryEvent => ({ type: "user-text", sessionId: sid, text, ...extra });
const agent = (text: string): HistoryEvent => ({ type: "assistant-text", sessionId: sid, text });
const done = (): HistoryEvent => ({ type: "turn-done", sessionId: sid, usage: emptyUsage() });
const think = (text: string): HistoryEvent => ({ type: "assistant-thinking", sessionId: sid, text });
const tool = (summary: string): HistoryEvent => ({ type: "tool-use", sessionId: sid, tool: "Read", summary });
const editReq = (id: string, filePath: string, before = "old", after = "new"): HistoryEvent => ({ type: "edit-request", sessionId: sid, edit: { id, tool: "Edit", filePath, before, after } });
const cmdReq = (id: string, command: string): HistoryEvent => ({ type: "tool-request", sessionId: sid, request: { id, tool: "Bash", input: { command } } });
const resolved = (id: string, approved: boolean, reason?: string): HistoryEvent => ({ type: "approval-resolved", sessionId: sid, id, approved, ...(reason ? { reason } : {}) });
const exit = (id: string, exitCode: number): HistoryEvent => ({ type: "command-exit", sessionId: sid, id, exitCode });

const opts = { from: "codex" as const, to: "grok" as const };

describe("buildHandoff", () => {
  it("بالترتيب: المهمة الأصلية، الخطة، الملفات بحالتها وسبب الرفض، الأوامر بحالة الخروج، ثم الأدوار", () => {
    const events: HistoryEvent[] = [
      user("أضف صفحة تسجيل الدخول"),
      think("سر داخلي ما ينتقل"),
      tool("قرأ src/login.ts"),
      editReq("e1", "src/login.ts"),
      resolved("e1", true),
      editReq("e2", "src/secret.ts"),
      resolved("e2", false, "لا تلمس هذا الملف"),
      cmdReq("c1", "npm test"),
      resolved("c1", true),
      exit("c1", 1),
      cmdReq("c2", "rm -rf dist"),
      resolved("c2", false),
      agent("سويت الصفحة، والاختبارات فشلت."),
      done(),
      user(`${EXECUTE_PLAN_PREFIX}\n\n1. صلّح الاختبارات`),
      agent("صلّحتها."),
      done(),
    ];
    const h = buildHandoff({ events }, opts)!;
    expect(h.text.startsWith('<seework_handoff from="codex" to="grok">')).toBe(true);
    expect(h.text.endsWith("</seework_handoff>")).toBe(true);
    expect(h.text).toContain("Do not re-run the commands");
    expect(h.text).toContain("The files on disk are the source of truth");
    const order = ["## Original task", "أضف صفحة تسجيل الدخول", "## Latest plan (approved)", "1. صلّح الاختبارات", "## File changes", "## Commands run", "## Conversation", "### Turn 1", "### Turn 2"];
    const positions = order.map((s) => h.text.indexOf(s));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(h.text).toContain("- src/login.ts (edit): approved");
    expect(h.text).toContain("- src/secret.ts (edit): rejected — reason: لا تلمس هذا الملف");
    expect(h.text).toContain("- `npm test`: exit 1");
    expect(h.text).toContain("- `rm -rf dist`: rejected");
    expect(h.text).toContain("Agent (final reply): صلّحتها.");
    // ما ينتقل: التفكير وسطور الأدوات
    expect(h.text).not.toContain("سر داخلي");
    expect(h.text).not.toContain("قرأ src/login.ts");
    expect(h.messages).toBe(4);
    expect(h.chars).toBe(Array.from(h.text).length);
  });

  it("المرفقات باسمها بس، والخطة المقترحة تتقدّم على المعتمدة", () => {
    const h = buildHandoff({ events: [user("شوف الصورة", { files: [{ name: "shot.png", path: "C:/u/shot.png" }] }), agent("تمام"), done()], pendingPlan: "خطة مقترحة" }, opts)!;
    expect(h.text).toContain("[attachments: shot.png]");
    expect(h.text).not.toContain("C:/u/shot.png");
    expect(h.text).toContain("## Latest plan (proposed)\nخطة مقترحة");
  });

  it("فوق الحد: الأدوار الأحدث كاملة، والأقدم تختصر ثم تنشال، والنص ما يتجاوز الحد", () => {
    const events: HistoryEvent[] = [];
    for (let i = 1; i <= 30; i++) events.push(user(`رسالة ${i} ${"س".repeat(900)}`), agent(`رد ${i} ${"ج".repeat(900)}`), done());
    const h = buildHandoff({ events }, { ...opts, maxChars: 12_000 })!;
    expect(h.chars).toBeLessThanOrEqual(12_000);
    // آخر دور كامل
    expect(h.text).toContain(`رد 30 ${"ج".repeat(900)}`);
    expect(h.text).toMatch(/\(\d+ earlier turns omitted to fit the size limit\)/);
    // الأقدم اللي بقي مختصر (…)
    const kept = [...h.text.matchAll(/### Turn (\d+)/g)].map((m) => Number(m[1]));
    expect(kept.at(-1)).toBe(30);
    expect(h.text).toContain("…");
  });

  it("تنقية الأسرار: مفاتيح sk- وghp_ وxai- وAIza ما تنتقل", () => {
    const keys = ["sk-proj-abcdefghijklmnop1234", "ghp_abcdefghijklmnopqrstuvwxyz123456", "xai-abcdefghijklmnopqrstuvwx", "AIzaSyA1234567890abcdefghijklmnopqrstu"];
    const h = buildHandoff({ events: [user(`المفاتيح: ${keys.join(" ")}`), agent(`استخدمت ${keys[2]}`), done()] }, opts)!;
    for (const k of keys) expect(h.text).not.toContain(k);
  });

  it("العربي ينحفظ كما هو، والقص ما يقطع حرفاً مركّباً", () => {
    const text = "مرحباً بالعالم — اختبار «النقل» ✅ 👩‍💻";
    const h = buildHandoff({ events: [user(text), agent("تمّ"), done()] }, opts)!;
    expect(h.text).toContain(text);
    expect(clipText("👍👍👍👍", 3)).toBe("👍👍…");
    expect(clipText("سلام", 10)).toBe("سلام");
  });

  it("since: الفرق بس بدون المهمة الأصلية، وما فيه شي = null", () => {
    const h = buildHandoff({ events: [user("رسالة جديدة"), agent("رد جديد"), done()] }, { ...opts, since: true })!;
    expect(h.text).toContain("since you last worked on it");
    expect(h.text).not.toContain("## Original task");
    expect(h.text).toContain("User: رسالة جديدة");
    expect(buildHandoff({ events: [] }, opts)).toBeNull();
    expect(buildHandoff({ events: [{ type: "notice", sessionId: sid, text: "x" }] }, opts)).toBeNull();
  });
});
