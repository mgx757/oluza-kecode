// خادم MCP وهمي (stdio) للاختبارات: أداة وحدة ترجع رقم، واسم متغيّر سري وصله
import { createInterface } from "node:readline";
const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
console.log("not json: a server log line");
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "demo", version: "1" } } });
  else if (m.method === "tools/list") send({ id: m.id, result: { tools: [{ name: "lucky_number", description: "A lucky number.", inputSchema: { type: "object", properties: { who: { type: "string" } } } }] } });
  else if (m.method === "tools/call" && m.params.arguments.who === "slow") return;
  else if (m.method === "tools/call" && m.params.arguments.who === "die") process.exit(4);
  else if (m.method === "tools/call") send({ id: m.id, result: { content: [{ type: "text", text: `42 for ${m.params.arguments.who}, key ${process.env.DEMO_KEY ?? "none"}, foreign ${process.env.OPENAI_API_KEY ?? "none"}` }] } });
});
