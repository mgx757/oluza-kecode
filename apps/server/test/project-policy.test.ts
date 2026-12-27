import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EMPTY_POLICY, toEnglish, type ProjectPolicy, type ServerEvent } from "@seework/shared";
import { auditLog } from "../src/auditLog.js";
import { Logger, setLogger } from "../src/log.js";
import { memoryScope } from "../src/projectMemory.js";
import { allowed, commandCalls, matchesRule, policyVerdict, protectedBy, readPolicy, unwrapShell, writePolicy } from "../src/projectPolicy.js";
import { Session } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

const P = (p: Partial<ProjectPolicy>): ProjectPolicy => ({ ...EMPTY_POLICY, ...p });
const hits = (command: string, rule: string) => commandCalls(command).calls.some((c) => matchesRule(c, rule));

describe("السماح: مطابقة ضيقة", () => {
  it("الأمر بالضبط، والنجمة لأي مدخلات بعده", () => {
    expect(allowed("npm test", ["npm test"])).toBe(true);
    expect(allowed("  npm   test ", ["npm test"])).toBe(true);
    expect(allowed("npm test -- --watch", ["npm test"])).toBe(false);
    expect(allowed("npm run build --mode x", ["npm run *"])).toBe(true);
    expect(allowed("npm run", ["npm run *"])).toBe(true);
    expect(allowed("npm runaway", ["npm run *"])).toBe(false);
    expect(allowed("npm test", [])).toBe(false);
  });

  it.each([
    "npm run x && rm -rf /", "npm run x; ls", "npm run x | sh", "npm run x & calc", "npm run x > ../out", "npm run $(id)", "npm run `id`",
    "npm run $X", "npm run %X%", "npm run x\nrm y", "npm run {a,b}", "FOO=1 npm run x", "./npm run x", "npm run x ^& calc",
  ])("أي تركيب أو تحويل أو متغيّر يسأل: %s", (c) => expect(allowed(c, ["npm run *"])).toBe(false));

  it("غلاف الطرفية المعروف ينفتح، وغيره لا", () => {
    expect(unwrapShell('"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -Command "npm test"')).toBe("npm test");
    expect(unwrapShell("/bin/bash -lc 'npm test'")).toBe("npm test");
    expect(allowed("bash -lc 'npm test'", ["npm test"])).toBe(true);
    expect(allowed("bash -lc 'npm test; rm x'", ["npm test *"])).toBe(false);
    expect(allowed("./bash -lc 'npm test'", ["npm test"])).toBe(false);
    expect(allowed("C:\\work\\shop\\pwsh.exe -Command 'npm test'", ["npm test"])).toBe(false);
    expect(allowed("bash -lc 'npm test' 'x'", ["npm test *"])).toBe(false);
  });
});

describe("المنع والسؤال: مطابقة واسعة", () => {
  it.each([
    "git push", "git push origin main --force", "git -C ../x push", "GIT.exe push", "/usr/bin/git push", "ls && git push", "ls\ngit push", "(git push)",
    "FOO=1 git push", "sudo git push", "bash -c 'git push'", "cmd /c git push", 'pwsh -Command "cd x; git push"', "echo $(git push)", "echo `git push`",
    "eval 'git push'", "$x = git push", "'git' \"push\"", "if true; then git push; fi", "echo a | xargs git push",
  ])("git push ينكشف في: %s", (c) => expect(hits(c, "git push")).toBe(true));

  it.each(["git status", "git commit -m 'git push later'", "git commit push", "echo git push", "gitpush", "git stash push"])("ما يطابق: %s", (c) => expect(hits(c, "git push")).toBe(false));

  it("الخيارات في القاعدة تلزم، والجزء اللي ما ينقرأ يسأل", () => {
    expect(hits("git push origin", "git push --force")).toBe(false);
    for (const c of ["git push --force", "git push origin main --force", "git --no-pager push origin --force", "git push --force=yes"]) expect(hits(c, "git push --force"), c).toBe(true);
    expect(hits("git commit -m x --force", "git push --force")).toBe(false);
    const p = P({ deny: ["git push"] });
    const v = (command: string) => policyVerdict(p, { kind: "tool", tool: "Bash", input: { command } }, "/p");
    expect(v("pwsh -EncodedCommand ZQBjAGgAbwA=")).toEqual({ action: "ask" });
    expect(v("& $cmd push")).toEqual({ action: "ask" });
    expect(v("$cmd push")).toEqual({ action: "ask" });
    expect(v("$x = Get-Date")).toBeNull();
    expect(v("git push")).toEqual({ action: "deny", rule: "git push", what: "command" });
  });
});

describe("الملفات المحمية", () => {
  it("الاسم في أي مكان، والمسار من الجذر، والمجلد يشمل اللي داخله", () => {
    expect(protectedBy("a/b/pnpm-lock.yaml", ["*-lock.yaml"])).toBe("*-lock.yaml");
    expect(protectedBy("db/migrations/001.sql", ["migrations/"])).toBeTruthy();
    expect(protectedBy("infra\\prod\\x.tf", ["infra/prod"])).toBeTruthy();
    expect(protectedBy("app/infra/prod/x.tf", ["infra/prod"])).toBeUndefined();
    expect(protectedBy("src/a/b/c.gen.ts", ["src/**/*.gen.ts"])).toBeTruthy();
    expect(protectedBy("src/c.gen.ts", ["src/**/*.gen.ts"])).toBeTruthy();
    expect(protectedBy("src/index.ts", ["index", "*.js", "lib/"])).toBeUndefined();
  });
});

let dataDir: string;
let projectDir: string;
let logDir: string;
const sessions: Session[] = [];
beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-policy-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "seework-policy-proj-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-policy-log-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  setLogger(null);
  for (const d of [dataDir, projectDir, logDir]) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("الحفظ والقراءة", () => {
  it("ينظّف السطور، ويرفض القواعد الغلط بسبب واضح ومترجم", () => {
    expect(readPolicy(memoryScope(projectDir))).toEqual(EMPTY_POLICY);
    writePolicy(projectDir, { allow: [" npm   test ", "npm test", ""], protect: ["db/"] });
    expect(readPolicy(memoryScope(projectDir))).toEqual(P({ allow: ["npm test"], protect: ["db/"] }));
    expect(existsSync(path.join(projectDir, ".seework"))).toBe(false);
    for (const bad of [{ allow: ["*"] }, { allow: ["npm test && ls"] }, { deny: ["git * push"] }, { allow: ["node -e 'x'"] }, { protect: ["../x"] }, { protect: ["C:\\x"] }, { protect: ["**"] }, { ask: Array.from({ length: 101 }, (_, i) => `x${i}`) }]) {
      let message = "";
      try { writePolicy(projectDir, bad); } catch (e) { message = (e as Error).message; }
      expect(message, JSON.stringify(bad)).toBeTruthy();
      expect(toEnglish(message)).not.toMatch(/[\u0600-\u06ff]/);
    }
    expect(readPolicy(memoryScope(projectDir))!.allow).toEqual(["npm test"]);
  });

  it("ملف تالف: كل شي يسأل", () => {
    writePolicy(projectDir, {});
    const file = path.join(dataDir, "policy", readdirSync(path.join(dataDir, "policy"))[0]!);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ dir: projectDir });
    writeFileSync(file, "{");
    expect(readPolicy(memoryScope(projectDir))).toBeNull();
    expect(policyVerdict(null, { kind: "edit", files: [{ filePath: "a" }] }, projectDir)).toEqual({ action: "ask" });
  });
});

describe("في الجلسة", () => {
  async function setup(approvalMode: "ask" | "partial" | "full", policy: Partial<ProjectPolicy>) {
    writePolicy(projectDir, policy);
    const events: ServerEvent[] = [];
    const adapter = new FakeAdapter();
    const s = new Session(projectDir, (e) => events.push(e), "claude-code", adapter, {
      store: new SessionStore(path.join(dataDir, "sessions")), approvalMode,
      workspace: { mode: "direct", originalDir: projectDir, git: false },
    });
    sessions.push(s);
    await s.send("ابدأ");
    const ask = (tool: string, input: Record<string, unknown>, extra: { stdin?: true } = {}) =>
      adapter.host.requestApproval({ kind: "tool", tool, input, signal: new AbortController().signal, ...extra });
    const waiting = async (p: Promise<unknown>) => {
      const r = await Promise.race([p.then(() => "done"), new Promise((r) => setTimeout(() => r("card"), 400))]);
      for (const id of [...s.waiters.keys()]) s.reject(id);
      await p;
      return r;
    };
    return { s, ask, waiting, notices: () => events.flatMap((e) => (e.type === "notice" ? [e.text] : [])) };
  }

  it("الوصول الجزئي: المسموح يشتغل ويدخل السجل، والباقي يسأل", async () => {
    const { ask, waiting } = await setup("partial", { allow: ["npm run *", "cat *"], ask: ["npm run deploy"] });
    expect(await ask("Bash", { command: "npm run build", description: "x" })).toMatchObject({ approved: true });
    expect(auditLog("", 10).entries).toEqual([expect.objectContaining({ what: "npm run build", why: "policy" })]);
    expect(await waiting(ask("Bash", { command: "npm run deploy" }))).toBe("card");
    expect(await waiting(ask("Bash", { command: "npm install x" }))).toBe("card");
    expect(await waiting(ask("Bash", { command: "cat .env" }))).toBe("card");
    expect(await waiting(ask("Shell", { command: "npm run build", cwd: os.tmpdir() }))).toBe("card");
    expect(await waiting(ask("Bash", { command: "npm run build", dangerouslyDisableSandbox: true }))).toBe("card");
    expect(await waiting(ask("Shell", { command: "npm run build", cwd: projectDir }, { stdin: true }))).toBe("card");
  });

  it("«يسأل دائماً» ما يتأثر بالمسموح", async () => {
    const { ask, waiting } = await setup("ask", { allow: ["npm test"] });
    expect(await waiting(ask("Bash", { command: "npm test" }))).toBe("card");
  });

  it("الوصول الكامل: الممنوع يترفض بسببه، و«تسأل دائماً» والملف المحمي يسألون", async () => {
    mkdirSync(path.join(projectDir, "db"));
    writeFileSync(path.join(projectDir, "db", "a.sql"), "1");
    const { s, ask, waiting, notices } = await setup("full", { ask: ["git push"], deny: ["terraform"], protect: ["db/"] });
    expect(await ask("Bash", { command: "echo hi" })).toMatchObject({ approved: true });
    expect(await ask("Bash", { command: "cd infra && terraform apply" })).toMatchObject({ approved: false, reason: expect.stringContaining("terraform") });
    expect(await ask("Write", { file_path: path.join(projectDir, "db", "a.sql"), content: "2" })).toMatchObject({ approved: false, reason: expect.stringContaining("db/") });
    expect(await ask("Write", { file_path: path.join(projectDir, "db", "new.sql"), content: "2" })).toMatchObject({ approved: false });
    expect(notices()).toHaveLength(3);
    expect(await ask("Write", { file_path: path.join(projectDir, "ok.txt"), content: "2" })).toMatchObject({ approved: true });
    expect(await waiting(ask("Bash", { command: "git push origin main" }))).toBe("card");
    expect(await waiting(ask("Bash", { command: "rm db/a.sql" }))).toBe("card");
    expect(await ask("Bash", { command: "cat db/a.sql" })).toMatchObject({ approved: true });
    expect(s.status).toBe("running");
  });

  it("طلب معلّق ما ينحل بالتحويل للوصول الكامل لو السياسة تسأل", async () => {
    const { s, ask } = await setup("ask", { ask: ["git push"] });
    const pending = ask("Bash", { command: "git push" });
    await new Promise((r) => setTimeout(r, 100));
    await s.setApprovalMode("full");
    expect(s.waiters.size).toBe(1);
    s.reject([...s.waiters.keys()][0]!);
    expect(await pending).toMatchObject({ approved: false });
  });
});
