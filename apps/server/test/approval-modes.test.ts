import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { autoApprove, type ApprovalMode, type ServerEvent } from "@kecode/shared";
import { Session } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), "kecode-modes-"));
  dirs.push(d);
  return d;
};

function setup(mode: ApprovalMode) {
  const cwd = tmp();
  const events: ServerEvent[] = [];
  const adapter = new FakeAdapter();
  const session = new Session(cwd, (e) => events.push(e), "claude-code", adapter, { approvalMode: mode });
  const ofType = <T extends ServerEvent["type"]>(t: T) => events.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  const ask = (tool: string, input: Record<string, unknown>, callId?: string) => adapter.host.requestApproval({ kind: "tool", tool, input, signal: new AbortController().signal, ...(callId ? { callId } : {}) });
  return { cwd, events, adapter, session, ofType, ask };
}

/** الطلبات الخمسة: قراءة، تعديل داخل المجلد، تعديل برا، أمر آمن، أمر خطر */
const outside = process.platform === "win32" ? "C:\\Windows\\system.ini" : "/etc/hosts";
const requests = (cwd: string) =>
  ({
    read: ["Read", { file_path: path.join(cwd, "a.txt") }],
    editInside: ["Write", { file_path: path.join(cwd, "new.txt"), content: "hi" }],
    editOutside: ["Write", { file_path: outside, content: "x" }],
    safeShell: ["Bash", { command: "npm test" }],
    dangerShell: ["Bash", { command: "rm -rf src" }],
  }) as const;

type Outcome = "auto" | "waits" | "rejected";

/** يرسل الطلب ويرجع: انحل تلقائياً، أو ينتظر المستخدم، أو انرفض (حماية المسار في بناء التعديل) */
async function outcome(mode: ApprovalMode, key: keyof ReturnType<typeof requests>): Promise<Outcome> {
  const { cwd, session, ofType, ask } = setup(mode);
  const [tool, input] = requests(cwd)[key];
  let settled: { approved: boolean } | null = null;
  const p = ask(tool, input as Record<string, unknown>).then((d) => (settled = d));
  for (let i = 0; i < 20 && !settled; i++) await new Promise((r) => setTimeout(r, 5));
  if (settled) {
    if (!(settled as { approved: boolean }).approved) return "rejected";
    expect(ofType("approval-resolved").at(-1)).toMatchObject({ approved: true, auto: true });
    expect(session.info().status).not.toBe("awaiting-approval");
    return "auto";
  }
  expect(session.info().status).toBe("awaiting-approval");
  expect(ofType("approval-resolved")).toHaveLength(0);
  void p;
  return "waits";
}

describe("وضع الموافقات في الخادم", () => {
  const table: Record<ApprovalMode, Record<keyof ReturnType<typeof requests>, Outcome>> = {
    ask: { read: "waits", editInside: "waits", editOutside: "rejected", safeShell: "waits", dangerShell: "waits" },
    partial: { read: "auto", editInside: "auto", editOutside: "rejected", safeShell: "waits", dangerShell: "waits" },
    full: { read: "auto", editInside: "auto", editOutside: "rejected", safeShell: "auto", dangerShell: "waits" },
  };
  for (const mode of ["ask", "partial", "full"] as const) {
    for (const [key, expected] of Object.entries(table[mode])) {
      it(`${mode}: ${key} → ${expected}`, async () => {
        expect(await outcome(mode, key as keyof ReturnType<typeof requests>)).toBe(expected);
      });
    }
  }

  it("البطاقة تنعرض في المحادثة حتى لما تنحل تلقائياً (للسجل والتراجع)", async () => {
    const { cwd, ofType, ask } = setup("full");
    await ask("Bash", { command: "npm run build" });
    expect(ofType("tool-request")).toHaveLength(1);
    expect(ofType("approval-resolved")[0]).toMatchObject({ id: ofType("tool-request")[0].request.id, approved: true, auto: true });
    void cwd;
  });

  it("أمر shell موافَق تلقائياً ياخذ لقطة قبل التنفيذ مثل الموافقة اليدوية (التراجع يشتغل)", async () => {
    const { session, ask } = setup("full");
    // المجلد مو git: اللقطة تتسجّل «not-git» بدل ما تنتجاوز، ونهاية الأمر تنشر بطاقة التغييرات
    const shellRuns = (session as unknown as { shellRuns: Map<string, unknown> }).shellRuns;
    await ask("Bash", { command: "npm run build" }, "call-1");
    expect(shellRuns.has("call-1")).toBe(true);
  });

  it("الأسئلة (AskUserQuestion) تنتظر المستخدم في كل الأوضاع", async () => {
    const { session, ofType, ask } = setup("full");
    void ask("AskUserQuestion", { questions: [{ question: "أي لون؟", header: "لون", options: [{ label: "أحمر", description: "" }, { label: "أزرق", description: "" }], multiSelect: false }] });
    await new Promise((r) => setTimeout(r, 10));
    expect(ofType("question-request")).toHaveLength(1);
    expect(session.info().status).toBe("awaiting-answer");
  });

  it("تغيير الوضع يحل المعلّق اللي يشمله الوضع الجديد ويخلي الباقي", async () => {
    const { session, ofType, ask } = setup("ask");
    const safe = ask("Bash", { command: "npm test" });
    void ask("Bash", { command: "git push origin main" });
    await new Promise((r) => setTimeout(r, 10));
    expect(ofType("tool-request")).toHaveLength(2);
    await session.setApprovalMode("full");
    expect(await safe).toMatchObject({ approved: true });
    expect(ofType("approval-resolved")).toHaveLength(1);
    expect(session.info()).toMatchObject({ approvalMode: "full", status: "awaiting-approval" });
  });

  it("الوضع ينحفظ مع الجلسة ويرجع بعد إعادة التشغيل", async () => {
    const store = new SessionStore(tmp());
    const cwd = tmp();
    const s = new Session(cwd, () => {}, "claude-code", new FakeAdapter(), { store });
    await s.setApprovalMode("partial");
    const meta = store.listMeta()[0];
    expect(meta.approvalMode).toBe("partial");
    const again = new Session(cwd, () => {}, "claude-code", new FakeAdapter(), { store, restore: meta });
    expect(again.info().approvalMode).toBe("partial");
  });

  it("وضع غير معروف يُرفض", async () => {
    const { session } = setup("ask");
    await expect(session.setApprovalMode("yolo")).rejects.toThrow("وضع الموافقات غير معروف");
  });
});

describe("autoApprove (القواعد)", () => {
  const cwd = process.platform === "win32" ? "D:\\proj" : "/home/u/proj";
  const inside = (p: string) => path.join(cwd, p);
  it("الوصول الكامل يسأل عن git push (حتى بدون force) وعن .git", () => {
    expect(autoApprove("full", { kind: "tool", tool: "Bash", input: { command: "git push origin main" } }, cwd)).toBe(false);
    expect(autoApprove("full", { kind: "tool", tool: "Bash", input: { command: "git -C . push" } }, cwd)).toBe(false);
    expect(autoApprove("full", { kind: "tool", tool: "Bash", input: { command: "echo x > .git/config" } }, cwd)).toBe(false);
    expect(autoApprove("full", { kind: "tool", tool: "Write", input: { file_path: inside(".git/hooks/pre-commit") } }, cwd)).toBe(false);
    expect(autoApprove("full", { kind: "tool", tool: "Write", input: { file_path: inside(".gitignore") } }, cwd)).toBe(true);
    expect(autoApprove("full", { kind: "tool", tool: "Bash", input: { command: "git status" } }, cwd)).toBe(true);
  });

  it("الوصول الكامل: الشبكة تلقائية، وأي مسار برا المجلد يسأل (حتى القراءة)", () => {
    expect(autoApprove("full", { kind: "tool", tool: "WebFetch", input: { url: "https://example.com" } }, cwd)).toBe(true);
    expect(autoApprove("full", { kind: "tool", tool: "Read", input: { file_path: outside } }, cwd)).toBe(false);
  });

  it("الوصول الجزئي: الشبكة والأوامر (حتى أوامر القراءة) تسأل", () => {
    expect(autoApprove("partial", { kind: "tool", tool: "WebSearch", input: { query: "x" } }, cwd)).toBe(false);
    expect(autoApprove("partial", { kind: "tool", tool: "Bash", input: { command: "ls" } }, cwd)).toBe(false);
    expect(autoApprove("partial", { kind: "tool", tool: "Grep", input: { pattern: "x" } }, cwd)).toBe(true);
  });

  it("تعديلات Codex: داخل المجلد تلقائية، والحذف والتغيير الخام وبرا المجلد تسأل", () => {
    expect(autoApprove("partial", { kind: "edit", files: [{ filePath: "src/a.ts" }] }, cwd)).toBe(true);
    expect(autoApprove("full", { kind: "edit", files: [{ filePath: "src/a.ts", delete: true }] }, cwd)).toBe(false);
    expect(autoApprove("full", { kind: "edit", files: [{ filePath: "src/a.ts", raw: true }] }, cwd)).toBe(false);
    expect(autoApprove("full", { kind: "edit", files: [{ filePath: "src/a.ts", movePath: "../b.ts" }] }, cwd)).toBe(false);
  });

  it("أمر Codex في مجلد برا الجلسة يسأل", () => {
    expect(autoApprove("full", { kind: "tool", tool: "Shell", input: { command: "npm test", cwd: outside } }, cwd)).toBe(false);
    expect(autoApprove("full", { kind: "tool", tool: "Shell", input: { command: "npm test", cwd } }, cwd)).toBe(true);
  });

  it("ask ما يوافق على شي", () => {
    expect(autoApprove("ask", { kind: "tool", tool: "Read", input: { file_path: inside("a") } }, cwd)).toBe(false);
    expect(autoApprove(undefined, { kind: "edit", files: [{ filePath: "a" }] }, cwd)).toBe(false);
  });
});
