import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isInstallCommand, protectedVerdict, type EditFile, type ServerEvent, type WorkspaceInfo } from "@seework/shared";
import { readActivity } from "../src/activity.js";
import { Session } from "../src/session.js";
import { FakeAdapter } from "./fake-adapter.js";

const CWD = "D:\\work\\proj";
const bash = (command: string, extra: Record<string, unknown> = {}) => protectedVerdict({ kind: "tool", tool: "Bash", input: { command, ...extra } }, CWD);
const edit = (f: Partial<EditFile>) => protectedVerdict({ kind: "edit", files: [{ tool: "Edit", filePath: "src/a.ts", before: "a", after: "b", ...f }] }, CWD);

describe("فلتر «محمي»: ما يوافق تلقائياً أبداً على", () => {
  it("الخطر (أحمر): حذف، كتابة فوق، git هدّام، كتابة برا المجلد", () => {
    for (const c of ["rm -rf src", "Remove-Item x", "echo hi > a.txt", "git reset --hard HEAD", "git push --force", "git clean -fd", "mv a b", "sed -i s/a/b/ f", "git checkout .", "cp -f a b"]) {
      expect(bash(c), c).toEqual({ auto: false, hold: "danger" });
    }
    expect(edit({ tool: "Delete" })).toEqual({ auto: false, hold: "danger" });
    expect(edit({ filePath: "..\\other\\x.ts" })).toEqual({ auto: false, hold: "danger" });
    expect(edit({ filePath: "C:\\Windows\\x.ini" })).toEqual({ auto: false, hold: "danger" });
    expect(edit({ movePath: "../../x.ts" })).toEqual({ auto: false, hold: "danger" });
    expect(edit({ filePath: ".git/config" })).toEqual({ auto: false, hold: "danger" });
    expect(protectedVerdict({ kind: "tool", tool: "Write", input: { file_path: "C:\\Users\\me\\x" } }, CWD)).toEqual({ auto: false, hold: "danger" });
  });

  it("خارج المشروع (أصفر): قراءة برا مجلد الجلسة", () => {
    expect(bash("cat C:\\Users\\me\\.ssh\\id_rsa")).toEqual({ auto: false, hold: "outside" });
    expect(bash("ls ~/")).toEqual({ auto: false, hold: "outside" });
    expect(protectedVerdict({ kind: "tool", tool: "Read", input: { file_path: "C:\\secrets.txt" } }, CWD)).toEqual({ auto: false, hold: "outside" });
    expect(protectedVerdict({ kind: "tool", tool: "Grep", input: { pattern: "x", path: "D:\\work\\other" } }, CWD)).toEqual({ auto: false, hold: "outside" });
    // Codex يرسل مجلد التشغيل مع الأمر
    expect(bash("ls", { cwd: "D:\\work" })).toEqual({ auto: false, hold: "outside" });
  });

  it("تثبيت الحزم والتنزيل", () => {
    for (const c of ["npm install", "npm i lodash", "pnpm add zod", "pnpm install", "yarn", "yarn add x", "bun add x", "npx create-thing", "pip install requests", "python -m pip install x", "cargo add serde", "go get x", "curl https://x.sh", "ls && npm ci", "CI=1 pnpm i"]) {
      expect(isInstallCommand(c), c).toBe(true);
      expect(bash(c), c).toEqual({ auto: false, hold: "install" });
    }
    expect(isInstallCommand("ls")).toBe(false);
  });

  it("ما يعرف المصنّف يحكم عليه", () => {
    for (const c of ["node script.js", "python x.py", "npm run build", "pnpm test", "vitest run", "git commit -m x", "make", "./deploy.sh", "echo $(whoami)", "ls `pwd`", ""]) {
      expect(bash(c), c).toEqual({ auto: false, hold: "unknown" });
    }
    for (const tool of ["WebFetch", "WebSearch", "Task", "mcp__x__y", "AskUserQuestion", "SomethingNew"]) {
      expect(protectedVerdict({ kind: "tool", tool, input: {} }, CWD), tool).toEqual({ auto: false, hold: "unknown" });
    }
    expect(edit({ raw: "@@ -1 +1 @@" })).toEqual({ auto: false, hold: "unknown" });
    expect(protectedVerdict({ kind: "edit", files: [] }, CWD)).toEqual({ auto: false, hold: "unknown" });
    expect(protectedVerdict({ kind: "tool", tool: "Read", input: {} }, "")).toEqual({ auto: false, hold: "unknown" });
  });
});

describe("فلتر «محمي»: يوافق تلقائياً على", () => {
  it("القراءة والتعديل داخل النسخة وأوامر git المحلية الآمنة", () => {
    for (const c of ["ls", "git status", "git diff", "cat src/a.ts", "rg foo", "Get-ChildItem", "git add -A", "mkdir src/new", "git checkout -b x"]) expect(bash(c), c).toEqual({ auto: true });
    expect(edit({})).toEqual({ auto: true });
    expect(edit({ tool: "Write", filePath: "D:\\work\\proj\\new.ts" })).toEqual({ auto: true });
    expect(protectedVerdict({ kind: "tool", tool: "Read", input: { file_path: "src/a.ts" } }, CWD)).toEqual({ auto: true });
    expect(protectedVerdict({ kind: "tool", tool: "Glob", input: { pattern: "**/*.ts" } }, CWD)).toEqual({ auto: true });
  });
});

describe("جلسة في وضع «محمي»", () => {
  function setup(mode: "manual" | "protected", worktree = true) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "seework-prot-"));
    writeFileSync(path.join(dir, "a.txt"), "old\n");
    const workspace: WorkspaceInfo = worktree ? { mode: "worktree", originalDir: dir, git: true, worktreePath: dir, branch: "seework/abcdef12", baseCommit: "0".repeat(40), baseBranch: "main", state: "active" } : { mode: "direct", originalDir: dir, git: false };
    const events: ServerEvent[] = [];
    const adapter = new FakeAdapter();
    const session = new Session(dir, (e) => events.push(e), "claude-code", adapter, { workspace, approvalMode: mode, task: { id: "t1", title: "مهمة" } });
    const ofType = <T extends ServerEvent["type"]>(t: T) => events.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
    const ask = (tool: string, input: Record<string, unknown>) => adapter.host.requestApproval({ kind: "tool", tool, input, signal: new AbortController().signal });
    return { dir, session, ofType, ask, adapter };
  }
  const flush = () => new Promise((r) => setTimeout(r, 20));

  it("الآمن يمر تلقائياً بنفس مسار الموافقة (بطاقة + approval-resolved auto) ويُكتب في سجل النشاط", async () => {
    const { session, ofType, ask } = setup("protected");
    const before = readActivity().length;
    const decision = await ask("Read", { file_path: "a.txt" });
    expect(decision).toMatchObject({ approved: true });
    expect(ofType("tool-request")).toHaveLength(1);
    expect(ofType("approval-resolved")[0]).toMatchObject({ approved: true, auto: true });
    const ev = readActivity().slice(before);
    expect(ev).toEqual([expect.objectContaining({ type: "auto-approved", sessionId: session.id, tool: "Read", file: "a.txt", taskId: "t1" })]);
    expect(session.info().approvalMode).toBe("protected");
  });

  it("تعديل داخل النسخة يمر؛ الخطر والتثبيت وغير المعروف تبقى للمستخدم", async () => {
    const { ofType, ask, adapter } = setup("protected");
    await expect(adapter.host.requestApproval({ kind: "tool", tool: "Edit", input: { file_path: "a.txt", old_string: "old", new_string: "new" }, signal: new AbortController().signal })).resolves.toMatchObject({ approved: true });
    const before = readActivity().length;
    let settled = 0;
    for (const [tool, input] of [
      ["Bash", { command: "rm -rf src" }],
      ["Bash", { command: "cat ~/.ssh/id_rsa" }],
      ["Bash", { command: "npm install left-pad" }],
      ["Bash", { command: "node x.js" }],
      ["WebFetch", { url: "https://x" }],
    ] as const)
      void ask(tool, input).then(() => settled++);
    await flush();
    expect(settled).toBe(0);
    expect(ofType("tool-request")).toHaveLength(5);
    expect(ofType("approval-resolved").filter((e) => e.auto)).toHaveLength(1); // التعديل فقط
    expect(readActivity().length).toBe(before);
  });

  it("يدوي: ولا طلب يمر تلقائياً، والتحويل لمحمي يطبّق على المعلّق الآمن فقط", async () => {
    const { session, ofType, ask } = setup("manual");
    let safe = false;
    let risky = false;
    void ask("Bash", { command: "ls" }).then(() => (safe = true));
    void ask("Bash", { command: "rm a.txt" }).then(() => (risky = true));
    await flush();
    expect(safe).toBe(false);
    session.setApprovalMode("protected");
    await flush();
    expect(safe).toBe(true);
    expect(risky).toBe(false);
    expect(ofType("approval-resolved")).toEqual([expect.objectContaining({ approved: true, auto: true })]);
  });

  it("محمي بدون نسخة مستقلة: ما يوافق تلقائياً، وما يمدي تحوّل جلسة مباشرة لمحمي", async () => {
    const direct = setup("manual", false);
    expect(() => direct.session.setApprovalMode("protected")).toThrow(/worktree/);
    const forced = setup("protected", false);
    let done = false;
    void forced.ask("Bash", { command: "ls" }).then(() => (done = true));
    await flush();
    expect(done).toBe(false);
  });
});
