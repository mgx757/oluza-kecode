import { describe, expect, it } from "vitest";
import { RemoteStore } from "../src/remoteStore";

describe("RemoteStore", () => {
  it("ياخذ أحداث الوصول البعيد بس، ويمسح نتيجة السباق", () => {
    const s = new RemoteStore();
    let calls = 0;
    s.subscribe(() => calls++);
    expect(s.handle({ type: "preferences", prefs: { handoff: true, autoCompact: true, maxParallelTasks: 3, autoCompactAt: 85, contextLimit: 0, allowAgentDelegation: true, agentListsProjects: true, agentChats: true, agentApp: true, shareClaudeExtras: true, delegationTimeoutMin: 30, autoEngine: false, judgeEngine: "", warnLargeReads: true, outputStyle: "default", outputStyleText: "" } })).toBe(false);
    expect(s.handle({ type: "remote-status", status: { enabled: true, state: "on", port: 47317, devices: [], connected: 0 } })).toBe(true);
    expect(s.handle({ type: "remote-pairing", pairing: { outcome: "race" } })).toBe(true);
    expect(s.get().status?.state).toBe("on");
    s.dismissOutcome();
    expect(s.get().pairing).toBeNull();
    expect(calls).toBe(3);
  });
});
