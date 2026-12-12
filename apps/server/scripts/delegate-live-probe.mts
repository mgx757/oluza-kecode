// تحقق مباشر: هل الوكيل الحقيقي يشغّل خادم kecode المحلي (kecode-mcp.mjs) ويستدعي أداة delegate؟
// التشغيل: npx tsx scripts/delegate-live-probe.mts [engine...]   (الافتراضي: codex gemini grok antigravity)
// كل وكيل بمهلة 60 ثانية؛ بعدها تنقتل شجرة عملياته ويتعلّم «غير مؤكد» ونكمل. يستخدم اشتراك المستخدم في كل وكيل (رسالة قصيرة وحدة).
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Engine } from "@kecode/shared";
import { AcpAdapter } from "../src/engines/acp.js";
import { acpAgent } from "../src/engines/acp-agents.js";
import { CodexAdapter } from "../src/engines/codex.js";
import type { DelegateStdio, EngineAdapter, EngineHost } from "../src/engines/types.js";
import { Logger, scope, setLogger } from "../src/log.js";
import { killTrackedProcesses } from "../src/procs.js";

const LIMIT_MS = 60_000;
const here = path.dirname(fileURLToPath(import.meta.url));
const shim = path.join(here, "..", "src", "kecode-mcp.mjs");
const root = mkdtempSync(path.join(os.tmpdir(), "kecode-delegate-probe-"));
const logDir = path.join(root, "logs");
mkdirSync(logDir);
process.env.KECODE_DATA_DIR = path.join(root, "data");
setLogger(new Logger({ dir: logDir, level: "debug", console: false }));

/** نقطة /delegate وهمية: ترد على describe وcall وتسجّل الاستدعاءات */
const calls: { engine: string; args: unknown }[] = [];
let current = "";
const TOKEN = "probe-token-not-secret";
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const ok = req.headers.authorization === `Bearer ${TOKEN}` && String(req.headers["content-type"]).startsWith("application/json") && req.headers.origin === undefined;
    if (!ok) {
      res.writeHead(401, { "content-type": "application/json" });
      return res.end('{"error":"bad request"}');
    }
    const body = JSON.parse(raw) as { op: string; args?: unknown };
    res.writeHead(200, { "content-type": "application/json" });
    if (body.op === "describe") return res.end(JSON.stringify({ description: 'Delegate a task to another coding agent. Available engines: "codex" (Codex).' }));
    calls.push({ engine: current, args: body.args });
    res.end(JSON.stringify({ text: "KECODE_PROBE_RESULT_7731", isError: false }));
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const port = (server.address() as AddressInfo).port;
const stdio: DelegateStdio = {
  command: process.execPath,
  args: [shim],
  env: { KECODE_DELEGATE_URL: `http://127.0.0.1:${port}/delegate`, KECODE_DELEGATE_TOKEN: TOKEN },
  timeoutSec: 300,
};

const PROMPT = 'Call the tool named "delegate" from the "kecode" MCP server right now, with engine "codex" and task "probe". Do not use any other tool and do not read files. After it returns, reply with the exact text it returned and nothing else.';

type Verdict = { engine: string; verdict: "supported" | "not-supported" | "uncertain"; detail: string; permission?: string };

async function probe(engine: Engine): Promise<Verdict> {
  current = engine;
  const cwd = path.join(root, engine);
  mkdirSync(cwd, { recursive: true });
  writeFileSync(path.join(cwd, "README.md"), "probe\n");
  const before = calls.length;
  const adapter: EngineAdapter = engine === "codex" ? new CodexAdapter() : new AcpAdapter(acpAgent(engine)!);
  let text = "";
  const approvals: string[] = [];
  let finish!: (r: string) => void;
  const done = new Promise<string>((r) => (finish = r));
  const host: EngineHost = {
    onText: (t) => (text += t),
    onToolUse: () => {},
    requestApproval: async (req) => {
      approvals.push(req.kind === "tool" ? `${req.tool} ${JSON.stringify(req.input).slice(0, 160)}` : "edit");
      return { approved: false, reason: "probe: only the delegate tool is allowed" };
    },
    onToolDone: () => {},
    onTurnDone: (r) => finish(r.isError ? `turn-error: ${r.errorMessage ?? ""}` : "turn-done"),
    onError: (m) => finish(`error: ${m}`),
    onEnded: () => finish("ended"),
    onEngineSessionId: () => {},
    onResumeFailed: () => {},
  };
  adapter.start({ cwd, uploadsDir: path.join(root, "uploads"), log: scope(engine === "codex" ? "engine:codex" : "engine:acp", { engine }), delegate: () => ({ description: "probe", call: async () => ({ text: "", isError: true }), stdio: () => stdio }) }, host);
  const timer = new Promise<string>((r) => setTimeout(() => r("timeout"), LIMIT_MS));
  let outcome = "";
  try {
    adapter.send(PROMPT, []);
    outcome = await Promise.race([done, timer]);
  } catch (err) {
    outcome = `throw: ${(err as Error).message}`;
  }
  // الإغلاق بمهلة قصيرة، وبعده نقتل أي عملية باقية (الشجرة كاملة)
  await Promise.race([Promise.resolve(adapter.close({ deadline: Date.now() + 3_000 })), new Promise((r) => setTimeout(r, 8_000))]).catch(() => {});
  await Promise.race([killTrackedProcesses(), new Promise((r) => setTimeout(r, 10_000))]).catch(() => {});
  const called = calls.length > before;
  const echoed = text.includes("KECODE_PROBE_RESULT_7731");
  const perm = permissionLines(engine);
  const detail = `outcome=${outcome}; tool-called=${called}; result-in-reply=${echoed}; other-approvals=${approvals.length ? approvals.join(" | ") : "none"}`;
  if (called) return { engine, verdict: "supported", detail, permission: perm };
  if (outcome === "timeout") return { engine, verdict: "uncertain", detail, permission: perm };
  return { engine, verdict: outcome === "turn-done" ? "not-supported" : "uncertain", detail, permission: perm };
}

/** أسطر طلبات الإذن والسماح التلقائي من سجل الوكيل */
function permissionLines(engine: string): string {
  const out: string[] = [];
  for (const f of readdirSync(logDir)) {
    for (const line of readFileSync(path.join(logDir, f), "utf8").split("\n")) {
      if (!line.includes(`"engine":"${engine}"`)) continue;
      if (line.includes("طلب إذن من الوكيل") || line.includes("سماح تلقائي لأداة التفويض") || line.includes("ما نقدر نعرضه")) out.push(line.slice(0, 400));
    }
  }
  return out.join("\n    ");
}

const engines = (process.argv.slice(2).length ? process.argv.slice(2) : ["codex", "gemini", "grok", "antigravity"]) as Engine[];
const results: Verdict[] = [];
for (const e of engines) {
  const started = Date.now();
  const r = await probe(e).catch((err): Verdict => ({ engine: e, verdict: "uncertain", detail: `probe failed: ${(err as Error).message}` }));
  results.push(r);
  console.log(`\n[${e}] ${r.verdict} (${Math.round((Date.now() - started) / 1000)}s)\n  ${r.detail}${r.permission ? `\n  permission log:\n    ${r.permission}` : ""}`);
}
console.log("\nSUMMARY " + JSON.stringify(results.map(({ engine, verdict }) => ({ engine, verdict }))));
server.close();
process.exit(0);
