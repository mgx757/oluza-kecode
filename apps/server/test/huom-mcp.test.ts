import { describe, expect, it } from "vitest";
import { FIND_TOOL, mcpText, McpTools, USE_TOOL } from "../src/engines/huomMcp.js";
import type { McpBridge, McpBridgeTool } from "../src/engines/types.js";

const tokens = (t: string) => t.length / 3;
const tool = (name: string, description = name): McpBridgeTool => ({ name, description, inputSchema: { $schema: "x", type: "object", properties: { q: { type: "string" } } } });
const live = () => new AbortController().signal;

function make(servers: Record<string, McpBridgeTool[] | Promise<McpBridgeTool[]>>, waitMs = 1000) {
  const calls: unknown[][] = [], shown: string[] = [], media: string[] = [];
  const bridge: McpBridge = {
    names: () => Object.keys(servers),
    tools: async (n) => servers[n]!,
    call: async (...a) => (calls.push(a.slice(0, 3)), { content: [{ type: "text", text: "ok" }, { type: "image", data: "AAA" }] }),
  };
  return { m: new McpTools(bridge, { onToolUse: (n) => shown.push(n), onMedia: (x) => "data" in x && media.push(x.data) }, waitMs), calls, shown, media, servers };
}

describe("أدوات MCP لمحرّك HUOM", () => {
  it("قليلة: تنعرض مباشرة بأسماء مقبولة وما تتكرر، والاستدعاء يرجع لاسمها الأصلي", async () => {
    const t = make({ "my-app": [tool("files/read"), tool("files.read"), tool("x".repeat(90))] });
    await t.m.refresh(live());
    const specs = t.m.specs(100_000, tokens);
    expect(specs.map((s) => s.name).slice(0, 2)).toEqual(["my-app__files_read", "my-app__files_read_2"]);
    expect(specs.every((s) => /^[a-zA-Z0-9_-]{1,64}$/.test(s.name))).toBe(true);
    expect(JSON.stringify(specs)).not.toContain("$schema");
    expect(await t.m.call("my-app__files_read_2", { q: "a" }, live())).toEqual({ isError: false, text: "ok\n(an image, shown to the user)", shots: ["AAA"] });
    expect(t.calls).toEqual([["my-app", "files.read", { q: "a" }]]);
    expect([t.shown, t.media]).toEqual([["mcp__my-app__files.read"], ["AAA"]]);
  });

  it("كثيرة على السياق: بحث ثم تشغيل بالاسم", async () => {
    const t = make({ big: Array.from({ length: 200 }, (_, i) => tool(`tool_${i}`, i === 7 ? "Send an invoice to a customer" : "Something else")) });
    await t.m.refresh(live());
    expect(t.m.specs(100_000, tokens).map((s) => s.name)).toEqual([FIND_TOOL, USE_TOOL]);
    const found = await t.m.call(FIND_TOOL, { query: "invoice" }, live());
    expect(found.text).toContain("big__tool_7\n");
    expect(found.text).not.toContain("big__tool_8\n");
    expect((await t.m.call(USE_TOOL, { name: "big__tool_7", arguments: '{"q":"b"}' }, live())).isError).toBe(false);
    expect(t.calls).toEqual([["big", "tool_7", { q: "b" }]]);
    expect((await t.m.call(USE_TOOL, { name: "nope", arguments: {} }, live())).isError).toBe(true);
    expect((await t.m.call(USE_TOOL, { name: "big__tool_7", arguments: [1] }, live())).isError).toBe(true);
    expect(t.calls).toHaveLength(1);
  });

  it("خادم بطيء ما يأخر الرد ويدخل لما يتصل، واللي انحذف تروح أدواته", async () => {
    let ready!: (t: McpBridgeTool[]) => void;
    const t = make({ fast: [tool("a")], slow: new Promise((r) => (ready = r)) }, 30);
    await t.m.refresh(live());
    expect(t.m.specs(100_000, tokens).map((s) => s.name)).toEqual(["fast__a"]);
    ready([tool("b")]);
    await new Promise((r) => setTimeout(r, 5));
    expect(t.m.specs(100_000, tokens).map((s) => s.name)).toEqual(["fast__a", "slow__b"]);
    delete t.servers.fast;
    await t.m.refresh(live());
    expect(t.m.specs(100_000, tokens).map((s) => s.name)).toEqual(["slow__b"]);
  });

  it("أنواع النتائج", () => {
    expect(mcpText([{ type: "resource", resource: { text: "doc" } }, { type: "resource_link", name: "n", uri: "https://x" }, { type: "audio", data: "z" }, null], undefined, () => {})).toBe("doc\nn: https://x\n(audio content, not shown)");
    expect(mcpText([], { a: 1 }, () => {})).toBe('{"a":1}');
  });
});
