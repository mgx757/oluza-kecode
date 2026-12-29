import { describe, expect, it } from "vitest";
import { COMMAND_ACCESS, authMessage, fromBase64Url, pairingCode, remoteAllowed, toBase64Url, type CommandAccess } from "@seework/shared";

// جدول نوعي: أي محاولة لجدول ناقص تكسر الـ typecheck (الاختبار نفسه ينفحص بـ tsc ضمن pnpm typecheck)
// @ts-expect-error جدول ناقص (بدون كل الأوامر) ما يقبله النوع
const _incomplete: typeof COMMAND_ACCESS = { prompt: "remote" };
void _incomplete;

const entries = Object.entries(COMMAND_ACCESS) as [string, CommandAccess<unknown>][];

describe("COMMAND_ACCESS", () => {
  it("كل أمر remote مسموح، وكل local-only ممنوع", () => {
    for (const [type, access] of entries) {
      if (access === "remote") expect(remoteAllowed({ type }), type).toBe(true);
      if (access === "local-only") expect(remoteAllowed({ type }), type).toBe(false);
    }
  });

  it("الأوامر الأمنية المطلوبة كلها مو remote", () => {
    const mustNotBeRemote = ["remote-enable", "remote-disable", "remote-pair-start", "remote-pair-decide", "remote-device-revoke", "remote-device-rename", "remote-get", "remote-pair-cancel", "engine-setup", "acp-agent-save", "acp-agent-delete", "check-engines", "set-claude-auth", "save-claude-key", "delete-claude-key", "test-claude-key", "set-trust", "forget-trust", "set-checks", "set-project-config", "terminal-open", "terminal-input", "terminal-resize", "terminal-close", "engine-login-start", "engine-login-code", "engine-login-cancel", "claude-logout", "pick-folder-native", "set-approval-mode", "set-preference", "start-session"];
    for (const t of mustNotBeRemote) expect(COMMAND_ACCESS[t as keyof typeof COMMAND_ACCESS], t).not.toBe("remote");
  });

  it("تسجيل دخول المحرّكات بدون طرفية local-only بالضبط زي الطرفية (مو conditional)", () => {
    const sameAsTerminal = ["terminal-open", "terminal-input", "terminal-resize", "terminal-close", "engine-login-start", "engine-login-code", "engine-login-cancel", "claude-logout"] as const;
    for (const t of sameAsTerminal) expect(COMMAND_ACCESS[t], t).toBe("local-only");
    for (const engine of ["claude-code", "codex"]) expect(remoteAllowed({ type: "engine-login-start", engine }), engine).toBe(false);
  });

  it("سقف المهمة مثل سقف المشروع: من الكمبيوتر بس", () => {
    for (const t of ["limit-task", "set-project-config"] as const) expect(COMMAND_ACCESS[t], t).toBe("local-only");
    expect(remoteAllowed({ type: "save-schedule", sessionId: "s", schedule: { title: "x" } })).toBe(true);
    for (const limits of [{ minutes: 5 }, {}, null]) expect(remoteAllowed({ type: "save-schedule", sessionId: "s", schedule: { title: "x", limits } })).toBe(false);
  });

  it("الممنوع هو الافتراضي: نوع مجهول أو شكل غلط", () => {
    for (const bad of [null, undefined, 1, "prompt", [], {}, { type: 5 }, { type: "x-unknown" }, { type: "__proto__" }, { type: "constructor" }, { type: "toString" }, { type: "hasOwnProperty" }]) {
      expect(remoteAllowed(bad), JSON.stringify(bad) ?? String(bad)).toBe(false);
    }
  });

  it("set-approval-mode: التخفيض مسموح، والوصول الكامل لا", () => {
    expect(remoteAllowed({ type: "set-approval-mode", sessionId: "s", mode: "partial" })).toBe(true);
    expect(remoteAllowed({ type: "set-approval-mode", sessionId: "s", mode: "partial" })).toBe(true);
    expect(remoteAllowed({ type: "set-approval-mode", sessionId: "s", mode: "full" })).toBe(false);
    expect(remoteAllowed({ type: "set-approval-mode", sessionId: "s", mode: "FULL" })).toBe(false);
    expect(remoteAllowed({ type: "set-approval-mode", sessionId: "s" })).toBe(false);
  });

  it("start-session: بدون وصول كامل وبدون قرار ثقة", () => {
    expect(remoteAllowed({ type: "start-session", cwd: "C:/x" })).toBe(true);
    expect(remoteAllowed({ type: "start-session", cwd: "C:/x", approvalMode: "partial" })).toBe(true);
    expect(remoteAllowed({ type: "start-session", cwd: "C:/x", approvalMode: "full" })).toBe(false);
    expect(remoteAllowed({ type: "start-session", cwd: "C:/x", trust: { decision: "trusted" } })).toBe(false);
    expect(remoteAllowed({ type: "start-session", cwd: "C:/x", trust: { decision: "untrusted" } })).toBe(false);
  });

  it("set-preference: التفويض يطفى بس، وما يشتغل", () => {
    expect(remoteAllowed({ type: "set-preference", key: "allowAgentDelegation", value: false })).toBe(true);
    expect(remoteAllowed({ type: "set-preference", key: "allowAgentDelegation", value: true })).toBe(false);
    expect(remoteAllowed({ type: "set-preference", key: "allowAgentDelegation", value: "false" })).toBe(false);
    expect(remoteAllowed({ type: "set-preference", key: "agentListsProjects", value: false })).toBe(true);
    expect(remoteAllowed({ type: "set-preference", key: "agentListsProjects", value: true })).toBe(false);
    expect(remoteAllowed({ type: "set-preference", key: "handoff", value: true })).toBe(true);
    expect(remoteAllowed({ type: "set-preference", key: "delegationTimeoutMin", value: 10 })).toBe(true);
    expect(remoteAllowed({ type: "set-preference", key: "somethingNew", value: true })).toBe(false);
  });
});

describe("pairingCode وbase64url", () => {
  it("6 أرقام، ثابت لنفس المدخلات، ويتغيّر بتغيّر المفتاح أو السر", async () => {
    const a = await pairingCode("secret-a", "spki-1");
    expect(a).toMatch(/^\d{6}$/);
    expect(await pairingCode("secret-a", "spki-1")).toBe(a);
    const others = await Promise.all([pairingCode("secret-a", "spki-2"), pairingCode("secret-b", "spki-1"), pairingCode("secret-a", "spki-3")]);
    expect(others.every((c) => c === a)).toBe(false);
  });

  it("base64url ذهاب وعودة، ويرفض الحروف الغريبة", () => {
    const bytes = new Uint8Array([0, 1, 250, 251, 252, 253, 254, 255, 62, 63]);
    const text = toBase64Url(bytes);
    expect(text).toMatch(/^[A-Za-z0-9_-]+$/);
    expect([...fromBase64Url(text)!]).toEqual([...bytes]);
    expect(fromBase64Url("ab+/")).toBeNull();
    expect(fromBase64Url("a.b")).toBeNull();
  });

  it("نص التوقيع يربط الـ challenge والـ Host والجهاز", () => {
    expect(authMessage("c", "h:1", "d")).toBe("seework-auth-v1\nc\nh:1\nd");
  });
});
