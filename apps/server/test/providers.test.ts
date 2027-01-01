import { describe, expect, it } from "vitest";
import { engineCaps, ENGINES, isCustomAcpEngine } from "@seework/shared";
import { ACP_AGENTS, acpAgent } from "../src/engines/acp-agents.js";
import { safeModeFor, safeModeOption } from "../src/engines/acp-map.js";
import { setupCommand } from "../src/engines/check.js";
import { createAdapter } from "../src/engines/index.js";
import { engineProvider, PROVIDERS, SIGN_IN_ENGINES } from "../src/engines/providers.js";
import { trustOptions } from "../src/projectTrust.js";

describe("تعريف المحرّكات في مكان واحد", () => {
  it("كل محرّك في ENGINES له تعريف بنفس الترتيب، والعكس", () => {
    expect(PROVIDERS.map((p) => p.engine)).toEqual(ENGINES.filter((e) => !isCustomAcpEngine(e.id) && !e.builtIn).map((e) => e.id));
  });

  it("كل محرّك له محوّل وأمر تثبيت، ووكلاء ACP وسائطهم ثابتة وآمنة لـ cmd.exe", async () => {
    for (const p of PROVIDERS) {
      const adapter = createAdapter(p.engine);
      expect(adapter, p.engine).toBeTruthy();
      await adapter.close();
      for (const platform of ["win32", "linux"] as const) expect(setupCommand(p.engine, "install", platform), p.engine).toBeTruthy();
      for (const a of p.acp?.args ?? []) expect(a).toMatch(/^[\w.:-]+$/);
    }
    expect(ACP_AGENTS.map((a) => a.engine)).toEqual(["cursor", "gemini", "grok", "antigravity", "copilot", "kiro"]);
  });

  it("Copilot وKiro: أوامرهم من توثيقهم الرسمي", () => {
    expect(acpAgent("copilot")).toMatchObject({ commands: ["copilot"], args: ["--acp", "--stdio"], loginCommand: "copilot login" });
    expect(setupCommand("copilot", "install", "win32")).toBe("npm install -g @github/copilot");
    expect(acpAgent("kiro")).toMatchObject({ commands: ["kiro-cli"], args: ["acp"], loginCommand: "kiro-cli login" });
    expect(setupCommand("kiro", "install", "win32")).toBe("irm 'https://cli.kiro.dev/install.ps1' | iex");
  });

  it("القواعد الخاصة لصاحبها بس", () => {
    expect(SIGN_IN_ENGINES).toEqual(["claude-code", "codex"]);
    expect(PROVIDERS.filter((p) => p.planTextFiles).map((p) => p.engine)).toEqual(["codex"]);
    expect(PROVIDERS.filter((p) => p.nativeReadPolicy).map((p) => p.engine)).toEqual(["opencode"]);
    expect(PROVIDERS.filter((p) => p.cliEnv).map((p) => p.engine)).toEqual(["claude-code"]);
    expect(engineProvider("acp-mine")).toBeUndefined();
    for (const e of ENGINES) expect(Object.keys(trustOptions(e.id)), e.id).toEqual({ claude: ["projectLaunch"], project: ["projectTrusted"], none: [] }[engineCaps(e.id).trust ?? "none"]);
  });
});

describe("أوضاع الوكيل اللي تتخطى الموافقات", () => {
  const mode = (currentModeId: string, ...names: string[]) => ({ currentModeId, availableModes: names.map((name) => ({ id: `https://x/modes#${name.toLowerCase()}`, name })) });

  it("Autopilot يتبدّل لـ Agent حتى لو المعرّف رابط", () => {
    expect(safeModeFor(mode("https://x/modes#autopilot", "Plan", "Agent", "Autopilot"))).toEqual({ needed: true, modeId: "https://x/modes#agent" });
    expect(safeModeFor(mode("https://x/modes#agent", "Plan", "Agent", "Autopilot"))).toEqual({ needed: false });
    for (const id of ["allow-all", "trust_all", "Approve for me", "auto pilot"]) expect(safeModeFor({ currentModeId: id, availableModes: [] }).needed, id).toBe(true);
    for (const id of ["vibe", "spec", "agent", "plan"]) expect(safeModeFor({ currentModeId: id, availableModes: [] }).needed, id).toBe(false);
  });

  it("مفتاح Allow all يتطفّى لو كان شغّال، والخيارات العادية ما تتغيّر", () => {
    const select = (currentValue: string) => ({ id: "allow_all", name: "Allow all", type: "select" as const, currentValue, options: [{ value: "on", name: "On" }, { value: "off", name: "Off" }] });
    expect(safeModeOption([select("on")])).toEqual({ needed: true, configId: "allow_all", value: "off" });
    expect(safeModeOption([select("off")])).toEqual({ needed: false });
    expect(safeModeOption([{ id: "allow_all", name: "Allow all", type: "boolean", currentValue: true }])).toEqual({ needed: true, configId: "allow_all", value: false });
    expect(safeModeOption([{ id: "web", name: "Web search", type: "boolean", currentValue: true }])).toEqual({ needed: false });
  });
});
