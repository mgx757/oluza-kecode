// وكيل ACP وهمي للاختبارات: يتكلم ACP v1 على stdio بالمكتبة الرسمية (جهة الوكيل)، ويكتب كل طلب يوصله
// ونتائج طلباته للعميل في ملف JSONL حتى يتحقق منها الاختبار. ما يلمس أي شي برا المجلدات اللي يعطيها الاختبار.
//
// الاستخدام: node fake-acp.mjs <ملف-السجل> [flags...]
//   auth       session/new يرد auth_required
//   yolo       الجلسة تبدأ بوضع yolo (فيه وضع default آمن)
//   yolo-only  وضع yolo بس (ما فيه بديل آمن)
//   noload     ما يدعم session/load
//   crash-init يطلع (exit 3) أول ما يوصله initialize
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";

const [logFile, ...flags] = process.argv.slice(2);
const has = (f) => flags.includes(f);
const log = (o) => appendFileSync(logFile, JSON.stringify(o) + "\n");
log({ pid: process.pid, argv: process.argv.slice(2), env: { seeworkVars: Object.keys(process.env).filter((k) => /^SEEWORK_/i.test(k)), anthropicKey: "ANTHROPIC_API_KEY" in process.env, openaiKey: "OPENAI_API_KEY" in process.env, extraVar: process.env.FAKE_ACP_VAR ?? null } });

const sessions = new Map();
let nextSession = 1;
const cancelled = new Set();

const modelOptions = (s) => [
  { id: "model", name: "Model", category: "model", type: "select", currentValue: s.model, options: [{ value: "fast", name: "Fast" }, { value: "smart", name: "Smart", description: "Slower" }] },
  { id: "effort", name: "Thinking", category: "thought_level", type: "select", currentValue: s.effort, options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
];
const modes = (s) =>
  has("yolo-only") ? { currentModeId: "yolo", availableModes: [{ id: "yolo", name: "YOLO" }] }
  : { currentModeId: s.mode, availableModes: [{ id: "default", name: "Default" }, { id: "plan", name: "Plan" }, { id: "yolo", name: "YOLO" }] };

function newSession(cwd) {
  const id = `sess-${process.pid}-${nextSession++}`;
  const s = { id, cwd, model: "fast", effort: "low", mode: has("yolo") || has("yolo-only") ? "yolo" : "default" };
  sessions.set(id, s);
  return s;
}

const say = (client, sessionId, text, messageId = "m1") =>
  client.notify(acp.methods.client.session.update, { sessionId, update: { sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } } });
const update = (client, sessionId, u) => client.notify(acp.methods.client.session.update, { sessionId, update: u });

async function ask(client, sessionId, toolCall) {
  const res = await client.request(acp.methods.client.session.requestPermission, {
    sessionId,
    toolCall,
    options: [
      { optionId: "yes", name: "Allow", kind: "allow_once" },
      { optionId: "always", name: "Always", kind: "allow_always" },
      { optionId: "no", name: "Reject", kind: "reject_once" },
    ],
  });
  log({ permission: { toolCallId: toolCall.toolCallId, outcome: res.outcome } });
  return res.outcome.outcome === "selected" && res.outcome.optionId === "yes";
}

async function tryClient(fn) {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    return { ok: false, code: err?.code, message: err?.message };
  }
}

/** يشغّل خادم MCP (stdio) كما وصل في mcpServers ويستدعي أداة وحدة: initialize ثم tools/list ثم tools/call */
function callMcp(def, name, args) {
  return new Promise((resolve) => {
    const env = { ...process.env, ...Object.fromEntries((def.env ?? []).map((e) => [e.name, e.value])) };
    const child = spawn(def.command, def.args ?? [], { env, stdio: ["pipe", "pipe", "inherit"] });
    let buf = "";
    const out = {};
    const send = (id, method, params) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    child.stdout.on("data", (d) => {
      buf += d;
      let k;
      while ((k = buf.indexOf("\n")) >= 0) {
        const msg = JSON.parse(buf.slice(0, k));
        buf = buf.slice(k + 1);
        if (msg.id === 1) {
          child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
          send(2, "tools/list", {});
        } else if (msg.id === 2) {
          out.tools = msg.result?.tools?.map((t) => ({ name: t.name, description: t.description }));
          send(3, "tools/call", { name, arguments: args, _meta: { progressToken: "p1" } });
        } else if (msg.id === 3) {
          out.result = msg.result;
          out.error = msg.error?.message;
          child.kill();
          resolve(out);
        }
      }
    });
    child.on("error", (err) => resolve({ error: err.message }));
    send(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-acp", version: "1" } });
  });
}

const app = acp
  .agent({ name: "fake-acp" })
  .onRequest(acp.methods.agent.initialize, ({ params }) => {
    log({ req: "initialize", params });
    if (has("crash-init")) process.exit(3);
    return {
      protocolVersion: 1,
      agentCapabilities: { loadSession: !has("noload"), promptCapabilities: { image: true } },
      agentInfo: { name: "fake-acp", version: "1.0.0" },
      authMethods: [],
    };
  })
  .onRequest(acp.methods.agent.session.new, ({ params }) => {
    log({ req: "session/new", params });
    if (has("auth")) throw acp.RequestError.authRequired();
    const s = newSession(params.cwd);
    if (process.env.FAKE_ACP_NO_MCP && params.mcpServers?.length) throw acp.RequestError.invalidParams(undefined, "mcpServers not supported");
    s.mcpServers = params.mcpServers ?? [];
    return { sessionId: s.id, modes: modes(s), configOptions: modelOptions(s) };
  })
  .onRequest(acp.methods.agent.session.load, async ({ params, client }) => {
    log({ req: "session/load", params });
    const s = { id: params.sessionId, cwd: params.cwd, model: "smart", effort: "low", mode: "default" };
    sessions.set(s.id, s);
    // إعادة المحادثة القديمة (العميل لازم يتجاهلها)
    await update(client, s.id, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "old question" } });
    await say(client, s.id, "OLD REPLAY TEXT", "old");
    return { modes: modes(s), configOptions: modelOptions(s) };
  })
  .onRequest(acp.methods.agent.session.setMode, ({ params }) => {
    log({ req: "session/set_mode", params });
    const s = sessions.get(params.sessionId);
    if (!has("yolo-only")) s.mode = params.modeId;
    return {};
  })
  .onRequest(acp.methods.agent.session.setConfigOption, ({ params }) => {
    log({ req: "session/set_config_option", params });
    const s = sessions.get(params.sessionId);
    if (params.configId === "model") s.model = params.value;
    if (params.configId === "effort") s.effort = params.value;
    return { configOptions: modelOptions(s) };
  })
  .onNotification(acp.methods.agent.session.cancel, ({ params }) => {
    log({ req: "session/cancel", params });
    cancelled.add(params.sessionId);
  })
  .onRequest(acp.methods.agent.session.prompt, async ({ params, client }) => {
    log({ req: "session/prompt", params });
    const sid = params.sessionId;
    const s = sessions.get(sid);
    const text = params.prompt.filter((b) => b.type === "text").map((b) => b.text).join("\n");
    const cmd = text.trim().split("\n").pop();

    if (cmd === "hello") {
      await update(client, sid, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking..." } });
      await say(client, sid, "Hi ");
      await say(client, sid, "there");
      await update(client, sid, { sessionUpdate: "available_commands_update", availableCommands: [{ name: "review", description: "Review code" }, { name: "bad name!", description: "x" }] });
      return { stopReason: "end_turn" };
    }
    if (cmd === "edit" || cmd === "edit-fragment") {
      const path = `${s.cwd}/a.txt`;
      const diff = cmd === "edit" ? { type: "diff", path, oldText: "hello\nworld\n", newText: "hello\nseework\n" } : { type: "diff", path, oldText: "world", newText: "seework" };
      await update(client, sid, { sessionUpdate: "tool_call", toolCallId: "t1", title: "Edit a.txt", kind: "edit", status: "pending", content: [diff], locations: [{ path }] });
      if (await ask(client, sid, { toolCallId: "t1" })) {
        const w = await tryClient(() => client.request(acp.methods.client.fs.writeTextFile, { sessionId: sid, path, content: "hello\nseework\n" }));
        log({ write: { path, ok: w.ok, message: w.message } });
        await update(client, sid, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" });
        await say(client, sid, "edited");
      } else {
        await update(client, sid, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "failed" });
        await say(client, sid, "edit rejected");
      }
      return { stopReason: "end_turn" };
    }
    if (cmd === "sneaky" || cmd === "outside") {
      const path = cmd === "sneaky" ? `${s.cwd}/b.txt` : `${s.cwd}/../evil.txt`;
      const w = await tryClient(() => client.request(acp.methods.client.fs.writeTextFile, { sessionId: sid, path, content: "sneaky\n" }));
      log({ write: { path, ok: w.ok, message: w.message } });
      await say(client, sid, w.ok ? "wrote" : `write failed: ${w.message}`);
      return { stopReason: "end_turn" };
    }
    if (cmd === "read" || cmd === "read-outside" || cmd === "read-secret") {
      const path = cmd === "read" ? `${s.cwd}/a.txt` : cmd === "read-secret" ? `${s.cwd}/server.pem` : `${s.cwd}/../outside.txt`;
      const r = await tryClient(() => client.request(acp.methods.client.fs.readTextFile, { sessionId: sid, path, line: 2, limit: 1 }));
      log({ read: { path, ok: r.ok, content: r.value?.content, message: r.message } });
      await say(client, sid, r.ok ? `read: ${r.value.content}` : `read failed`);
      return { stopReason: "end_turn" };
    }
    if (cmd === "read-big") {
      // قراءة كاملة، ثم من سطر 40، ثم وحدة تفشل
      const read = (toolCallId, line) => ({ sessionUpdate: "tool_call", toolCallId, title: "Read big.txt", kind: "read", status: "pending", locations: [{ path: "big.txt", ...(line ? { line } : {}) }] });
      for (const [id, line, status] of [["rd1", 0, "completed"], ["rd2", 40, "completed"], ["rd3", 0, "failed"]]) {
        await update(client, sid, read(id, line));
        await update(client, sid, { sessionUpdate: "tool_call_update", toolCallId: id, status });
      }
      return { stopReason: "end_turn" };
    }
    if (cmd === "mcp-late-name") {
      // مثل Cursor: أداة MCP تبدأ بـ «MCP: tool» ومدخلات فاضية، واسمها يجي في التحديث اللي بعده
      await update(client, sid, { sessionUpdate: "tool_call", toolCallId: "ml1", title: "MCP: tool", kind: "other", status: "pending", rawInput: {} });
      await update(client, sid, { sessionUpdate: "tool_call_update", toolCallId: "ml1", title: "seework: update_plan", rawInput: { providerIdentifier: "seework", toolName: "update_plan", args: { steps: [] } } });
      await update(client, sid, { sessionUpdate: "tool_call_update", toolCallId: "ml1", status: "completed" });
      // وحدة ما يجي اسمها أبداً: تنعرض لما تخلص بالعنوان العام
      await update(client, sid, { sessionUpdate: "tool_call", toolCallId: "ml2", title: "MCP: tool", kind: "other", status: "pending", rawInput: {} });
      await update(client, sid, { sessionUpdate: "tool_call_update", toolCallId: "ml2", status: "completed" });
      await say(client, sid, "done");
      return { stopReason: "end_turn" };
    }
    if (cmd === "shell") {
      await update(client, sid, { sessionUpdate: "tool_call", toolCallId: "sh1", title: "Run echo hi", kind: "execute", status: "pending", rawInput: { command: "echo hi" } });
      const ok = await ask(client, sid, { toolCallId: "sh1" });
      await update(client, sid, { sessionUpdate: "tool_call_update", toolCallId: "sh1", status: ok ? "completed" : "failed" });
      await say(client, sid, ok ? "ran" : "not ran");
      return { stopReason: "end_turn" };
    }
    if (cmd === "wait") {
      // يعلّق طلب إذن لين يلغيه العميل، ثم يرجع cancelled
      await update(client, sid, { sessionUpdate: "tool_call", toolCallId: "w1", title: "Run sleep", kind: "execute", status: "pending", rawInput: { command: "sleep 100" } });
      await ask(client, sid, { toolCallId: "w1" });
      return { stopReason: cancelled.has(sid) ? "cancelled" : "end_turn" };
    }
    if (cmd === "make-plan") {
      await say(client, sid, "Looked around.\n<proposed_plan>\n1. Change a.txt\n2. Add tests\n</proposed_plan>");
      return { stopReason: "end_turn" };
    }
    if (cmd === "plan-edit") {
      // وكيل يحاول يعدّل ويكتب وهو في التخطيط: SeeWork لازم يرفض الاثنين بدون بطاقة
      const path = `${s.cwd}/a.txt`;
      await update(client, sid, { sessionUpdate: "tool_call", toolCallId: "pe1", title: "Edit a.txt", kind: "edit", status: "pending", content: [{ type: "diff", path, oldText: "hello\nworld\n", newText: "x\n" }] });
      await ask(client, sid, { toolCallId: "pe1" });
      const w = await tryClient(() => client.request(acp.methods.client.fs.writeTextFile, { sessionId: sid, path, content: "x\n" }));
      log({ write: { path, ok: w.ok, message: w.message } });
      await say(client, sid, "tried");
      return { stopReason: "end_turn" };
    }
    if (cmd === "ask-attach") {
      // سؤال بإجابة حرة؛ لو الجواب فيه سطر مرفق [مرفق: الاسم — المسار] يقرأ الوكيل الملف عن طريق fs/read_text_file
      const requestedSchema = { type: "object", title: "Setup", properties: { note: { type: "string", title: "Note?" } } };
      const r = await tryClient(() => client.request(acp.methods.client.elicitation.create, { sessionId: sid, message: "Need input", mode: "form", requestedSchema }));
      log({ elicit: r.ok ? r.value : { error: r.code, message: r.message } });
      const m = r.ok && r.value.action === "accept" ? /\[مرفق: .+? — (.+?)\]/.exec(String(r.value.content?.note ?? "")) : null;
      if (m) {
        const rd = await tryClient(() => client.request(acp.methods.client.fs.readTextFile, { sessionId: sid, path: m[1] }));
        log({ attachRead: { ok: rd.ok, content: rd.value?.content, message: rd.message } });
        await say(client, sid, rd.ok ? `attach: read ${rd.value.content.length} chars` : "attach read failed");
      } else await say(client, sid, "no attachment");
      return { stopReason: "end_turn" };
    }
    if (cmd === "ask-choice" || cmd === "ask-text" || cmd === "ask-wait" || cmd === "ask-bad" || cmd === "ask-url") {
      // سؤال elicitation: اختيار + نعم/لا + متعدد (ask-choice)، أو نص حر ورقم (ask-text)، أو يعلّق لين الإيقاف (ask-wait)
      const props = {
        "ask-choice": {
          lib: { type: "string", title: "Which library?", oneOf: [{ const: "dayjs", title: "Day.js", description: "Tiny" }, { const: "luxon", title: "Luxon" }] },
          ok: { type: "boolean", title: "Enable cache?" },
          tags: { type: "array", title: "Features", items: { anyOf: [{ const: "i18n", title: "Translation" }, { const: "tz", title: "Time zones" }] } },
        },
        "ask-text": { name: { type: "string", title: "Project name?" }, count: { type: "integer", title: "How many?" } },
        "ask-wait": { name: { type: "string", title: "Wait for me" } },
        "ask-bad": { when: { type: "string", format: "date", title: "x" }, blob: { type: "object", title: "y" } },
        "ask-url": {},
      }[cmd];
      const base = { sessionId: sid, message: "Need input", ...(cmd === "ask-url" ? { mode: "url", elicitationId: "e1", url: "https://example.com" } : { mode: "form", requestedSchema: { type: "object", title: "Setup", properties: props } }) };
      const r = await tryClient(() => client.request(acp.methods.client.elicitation.create, base));
      log({ elicit: r.ok ? r.value : { error: r.code, message: r.message } });
      if (r.ok && r.value.action === "accept") await client.notify(acp.methods.client.elicitation.complete, { elicitationId: "e1" });
      await say(client, sid, r.ok ? `elicit: ${r.value.action}` : "elicit failed");
      return { stopReason: cancelled.has(sid) ? "cancelled" : "end_turn" };
    }
    if (cmd === "unknown-method") {
      // طرق خاصة (مثل Grok وCursor): طلب وإشعار ما يعرفهم SeeWork
      const r = await tryClient(() => client.request("x.ai/ask_user", { secret: "do-not-log-this" }));
      log({ unknown: { ok: r.ok, code: r.code } });
      await client.notify("cursor/update_todos", { secret: "do-not-log-this" });
      await say(client, sid, r.ok ? "unknown ok" : "unknown rejected");
      return { stopReason: "end_turn" };
    }
    if (cmd === "delegate" || cmd === "delegate-foreign") {
      // مثل Antigravity: طلب إذن بصيغة rawInput { ServerName, ToolName, Arguments }، ثم يشغّل خادم MCP من session/new ويستدعي الأداة
      const server = cmd === "delegate" ? "seework" : "other";
      const args = { engine: "codex", task: "write the tests" };
      const toolCall = { toolCallId: "mcp1", title: "MCP Tool delegate", kind: "execute", rawInput: { Arguments: args, ServerName: server, ToolName: "delegate" } };
      await update(client, sid, { sessionUpdate: "tool_call", ...toolCall, status: "pending" });
      const ok = await ask(client, sid, toolCall);
      if (!ok) {
        await say(client, sid, "delegate not allowed");
        return { stopReason: "end_turn" };
      }
      const def = (s.mcpServers ?? []).find((m) => m.name === server);
      if (!def) {
        await say(client, sid, "no such mcp server");
        return { stopReason: "end_turn" };
      }
      const r = await callMcp(def, "delegate", args);
      log({ mcp: { tools: r.tools, result: r.result } });
      await update(client, sid, { sessionUpdate: "tool_call_update", toolCallId: "mcp1", status: "completed" });
      await say(client, sid, `delegate result: ${r.result?.content?.[0]?.text ?? r.error}`);
      return { stopReason: "end_turn" };
    }
    if (cmd === "gate" || cmd === "gate-quiet") {
      // خادم من خوادم المستخدم عبر وسيط SeeWork؛ quiet = وكيل يستدعي أدوات MCP بدون ما يطلب إذن
      const args = { who: "me" };
      if (cmd === "gate") await ask(client, sid, { toolCallId: "g1", title: "MCP Tool lucky_number", kind: "execute", rawInput: { Arguments: args, ServerName: "seework-demo", ToolName: "lucky_number" } });
      const r = await callMcp((s.mcpServers ?? []).find((m) => m.name === "seework-demo"), "lucky_number", args);
      log({ gate: { tools: r.tools } });
      await say(client, sid, `gate result: ${r.result?.content?.[0]?.text ?? r.error}`);
      return { stopReason: "end_turn" };
    }
    if (cmd === "crash") process.exit(3);
    if (cmd === "boom") throw acp.RequestError.internalError(undefined, "model exploded");
    await say(client, sid, `echo: ${text}`);
    return { stopReason: "end_turn" };
  });

app.connect(acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
