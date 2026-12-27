import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { codexMcp, listToolkit, readHead } from "../src/toolkit.js";

let root: string;
const put = (file: string, text: string) => {
  const f = path.join(root, file);
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, text);
};
vi.mock("../src/claudeConfig.js", async (original) => ({ ...(await original<object>()), sharedClaudeDir: () => path.join(root, "home", ".claude") }));

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "seework-toolkit-"));
  vi.stubEnv("CODEX_HOME", path.join(root, "codex"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("مركز التخصيص", () => {
  it("رأس الملف: سطر، ونص على أسطر، وبدون رأس", () => {
    expect(readHead('---\nname: "a"\ndescription: >\n  one\n  two\nmodel: opus\n---\nname: no')).toEqual({ name: "a", description: "one two", model: "opus" });
    expect(readHead("# hi")).toEqual({});
  });

  it("يجمع حق المستخدم والمشروع، وما يطلّع مفاتيح MCP", () => {
    const key = "not-for-display-1234";
    put("home/.claude/skills/pdf/SKILL.md", "---\nname: pdf\ndescription: PDFs\n---");
    put("home/.claude/skills/empty/readme.txt", "x");
    put("home/.claude/plugins/installed_plugins.json", JSON.stringify({ version: 2, plugins: { "a@m": [{ version: "1.0" }], "b@m": [{}] } }));
    put("home/.claude/settings.json", JSON.stringify({ enabledPlugins: { "a@m": true } }));
    put("home/.claude.json", JSON.stringify({ mcpServers: { figma: { url: `https://mcp.example.com/x?key=${key}`, headers: { Authorization: key } } } }));
    put("codex/config.toml", `[mcp_servers.db]\ncommand = "C:\\\\bin\\\\db.exe"\nargs = ["${key}"]\n[mcp_servers.db.env]\nK = "${key}"\n`);
    put("proj/.claude/agents/review.md", "---\nname: reviewer\nmodel: sonnet\n---");
    put("proj/.claude/commands/git/ship.md", "go");
    put("proj/.mcp.json", JSON.stringify({ mcpServers: { local: { command: "node", args: [key] } } }));
    const all = listToolkit(path.join(root, "proj"));
    expect(all.map((i) => [i.kind, i.name, i.engine, i.scope, i.description ?? i.model ?? ""].join(" ")).sort()).toEqual([
      "agent reviewer claude-code project sonnet",
      "command git:ship claude-code project ",
      "mcp db codex user db.exe",
      "mcp figma claude-code user mcp.example.com",
      "mcp local claude-code project node",
      "plugin a claude-code user m · 1.0",
      "plugin b claude-code user m",
      "skill pdf claude-code user PDFs",
    ]);
    expect(all.filter((i) => i.outside).map((i) => i.name).sort()).toEqual(["a", "b", "figma"]);
    expect(all.filter((i) => i.off).map((i) => i.name)).toEqual(["b"]);
    expect(JSON.stringify(all)).not.toContain(key);
    expect(listToolkit().every((i) => i.scope === "user")).toBe(true);
  });

  it("config.toml: أقسام env مو خوادم", () => {
    expect(codexMcp('[mcp_servers."my db"]\nurl = "https://x.dev/mcp"\n[mcp_servers.a.env]\ncommand = "no"')).toEqual([{ name: "my db", raw: { url: "https://x.dev/mcp" } }]);
  });
});
