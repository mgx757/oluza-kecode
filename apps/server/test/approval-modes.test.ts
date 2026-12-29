import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { autoApprove, type ApprovalMode, type ServerEvent } from "@seework/shared";
import { Session } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), "seework-modes-"));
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
    safeShell: ["Bash", { command: "pwd" }],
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
  it.each(["claude-code", "codex", "opencode"] as const)("keeps child and foreign requests out of %s root approvals", async (engine) => {
    const adapter = new FakeAdapter();
    const events: ServerEvent[] = [];
    const session = new Session(tmp(), (event) => events.push(event), engine, adapter, { approvalMode: "full" });
    adapter.host.onEngineSessionId("root");
    const base = { kind: "tool" as const, tool: "Shell", input: { command: "pwd" }, signal: new AbortController().signal };
    expect(await adapter.host.requestApproval({ ...base, origin: { subagentId: "child" } })).toMatchObject({ approved: false });
    expect(await adapter.host.requestApproval({ ...base, origin: { sessionId: "foreign" } })).toMatchObject({ approved: false });
    expect(events.filter((event) => event.type === "tool-request")).toEqual([]);
    expect(await adapter.host.requestApproval({ ...base, origin: { sessionId: "root" } })).toMatchObject({ approved: true });
    expect(events.find((event) => event.type === "approval-resolved")).toMatchObject({ auto: true });
    await session.close();
  });

  it("revokes a pending root approval when the native session is replaced", async () => {
    const { adapter, session, ofType, ask } = setup("partial");
    adapter.host.onEngineSessionId("old-root");
    const decision = ask("Bash", { command: "git status" });
    const approvalId = ofType("tool-request")[0].request.id;
    adapter.host.onEngineSessionId("new-root");
    await session.approve(approvalId);
    expect(await decision).toMatchObject({ approved: false });
    expect(ofType("approval-resolved")).toEqual([expect.objectContaining({ id: approvalId, approved: false, cancelled: true })]);
  });
  const table: Record<ApprovalMode, Record<keyof ReturnType<typeof requests>, Outcome>> = {
    partial: { read: "auto", editInside: "waits", editOutside: "rejected", safeShell: "waits", dangerShell: "waits" },
    full: { read: "auto", editInside: "auto", editOutside: "auto", safeShell: "auto", dangerShell: "auto" },
  };
  for (const mode of ["partial", "full"] as const) {
    for (const [key, expected] of Object.entries(table[mode])) {
      it(`${mode}: ${key} → ${expected}`, async () => {
        expect(await outcome(mode, key as keyof ReturnType<typeof requests>)).toBe(expected);
      });
    }
  }

  it.each(["claude-code", "codex", "opencode"] as const)("requires explicit approval for a risky command on %s", async (engine) => {
    const cwd = tmp();
    const events: ServerEvent[] = [];
    const adapter = new FakeAdapter();
    const session = new Session(cwd, (e) => events.push(e), engine, adapter, { approvalMode: "partial" });
    const decision = adapter.host.requestApproval({ kind: "tool", tool: "Shell", input: { command: "rm -rf build" }, signal: new AbortController().signal });
    expect(events.some((e) => e.type === "approval-resolved")).toBe(false);
    const card = events.find((e) => e.type === "tool-request")!;
    await session.approve(card.request.id);
    expect(await decision).toMatchObject({ approved: true });
    expect(events.find((e) => e.type === "approval-resolved")).toEqual(expect.objectContaining({ id: card.request.id, approved: true }));
    expect(events.find((e) => e.type === "approval-resolved")).not.toHaveProperty("auto");
  });

  it("records the shell snapshot only after manual approval", async () => {
    const { session, ask, ofType } = setup("partial");
    // المجلد مو git: اللقطة تتسجّل «not-git» بدل ما تنتجاوز، ونهاية الأمر تنشر بطاقة التغييرات
    const files = (session as unknown as { files: { hasShellRun(callId: string): boolean } }).files;
    const decision = ask("Bash", { command: "npm run build" }, "call-1");
    expect(files.hasShellRun("call-1")).toBe(false);
    await session.approve(ofType("tool-request")[0].request.id);
    expect(await decision).toMatchObject({ approved: true });
    expect(files.hasShellRun("call-1")).toBe(true);
  });

  it("الأسئلة (AskUserQuestion) تنتظر المستخدم في كل الأوضاع", async () => {
    const { session, ofType, ask } = setup("full");
    void ask("AskUserQuestion", { questions: [{ question: "أي لون؟", header: "لون", options: [{ label: "أحمر", description: "" }, { label: "أزرق", description: "" }], multiSelect: false }] });
    await new Promise((r) => setTimeout(r, 10));
    expect(ofType("question-request")).toHaveLength(1);
    expect(session.info().status).toBe("awaiting-answer");
  });

  it("reevaluates pending approvals when the mode changes", async () => {
    const { session, ofType, ask } = setup("partial");
    const safe = ask("Grep", { pattern: "x" });
    const push = ask("Bash", { command: "git push origin main" });
    expect(ofType("tool-request")).toHaveLength(2);
    await session.setApprovalMode("partial");
    expect(await safe).toMatchObject({ approved: true });
    expect(ofType("approval-resolved")).toEqual([expect.objectContaining({ id: ofType("tool-request")[0].request.id, approved: true, auto: true })]);
    expect(session.info().status).toBe("awaiting-approval");
    session.reject(ofType("tool-request")[1].request.id);
    expect(await push).toMatchObject({ approved: false });
  });

  it("asks before accessing paths through a link outside the session", async () => {
    const { cwd, session, ask, ofType } = setup("partial");
    const link = path.join(cwd, "linked");
    symlinkSync(tmp(), link, process.platform === "win32" ? "junction" : "dir");
    const decision = ask("Read", { file_path: path.join(link, "private.txt") });
    expect(ofType("approval-resolved")).toHaveLength(0);
    session.reject(ofType("tool-request")[0].request.id);
    expect(await decision).toMatchObject({ approved: false });
  });

  it("restores selected modes, including modes saved before the selection flag", async () => {
    const store = new SessionStore(tmp());
    const cwd = tmp();
    const s = new Session(cwd, () => {}, "claude-code", new FakeAdapter(), { store });
    const meta = store.listMeta()[0];
    expect(meta.approvalMode).toBe("partial");
    const again = new Session(cwd, () => {}, "claude-code", new FakeAdapter(), { store, restore: { ...meta, approvalMode: "partial" } });
    expect(again.info().approvalMode).toBe("partial");
    await s.setApprovalMode("partial");
    const selected = new Session(cwd, () => {}, "claude-code", new FakeAdapter(), { store, restore: store.listMeta()[0] });
    expect(selected.info().approvalMode).toBe("partial");
  });

  it.each([["نسخة مستقلة", "worktree", "auto"], ["مجلد مؤقت", "scratch", "auto"], ["مجلد المشروع", "direct", "waits"]] as const)("الجزئي في %s: التعديل %s → %s", async (_name, kind, expected) => {
    const cwd = tmp();
    const events: ServerEvent[] = [];
    const adapter = new FakeAdapter();
    const workspace = kind === "worktree" ? { mode: "worktree", originalDir: tmp(), git: true, worktreePath: cwd, branch: "b", baseCommit: "c", state: "active" } : { mode: "direct", originalDir: cwd, git: false, ...(kind === "scratch" ? { scratch: true } : {}) };
    const session = new Session(cwd, (e) => events.push(e), "claude-code", adapter, { approvalMode: "partial", workspace: workspace as never });
    const ask = (tool: string, input: Record<string, unknown>) => void adapter.host.requestApproval({ kind: "tool", tool, input, signal: new AbortController().signal });
    ask("Write", { file_path: path.join(cwd, "a.txt"), content: "hi" });
    await new Promise((r) => setTimeout(r, 30));
    expect(events.filter((e) => e.type === "approval-resolved")).toHaveLength(expected === "auto" ? 1 : 0);
    // ملف يقرر وش ينشغّل لاحقاً، والأوامر: تسأل في كل مكان
    ask("Write", { file_path: path.join(cwd, "package.json"), content: "{}" });
    ask("Bash", { command: "ls" });
    await new Promise((r) => setTimeout(r, 30));
    expect(events.filter((e) => e.type === "approval-resolved")).toHaveLength(expected === "auto" ? 1 : 0);
    await session.close();
  });

  it("«يسأل دائماً» القديم يصير جزئي: محادثة محفوظة به أو بدون وضع، وطلب من جوال أقدم", async () => {
    const store = new SessionStore(tmp());
    const cwd = tmp();
    const s = new Session(cwd, () => {}, "claude-code", new FakeAdapter(), { store });
    const { approvalMode: _m, ...meta } = store.listMeta()[0];
    for (const saved of [{ ...meta, approvalMode: "ask" }, meta]) expect(new Session(cwd, () => {}, "claude-code", new FakeAdapter(), { store, restore: saved as never }).info().approvalMode).toBe("partial");
    await s.setApprovalMode("full");
    await s.setApprovalMode("ask");
    expect(s.info().approvalMode).toBe("partial");
  });

  it("وضع غير معروف يُرفض", async () => {
    const { session } = setup("partial");
    await expect(session.setApprovalMode("yolo")).rejects.toThrow("وضع الموافقات غير معروف");
  });
});

describe("autoApprove (القواعد)", () => {
  const cwd = process.platform === "win32" ? "D:\\proj" : "/home/u/proj";
  const inside = (p: string) => path.join(cwd, p);
  it("الوصول الكامل يوافق على كل شي إلا أسئلة الوكيل", () => {
    for (const command of ["git push origin main", "rm -rf src", "echo x > .git/config", "npm test", "ls -la /"]) {
      expect(autoApprove("full", { kind: "tool", tool: "Bash", input: { command } }, cwd)).toBe(true);
    }
    expect(autoApprove("full", { kind: "tool", tool: "Shell", input: { command: "ls", cwd: outside } }, cwd)).toBe(true);
    expect(autoApprove("full", { kind: "tool", tool: "WebFetch", input: { url: "https://example.com" } }, cwd)).toBe(true);
    expect(autoApprove("full", { kind: "tool", tool: "Read", input: { file_path: outside } }, cwd)).toBe(true);
    expect(autoApprove("full", { kind: "tool", tool: "Write", input: { file_path: inside(".git/hooks/pre-commit") } }, cwd)).toBe(true);
    expect(autoApprove("full", { kind: "edit", files: [{ filePath: "src/a.ts", delete: true }] }, cwd)).toBe(true);
    expect(autoApprove("full", { kind: "edit", files: [{ filePath: "src/a.ts", raw: true }] }, cwd)).toBe(true);
    expect(autoApprove("full", { kind: "tool", tool: "AskUserQuestion", input: {} }, cwd)).toBe(false);
  });

  it("الوصول الجزئي: الشبكة والأوامر (حتى أوامر القراءة) تسأل", () => {
    expect(autoApprove("partial", { kind: "tool", tool: "WebSearch", input: { query: "x" } }, cwd)).toBe(false);
    expect(autoApprove("partial", { kind: "tool", tool: "Bash", input: { command: "ls" } }, cwd)).toBe(false);
    expect(autoApprove("partial", { kind: "tool", tool: "Shell", input: { command: "npm test", cwd } }, cwd)).toBe(false);
    expect(autoApprove("partial", { kind: "tool", tool: "Grep", input: { pattern: "x" } }, cwd)).toBe(true);
    expect(autoApprove("partial", { kind: "tool", tool: "Read", input: { file_path: outside } }, cwd)).toBe(false);
    expect(autoApprove("partial", { kind: "tool", tool: "Write", input: { file_path: inside(".git/hooks/pre-commit") } }, cwd)).toBe(false);
    expect(autoApprove("partial", { kind: "tool", tool: "Write", input: { file_path: inside(".gitignore") } }, cwd)).toBe(true);
  });

  it("تعديلات Codex في الوصول الجزئي: داخل المجلد تلقائية، والحذف والتغيير الخام وبرا المجلد تسأل", () => {
    expect(autoApprove("partial", { kind: "edit", files: [{ filePath: "src/a.ts" }] }, cwd)).toBe(true);
    expect(autoApprove("partial", { kind: "edit", files: [{ filePath: "src/a.ts", delete: true }] }, cwd)).toBe(false);
    expect(autoApprove("partial", { kind: "edit", files: [{ filePath: "src/a.ts", raw: true }] }, cwd)).toBe(false);
    expect(autoApprove("partial", { kind: "edit", files: [{ filePath: "src/a.ts", movePath: "../b.ts" }] }, cwd)).toBe(false);
  });

  it("بدون وضع ما يوافق على شي", () => {
    expect(autoApprove(undefined, { kind: "edit", files: [{ filePath: "a" }] }, cwd)).toBe(false);
  });
});

describe("الوصول الجزئي: الملف الحساس ما ينوافق عليه تلقائياً", () => {
  const cwd = process.cwd();
  const tool = (name: string, input: Record<string, unknown>) => autoApprove("partial", { kind: "tool", tool: name, input }, cwd);
  const inside = (p: string) => `${cwd}/${p}`;

  it("Read وGrep وNotebookRead على ملف أسرار أو مفتاح يسألون", () => {
    for (const file of [".env", "server.pem", "id_rsa", ".npmrc", "credentials.json", ".ssh/key"]) expect(tool("Read", { file_path: inside(file) }), file).toBe(false);
    expect(tool("Grep", { pattern: "KEY", glob: "*.env" })).toBe(false);
    expect(tool("Grep", { pattern: "KEY", path: inside("certs/server.key") })).toBe(false);
    for (const command of ["cat .env", "type server.pem", "Get-Content .npmrc"]) expect(tool("Bash", { command }), command).toBe(false);
  });

  it("الملف العادي مثل قبل، والوصول الكامل ما تغيّر", () => {
    expect(tool("Read", { file_path: inside("src/a.ts") })).toBe(true);
    expect(tool("Grep", { pattern: ".env", path: inside("src") })).toBe(true);
    expect(autoApprove("full", { kind: "tool", tool: "Read", input: { file_path: inside(".env") } }, cwd)).toBe(true);
    expect(autoApprove("full", { kind: "tool", tool: "Bash", input: { command: "cat .env" } }, cwd)).toBe(true);
  });
});
