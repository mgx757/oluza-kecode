// خادم MCP محلي (stdio) فيه أداة delegate بس، للمحرّكات اللي تشغّل خوادم MCP بنفسها (Codex ووكلاء ACP).
// ما يسوي شي بنفسه: كل استدعاء يروح لخادم Kecode (POST على 127.0.0.1) بالرمز الخاص بالجلسة، والجلسة تعرض البطاقة وتشغّل التفويض.
// بيئته متغيّران بس: KECODE_DELEGATE_URL وKECODE_DELEGATE_TOKEN. JSON-RPC يدوي بدون مكتبات (سطر لكل رسالة).
import { createInterface } from "node:readline";

const URL_ = process.env.KECODE_DELEGATE_URL ?? "";
const TOKEN = process.env.KECODE_DELEGATE_TOKEN ?? "";
// الرمز ما يبقى في بيئة أي عملية نشغّلها (ما نشغّل شي، بس احتياط)
delete process.env.KECODE_DELEGATE_TOKEN;
const PROGRESS_MS = 30_000;
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/** طلبات tools/call الشغّالة: معرّف الطلب ← إلغاؤه (notifications/cancelled) */
const running = new Map();

function write(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}
const result = (id, value) => write({ jsonrpc: "2.0", id, result: value });
const error = (id, code, message) => write({ jsonrpc: "2.0", id, error: { code, message } });

/** طلب لخادم Kecode؛ الرد JSON. أي فشل يرمي برسالة ما فيها الرمز */
async function post(body, signal) {
  let res;
  try {
    res = await fetch(URL_, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body), signal });
  } catch (err) {
    if (signal?.aborted) throw new Error("cancelled");
    throw new Error(`Kecode is not reachable (${err?.cause?.code ?? err?.name ?? "error"}).`);
  }
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    // يرد بنص: نعرض الحالة بس
  }
  if (!res.ok) throw new Error(data?.error ?? `Kecode refused the request (HTTP ${res.status}).`);
  return data ?? {};
}

async function describe() {
  try {
    const d = await post({ op: "describe" });
    return typeof d.description === "string" ? d.description : "Delegate a task to another coding agent in this folder.";
  } catch {
    return "Delegate a task to another coding agent in this folder. (Kecode is not reachable right now.)";
  }
}

const schema = {
  type: "object",
  properties: {
    engine: { type: "string", description: "Engine id to delegate to, from the list in the description." },
    task: { type: "string", description: "The full task for the other agent. It also gets a summary of this conversation." },
    mode: { type: "string", enum: ["execute", "review"], description: "execute (default) or review." },
  },
  required: ["engine", "task"],
  additionalProperties: false,
};

async function call(id, params) {
  if (params?.name !== "delegate") return error(id, -32602, `Unknown tool: ${String(params?.name)}`);
  const ac = new AbortController();
  running.set(id, ac);
  const token = params?._meta?.progressToken;
  let n = 0;
  // تقدّم كل 30 ثانية: العملاء اللي تعيد ضبط مهلة الأداة مع التقدّم ما تقطعها والتفويض شغّال
  const timer = token === undefined ? null : setInterval(() => {
    n++;
    write({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: n, message: "The delegated agent is still working." } });
  }, PROGRESS_MS);
  try {
    const r = await post({ op: "call", args: params.arguments ?? {} }, ac.signal);
    result(id, { content: [{ type: "text", text: String(r.text ?? "") }], ...(r.isError ? { isError: true } : {}) });
  } catch (err) {
    if (ac.signal.aborted) return;
    result(id, { content: [{ type: "text", text: String(err?.message ?? err) }], isError: true });
  } finally {
    if (timer) clearInterval(timer);
    running.delete(id);
  }
}

async function handle(msg) {
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;
  switch (method) {
    case "initialize": {
      const asked = params?.protocolVersion;
      return result(id, {
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "kecode", version: "1.0.0" },
      });
    }
    case "ping":
      return result(id, {});
    case "tools/list":
      return result(id, { tools: [{ name: "delegate", description: await describe(), inputSchema: schema }] });
    case "tools/call":
      return call(id, params);
    case "notifications/cancelled":
      running.get(params?.requestId)?.abort();
      return;
    default:
      if (isRequest) error(id, -32601, `Method not found: ${method}`);
  }
}

if (!URL_ || !TOKEN) {
  process.stderr.write("kecode-mcp: missing KECODE_DELEGATE_URL or KECODE_DELEGATE_TOKEN\n");
  process.exit(2);
}
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  }
  void handle(msg).catch((err) => {
    if (msg?.id !== undefined) error(msg.id, -32603, String(err?.message ?? err));
  });
});
rl.on("close", () => process.exit(0));
