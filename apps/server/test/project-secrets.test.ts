import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_PROJECT_SECRETS } from "@seework/shared";
import { AgentProcs } from "../src/agentProcs.js";
import { userDataDir } from "../src/datadir.js";
import { acpEnvironment, ACP_AGENTS } from "../src/engines/acp-agents.js";
import { openCodeEnvironment } from "../src/engines/opencode-profile.js";
import { Logger, setLogger } from "../src/log.js";
import { memoryScope } from "../src/projectMemory.js";
import { deleteSecret, listSecrets, saveSecret, secretEnv, withVars } from "../src/projectSecrets.js";
import { TerminalManager, type SpawnPty } from "../src/terminal.js";

let dir: string;
let logDir: string;
let scope: string;
const VALUE = "postgres://demo:" + "hidden".repeat(3);
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "seework-secrets-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-secrets-log-"));
  scope = memoryScope(dir);
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(() => {
  setLogger(null);
  for (const d of [dir, logDir]) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("أسرار المشروع", () => {
  it("القيمة ما تنكتب في ملف ولا سجل، والوكيل ما يشوف إلا المسموح", () => {
    saveSecret(scope, dir, { name: "database_url", value: VALUE });
    saveSecret(scope, dir, { name: "API_TOKEN", value: "token-value-1", agent: true });
    expect(listSecrets(scope)).toEqual([{ name: "API_TOKEN", agent: true }, { name: "DATABASE_URL", agent: false }]);
    expect(secretEnv(scope, "user")).toEqual({ API_TOKEN: "token-value-1", DATABASE_URL: VALUE });
    expect(secretEnv(scope, "agent")).toEqual({ API_TOKEN: "token-value-1" });
    const written = [path.join(userDataDir(), "project-secrets"), logDir].flatMap((d) => readdirSync(d).map((f) => readFileSync(path.join(d, f), "utf8"))).join("\n");
    expect(written).toContain("DATABASE_URL");
    expect(written).not.toContain(VALUE);
    expect(written).not.toContain("token-value-1");
  });

  it("تغيير السماح بدون قيمة يبقي القيمة، والحذف يشيلها، ومشروع ثاني ما يشوفها", () => {
    saveSecret(scope, dir, { name: "KEY_A", value: "one" });
    saveSecret(scope, dir, { name: "KEY_A", agent: true });
    expect(secretEnv(scope, "agent")).toEqual({ KEY_A: "one" });
    expect(secretEnv(memoryScope(path.join(dir, "other")), "user")).toEqual({});
    deleteSecret(scope, dir, "KEY_A");
    expect(secretEnv(scope, "user")).toEqual({});
    expect(() => saveSecret(scope, dir, { name: "KEY_A", agent: true })).toThrow("السر غير موجود");
  });

  it("أسماء النظام مرفوضة، وأسماء دخول المحرّكات للطرفية بس", () => {
    for (const name of ["PATH", "node_options", "GIT_SSH_COMMAND", "CLAUDE_CONFIG_DIR", "HTTPS_PROXY", "LD_PRELOAD"]) expect(() => saveSecret(scope, dir, { name, value: "x" })).toThrow(/يستخدمه النظام/);
    for (const name of ["", "1KEY", "A B", "A=B", "مفتاح"]) expect(() => saveSecret(scope, dir, { name, value: "x" })).toThrow(/اسم السر/);
    for (const name of ["ANTHROPIC_BASE_URL", "OPENAI_API_KEY", "GH_TOKEN"]) {
      expect(() => saveSecret(scope, dir, { name, value: "x", agent: true })).toThrow(/المحرّك لدخوله/);
      saveSecret(scope, dir, { name, value: "x" });
    }
    expect(secretEnv(scope, "agent")).toEqual({});
  });

  it("القيمة الفاضية والطويلة وفوق العدد مرفوضة", () => {
    for (const value of ["", "x".repeat(1201), 5]) expect(() => saveSecret(scope, dir, { name: "A", value })).toThrow(/قيمة السر/);
    for (let i = 0; i < MAX_PROJECT_SECRETS; i++) saveSecret(scope, dir, { name: `K${i}`, value: "v" });
    expect(() => saveSecret(scope, dir, { name: "ONE_MORE", value: "v" })).toThrow(/الحد 50/);
  });

  it("الطرفية وعمليات الوكيل تاخذها فعلاً", async () => {
    let env: Record<string, string> = {};
    const spawn = ((_f: string, _a: string[], o: { env: Record<string, string> }) => {
      env = o.env;
      return { pid: 1, onData: () => {}, onExit: () => {}, write: () => {}, resize: () => {}, kill: () => {} };
    }) as unknown as SpawnPty;
    new TerminalManager({ emit: () => {}, spawn, shell: () => ({ file: "sh", args: [] }) }).open("s", dir, 80, 24, { vars: { DATABASE_URL: VALUE } });
    expect(env.DATABASE_URL).toBe(VALUE);

    const procs = new AgentProcs({ cwd: () => dir, vars: () => ({ API_TOKEN: "seen-by-agent" }) });
    const r = await procs.start(`"${process.execPath}" -p process.env.API_TOKEN`.replace(/^/, process.platform === "win32" ? "& " : ""), { waitFor: "seen-by-agent", timeoutSec: 30 });
    expect(r.matched).toBe(true);
    // المجلد ما ينحذف في ويندوز والعملية لسه فيه
    await expect.poll(() => procs.running(), { timeout: 10_000 }).toBe(0);
  });

  it("بيئة OpenCode ووكلاء ACP ما تشيلها، والاسم ما يتكرر بحالة أحرف ثانية", () => {
    const source = { ...process.env, API_TOKEN: "v" };
    expect(openCodeEnvironment(source).API_TOKEN).toBe("v");
    for (const spec of Object.values(ACP_AGENTS)) expect(acpEnvironment(spec!, source).API_TOKEN).toBe("v");
    expect(withVars({ Api_Token: "old", OTHER: "1" }, { API_TOKEN: "new" })).toEqual(process.platform === "win32" ? { OTHER: "1", API_TOKEN: "new" } : { Api_Token: "old", OTHER: "1", API_TOKEN: "new" });
  });
});
