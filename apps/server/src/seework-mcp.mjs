// خادم MCP محلي (stdio) فيه أدوات SeeWork (delegate وrun_checks وupdate_plan وproc_*)، للمحرّكات اللي تشغّل خوادم MCP بنفسها
// (Codex ووكلاء ACP). ما يسوي شي بنفسه: القائمة وكل استدعاء من خادم SeeWork (POST على 127.0.0.1) بالرمز الخاص بالجلسة،
// والجلسة تنفّذ الأداة وتعرض بطاقتها لو تحتاج موافقة.
// بيئته: SEEWORK_DELEGATE_URL وSEEWORK_DELEGATE_TOKEN. ومع SEEWORK_MCP_SERVER يعرض أدوات خادم من خوادم المستخدم بدل أدوات
// SeeWork: الاتصال فيه ومفاتيحه عند SeeWork (mcpGate.ts)، وهنا الأسماء والنتائج بس. JSON-RPC يدوي بدون مكتبات (سطر لكل رسالة).
import { createInterface } from "node:readline";

const URL_ = process.env.SEEWORK_DELEGATE_URL ?? "";
const TOKEN = process.env.SEEWORK_DELEGATE_TOKEN ?? "";
// الرمز ما يبقى في بيئة أي عملية نشغّلها (ما نشغّل شي، بس احتياط)
delete process.env.SEEWORK_DELEGATE_TOKEN;
const SERVER = process.env.SEEWORK_MCP_SERVER || undefined;
const PROGRESS_MS = 30_000;
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/** طلبات tools/call الشغّالة: معرّف الطلب ← إلغاؤه (notifications/cancelled) */
const running = new Map();

function write(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}
const result = (id, value) => write({ jsonrpc: "2.0", id, result: value });
const error = (id, code, message) => write({ jsonrpc: "2.0", id, error: { code, message } });

/** طلب لخادم SeeWork؛ الرد JSON. أي فشل يرمي برسالة ما فيها الرمز */
async function post(body, signal) {
  let res;
  try {
    res = await fetch(URL_, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body), signal });
  } catch (err) {
    if (signal?.aborted) throw new Error("cancelled");
    throw new Error(`SeeWork is not reachable (${err?.cause?.code ?? err?.name ?? "error"}).`);
  }
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    // يرد بنص: نعرض الحالة بس
  }
  if (!res.ok) throw new Error(data?.error ?? `SeeWork refused the request (HTTP ${res.status}).`);
  return data ?? {};
}

/** أدوات الجلسة من SeeWork؛ لو ما وصلنا له: قائمة فاضية (الوكيل ما يشوف أدوات ما تشتغل) */
async function listTools() {
  try {
    const d = await post({ op: "describe", ...(SERVER ? { server: SERVER } : {}) });
    return Array.isArray(d.tools) ? d.tools.filter((t) => t && typeof t.name === "string" && t.inputSchema) : [];
  } catch {
    return [];
  }
}

async function call(id, params) {
  const name = params?.name;
  if (typeof name !== "string" || !(SERVER ? /^.{1,200}$/ : /^[a-z_]{1,40}$/).test(name)) return error(id, -32602, `Unknown tool: ${String(name)}`);
  const ac = new AbortController();
  running.set(id, ac);
  const token = params?._meta?.progressToken;
  let n = 0;
  // تقدّم كل 30 ثانية: العملاء اللي تعيد ضبط مهلة الأداة مع التقدّم ما تقطعها والتفويض شغّال
  const timer = token === undefined ? null : setInterval(() => {
    n++;
    write({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: n, message: "Still working." } });
  }, PROGRESS_MS);
  try {
    const r = await post({ op: "call", tool: name, args: params.arguments ?? {}, ...(SERVER ? { server: SERVER } : {}) }, ac.signal);
    if (SERVER) return result(id, r.result ?? { content: [], isError: true });
    const images = Array.isArray(r.images)
      ? r.images.filter((i) => i && typeof i.data === "string" && (i.mimeType === "image/png" || i.mimeType === "image/jpeg")).map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType }))
      : [];
    result(id, { content: [{ type: "text", text: String(r.text ?? "") }, ...images], ...(r.isError ? { isError: true } : {}) });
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
        serverInfo: { name: SERVER ? `seework-${SERVER}` : "seework", version: "1.0.0" },
      });
    }
    case "ping":
      return result(id, {});
    case "tools/list":
      return result(id, { tools: await listTools() });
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
  process.stderr.write("seework-mcp: missing SEEWORK_DELEGATE_URL or SEEWORK_DELEGATE_TOKEN\n");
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
