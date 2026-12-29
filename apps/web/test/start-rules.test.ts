import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type EngineStatus, type FolderInfo, type ProjectTrustInfo } from "@seework/shared";
import { engineBlock, startCommand, trustStep } from "../src/startRules";

beforeEach(() => {
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k) });
});
afterEach(() => vi.unstubAllGlobals());

const status = (engine: string, state: string, message?: string) => [{ engine, state, ...(message ? { message } : {}) } as EngineStatus];
const trust = (extra: Partial<ProjectTrustInfo>) => ({ root: "D:\\shop", decision: null, ...extra }) as ProjectTrustInfo;

describe("قواعد بدء المحادثة", () => {
  it("سبب المنع حسب حالة المحرّك، والمفتاح الناقص يفتح إعداداته", () => {
    expect(engineBlock("codex", status("codex", "ready"))).toBeNull();
    expect(engineBlock("codex", status("codex", "needs-api-key"))).toEqual({ kind: "authentication_required", openSettings: true });
    expect(engineBlock("codex", status("codex", "needs-login"))).toEqual({ kind: "authentication_required" });
    expect(engineBlock("codex", status("codex", "not-installed"))).toEqual({ kind: "missing_dependency" });
    expect(engineBlock("codex", status("codex", "unsupported"))).toEqual({ kind: "unsupported_version" });
  });

  it("أمر البدء بالافتراضيات، واللي يحدده المستخدم يغلبها", () => {
    const quick = startCommand("claude-code", { cwd: "", scratch: true });
    expect(quick).toMatchObject({ type: "start-session", engine: "claude-code", cwd: "", scratch: true, approvalMode: "partial" });
    expect(quick.model).toBeTruthy();
    expect(startCommand("claude-code", { cwd: "D:\\shop", model: "opus", approvalMode: "partial", planMode: true })).toMatchObject({ model: "opus", approvalMode: "partial", planMode: true });
  });

  it("نافذة الثقة: محرّك بدون قرار ثقة ما تطلع له، والمستنسخ للتو تطلع له دائماً لين يقرر", () => {
    const folder = { trust: trust({}), openCodeTrust: trust({}) } as FolderInfo;
    expect(trustStep("codex", folder, true)).toBeNull();
    expect(trustStep("claude-code", null, true)).toBeNull();
    expect(trustStep("claude-code", folder, true)).toEqual({ info: folder.trust, fresh: true });
    expect(trustStep("opencode", folder, true)).toEqual({ info: folder.openCodeTrust, fresh: true });
    expect(trustStep("claude-code", { trust: trust({ decision: "untrusted" }) } as FolderInfo, true)?.fresh ?? false).toBe(false);
  });
});
