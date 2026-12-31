import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ServerEvent } from "@seework/shared";
import { cleanConfigDir } from "../src/projectTrust.js";
import { ENGINE_RESTARTED_NOTICE, Session, TRUST_CHANGED_IDLE_NOTICE, TRUST_CHANGED_RUNNING_NOTICE, type ProjectLaunchFn } from "../src/session.js";
import { FakeAdapter } from "./fake-adapter.js";

function setup(fn?: ProjectLaunchFn) {
  const events: ServerEvent[] = [];
  const adapter = new FakeAdapter();
  const dir = mkdtempSync(path.join(os.tmpdir(), "seework-st-"));
  const s = new Session(dir, (e) => events.push(e), "claude-code", adapter, { workspace: { mode: "direct", originalDir: dir, git: false }, ...(fn ? { projectLaunch: fn } : {}) });
  const notices = () => events.filter((e): e is Extract<ServerEvent, { type: "notice" }> => e.type === "notice");
  return { s, adapter, dir, notices };
}

describe("Session: إعدادات المشروع", () => {
  it("يمرر project للمحوّل، والأسطر ما تتكرر مع كل تشغيل للعملية", () => {
    const launch = { configRoot: "x", mcpServers: {}, claudeMdExcludes: [] };
    const { adapter, notices } = setup(() => ({ launch, notices: ["خادم MCP «a» تغيّر"] }));
    expect(adapter.options.project?.()).toBe(launch);
    expect(adapter.options.project?.()).toBe(launch);
    expect(notices().map((n) => n.text)).toEqual(["خادم MCP «a» تغيّر"]);
  });

  it("بدون projectLaunch (Codex مثلاً) ما فيه project ولا trustRoot", () => {
    const { s, adapter } = setup();
    expect(adapter.options.project).toBeUndefined();
    expect(s.trustRoot).toBeNull();
  });

  it("فشل التجهيز = بدون إعدادات المشروع مع سطر، والجلسة تكمل", () => {
    const { adapter, notices } = setup(() => {
      throw new Error("قرص ممتلئ");
    });
    expect(adapter.options.project?.()).toBeNull();
    expect(notices()[0].text).toContain("قرص ممتلئ");
  });

  it("تغيّر الثقة: زر إعادة التشغيل لو العملية شغّالة، وسطر عادي لو لا", () => {
    const { s, adapter, notices } = setup(() => ({ launch: null, notices: [] }));
    s.trustChanged();
    adapter.running = true;
    s.trustChanged();
    expect(notices()).toMatchObject([
      { type: "notice", sessionId: s.id, text: TRUST_CHANGED_IDLE_NOTICE },
      { type: "notice", sessionId: s.id, text: TRUST_CHANGED_RUNNING_NOTICE, action: "restart-engine" },
    ]);
  });

  it("restartEngine يعيد تشغيل المحرّك ويكتب سطراً، ويرفض والدور شغّال", async () => {
    const { s, adapter, notices } = setup(() => ({ launch: null, notices: [] }));
    adapter.running = true;
    await s.restartEngine();
    expect(adapter.restarts).toBe(1);
    expect(notices().at(-1)?.text).toBe(ENGINE_RESTARTED_NOTICE);
    await s.send("مرحبا");
    await expect(s.restartEngine()).rejects.toThrow("انتظر حتى ينتهي الدور");
  });

  it("حذف الجلسة يحذف مجلدها النظيف", async () => {
    const { s } = setup(() => ({ launch: null, notices: [] }));
    mkdirSync(path.join(cleanConfigDir(s.id), ".claude"), { recursive: true });
    await s.delete();
    expect(existsSync(cleanConfigDir(s.id))).toBe(false);
  });
});
