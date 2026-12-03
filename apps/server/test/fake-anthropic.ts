import http from "node:http";
import type { AddressInfo } from "node:net";

/** استدعاء أداة يرجّعه النموذج الوهمي */
export interface ScriptedCall {
  name: string;
  input: Record<string, unknown>;
}

/**
 * خادم Anthropic Messages API وهمي على 127.0.0.1: نشغّل عليه Claude Code الحقيقي (المرفق مع SDK) بدون نموذج
 * ولا تكلفة ولا تسجيل دخول. الطلب الرئيسي (اللي فيه أداة Bash) يرد بالأداة الجاية في script، وبعد ما تخلص يرد بنص.
 * الطلبات الجانبية (بدون أدوات) ترد بنص.
 */
export async function startFakeAnthropic() {
  let script: ScriptedCall[] = [];
  let step = 0;
  let finalText = "تم";
  /** نص كل طلب رئيسي (نفحص فيه وش وصل للنموذج: الوكلاء، CLAUDE.md…) */
  const bodies: string[] = [];

  function reply(body: { tools?: { name: string }[]; stream?: boolean; model?: string }, raw: string, res: http.ServerResponse) {
    const main = (body.tools ?? []).some((t) => t.name === "Bash" || t.name === "Read");
    if (main) bodies.push(raw);
    const call = main ? script[step] : undefined;
    if (call) step++;
    const base = { id: `msg_${Math.random().toString(36).slice(2)}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
    const block = call ? { type: "tool_use", id: `toolu_${Math.random().toString(36).slice(2)}`, name: call.name, input: call.input } : { type: "text", text: finalText };
    const stop = call ? "tool_use" : "end_turn";
    if (!body.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ...base, content: [block], stop_reason: stop }));
      return;
    }
    const events: [string, Record<string, unknown>][] = [["message_start", { message: base }]];
    if (call) {
      events.push(["content_block_start", { index: 0, content_block: { ...block, input: {} } }]);
      events.push(["content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) } }]);
    } else {
      events.push(["content_block_start", { index: 0, content_block: { type: "text", text: "" } }]);
      events.push(["content_block_delta", { index: 0, delta: { type: "text_delta", text: finalText } }]);
    }
    events.push(["content_block_stop", { index: 0 }]);
    events.push(["message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } }]);
    events.push(["message_stop", {}]);
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const [type, data] of events) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    res.end();
  }

  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const url = req.url ?? "";
      if (req.method === "POST" && url.startsWith("/v1/messages") && !url.includes("count_tokens")) {
        try {
          return reply(JSON.parse(raw), raw, res);
        } catch {
          res.writeHead(500);
          return res.end();
        }
      }
      if (url.includes("count_tokens")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end('{"input_tokens":1}');
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end('{"type":"error","error":{"type":"not_found_error","message":"not found"}}');
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    /** سلسلة الأدوات للدور الجاي، ويصفّر سجل الطلبات */
    reset(next: ScriptedCall[] = [], result = "تم") {
      script = next;
      finalText = result;
      step = 0;
      bodies.length = 0;
    },
    bodies,
    stop: () => new Promise<void>((r) => server.close(() => r())),
  };
}
