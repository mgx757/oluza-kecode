import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { toEnglish } from "@seework/shared";
import { codexUserMcp, mcpToolApproval } from "../src/engines/codex-mcp.js";
import { addMcp, launchMcp, listMcp, mcpFile, removeMcp, setMcp, splitCommand } from "../src/mcpServers.js";

beforeEach(() => rmSync(mcpFile(), { force: true }));

describe("خوادم MCP من التطبيق", () => {
  it("المفتاح ما ينكتب في الملف ولا القائمة، ويوصل للمحرّك وقت التشغيل", () => {
    const key = "not-for-disk-1234";
    addMcp({ name: "docs", url: "https://mcp.example.com/x", token: key });
    addMcp({ name: "db", command: 'npx -y "@a/b c"', env: `DB_KEY=${key}=x\n\n` });
    expect(readFileSync(mcpFile(), "utf8")).not.toContain(key);
    expect(JSON.stringify(listMcp())).not.toContain(key);
    expect(listMcp().map((i) => [i.name, i.description, i.own])).toEqual([["docs", "mcp.example.com", true], ["db", "npx", true]]);
    expect(launchMcp()).toEqual([
      { name: "docs", url: "https://mcp.example.com/x", headers: { Authorization: `Bearer ${key}` } },
      { name: "db", command: "npx", args: ["-y", "@a/b c"], env: { DB_KEY: `${key}=x` } },
    ]);
  });

  it("المطفّي والمحذوف ما يشتغلون", () => {
    addMcp({ name: "a", url: "http://127.0.0.1:3845/mcp" });
    setMcp("a", false);
    expect(launchMcp()).toEqual([]);
    expect(listMcp()[0]?.off).toBe(true);
    setMcp("a", true);
    expect(launchMcp()).toHaveLength(1);
    removeMcp("a");
    expect(listMcp()).toEqual([]);
  });

  it("يرفض المدخلات الغلط، والأخطاء لها ترجمة", () => {
    addMcp({ name: "a", command: "node" });
    const bad = [
      { name: "seework", command: "x" }, { name: "a__b", command: "x" }, { name: "A", command: "x" }, { name: "a", command: "x" },
      { name: "b", url: "http://example.com" }, { name: "b", url: "https://u:p@example.com" }, { name: "b", url: "nope" }, { name: "b", url: "file:///c:/x" },
      { name: "b", command: " " }, { name: "b", command: "x", env: "oops" }, { name: "b", url: "https://x.dev", token: "a b" }, { name: "b", url: "https://x.dev", token: "a".repeat(3000) },
    ];
    for (const d of bad) {
      let message = "";
      try {
        addMcp(d);
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message, JSON.stringify(d).slice(0, 60)).not.toBe("");
      expect(toEnglish(message)).not.toMatch(/[\u0600-\u06FF]/);
    }
    expect(listMcp()).toHaveLength(1);
  });

  it("ملف تالف: المحادثة تشتغل بدون خوادم، وما ينكتب فوقه", () => {
    writeFileSync(mcpFile(), "{oops");
    expect(launchMcp()).toEqual([]);
    expect(() => addMcp({ name: "a", command: "x" })).toThrow(/تالف/);
    expect(readFileSync(mcpFile(), "utf8")).toBe("{oops");
  });

  it("سطر الأمر: مسارات ويندوز والاقتباس", () => {
    expect(splitCommand('"C:\\Program Files\\x.exe" --a="b c" \'d e\'')).toEqual(["C:\\Program Files\\x.exe", "--a=b c", "d e"]);
  });

  it("Codex: كل أداة تطلب موافقة، والبطاقة من طلبه بس", () => {
    expect(codexUserMcp([{ name: "a", url: "https://x.dev/", headers: {} }])).toEqual({ a: { url: "https://x.dev/", default_tools_approval_mode: "prompt" } });
    const ask = { mode: "form", serverName: "a", message: 'Allow the a MCP server to run tool "find"?', _meta: { codex_approval_kind: "mcp_tool_call", tool_params: { q: 1 } } };
    expect(mcpToolApproval(ask)).toEqual({ tool: "mcp__a__find", input: { q: 1 } });
    expect(mcpToolApproval({ ...ask, _meta: { ...ask._meta, tool_name: "other" } })?.tool).toBe("mcp__a__other");
    expect(mcpToolApproval({ ...ask, _meta: null })).toBeNull();
    expect(mcpToolApproval({ ...ask, mode: "url" })).toBeNull();
  });
});
