// خادم opencode serve وهمي (HTTP + SSE) يحاكي ما يستخدمه SeeWork من V2 HttpApi في opencode 2.4.4
// (docs/opencode-compat.md). ما فيه نموذج: الوكيل ينفّذ «سكربت» مكتوب في نص الرسالة.
//
// node fake-opencode.mjs <log.jsonl> <state.json> [--old] [--ignore-perms] [--limits] serve --hostname 127.0.0.1 --port N
//
// السكربت: خطوات مفصولة بـ " ;; " — say:نص | edit:ملف=محتوى (\n للأسطر) | shell:أمر | fetch:رابط | outside:مسار
//          | ask | hang | awaitsteer | fail:رسالة. غير كذا = say:echo: النص.
// الصلاحيات بنفس ترتيب 2.4.4 كما جرّبناه: قواعد الجلسة ← opencode.json حق المشروع (إلا لو انطفت إعدادات المشروع)
// ← OPENCODE_CONFIG_CONTENT ← allow. إعدادات المشروع المفعّلة فيها plugins = «الإضافة اشتغلت» (ملف PLUGIN_RAN).
import { execSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { createPatch } from "diff";

const argv = process.argv.slice(2);
const [logFile, stateFile] = argv;
const flags = new Set(argv.filter((a) => a.startsWith("--") && !["--hostname", "--port"].includes(a)));
const host = argv[argv.indexOf("--hostname") + 1];
const port = Number(argv[argv.indexOf("--port") + 1]);
const password = process.env.OPENCODE_SERVER_PASSWORD;
const cwd = process.cwd();
const truthy = (v) => v === "1" || v === "true";
const projectEnabled = !truthy(process.env.OPENCODE_CONFIG_PROJECT_DISABLE ?? process.env.OPENCODE_DISABLE_PROJECT_CONFIG);

const log = (o) => appendFileSync(logFile, JSON.stringify(o) + "\n");
// كلمة السر نفسها ما تنكتب؛ بس هل وصلت
log({ pid: process.pid, host, port, cwd, argv, env: { hasPassword: !!password, disableProject: process.env.OPENCODE_DISABLE_PROJECT_CONFIG ?? null, disableClaude: process.env.OPENCODE_DISABLE_CLAUDE_CODE ?? null, configContent: process.env.OPENCODE_CONFIG_CONTENT ?? null, seeworkVars: Object.keys(process.env).filter((k) => /^SEEWORK_/i.test(k)) } });

const readJson = (f) => {
  try {
    return JSON.parse(readFileSync(f, "utf8"));
  } catch {
    return null;
  }
};
const projectConfig = () => (projectEnabled ? readJson(path.join(cwd, "opencode.json")) ?? readJson(path.join(cwd, ".opencode", "opencode.json")) ?? {} : {});
// «الإضافة» تشتغل عند بدء الخادم مثل الحقيقي
if (Array.isArray(projectConfig().plugins) && projectConfig().plugins.length) writeFileSync(path.join(cwd, "PLUGIN_RAN"), String(process.pid));

const state = readJson(stateFile) ?? { sessions: {}, seq: 0 };
const save = () => writeFileSync(stateFile, JSON.stringify(state));
const nextId = (p) => `${p}_${Date.now().toString(36)}${(++state.seq).toString(36).padStart(4, "0")}`;

function match(rules, action) {
  let hit;
  for (const r of rules ?? []) if (r.action === action || r.action === "*") hit = r;
  return hit?.effect;
}
function effect(session, action) {
  let injected = {};
  try {
    injected = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? "{}");
  } catch {}
  return match(session.permissions, action) ?? match(projectConfig().permissions, action) ?? match(injected.permissions, action) ?? "allow";
}

// ------------------------------------------------------------------ SSE
let defaultAsked = 0;
let modelsAsked = 0;
const clients = new Set();
function dropStreams() {
  for (const client of clients) client.destroy();
  clients.clear();
}
let evt = 0;
function emit(type, data) {
  const e = { id: `evt_${(++evt).toString().padStart(6, "0")}`, created: Date.now(), type, data };
  const line = `data: ${JSON.stringify(e)}\n\n`;
  for (const res of clients) res.write(line);
  log({ emit: type });
}

// ------------------------------------------------------------------ تشغيل السكربت
const pending = new Map(); // per_ → { sid, req, resolve }
const forms = new Map(); // frm_ → { sid, form, resolve }
const running = new Map(); // sid → { interrupted }

function askPermission(sid, action, resources, metadata, toolId, msgId) {
  const eff = effect(state.sessions[sid], action);
  if (eff !== "ask") return Promise.resolve(eff === "allow" ? "once" : "deny");
  const id = nextId("per");
  const req = { id, sessionID: sid, action, resources, save: ["*"], metadata, source: { type: "tool", messageID: msgId, id: toolId } };
  return new Promise((resolve) => {
    pending.set(id, { sid, req, resolve });
    emit("permission.asked", req);
  });
}
function settle(id, reply, message) {
  const p = pending.get(id);
  if (!p) return false;
  pending.delete(id);
  emit("permission.replied", { sessionID: p.sid, requestID: id, reply });
  p.resolve(reply === "reject" ? `reject:${message ?? ""}` : reply);
  // مثل الحقيقي: رفض طلب يلغي الطلبات الثانية المعلّقة في نفس الجلسة
  if (reply === "reject") for (const [other, q] of pending) if (q.sid === p.sid) settle(other, "reject", message);
  return true;
}

const usageStep = (sid, msg) => emit("session.step.ended", { sessionID: sid, assistantMessageID: msg, finish: "stop", cost: 0.01, tokens: { input: 10, output: 5, reasoning: 1, cache: { read: 2, write: 1 } } });

async function say(sid, msg, ord, text) {
  const half = Math.ceil(text.length / 2);
  emit("session.text.delta", { sessionID: sid, assistantMessageID: msg, ordinal: ord, delta: text.slice(0, half) });
  emit("session.text.delta", { sessionID: sid, assistantMessageID: msg, ordinal: ord, delta: text.slice(half) });
  emit("session.text.ended", { sessionID: sid, assistantMessageID: msg, ordinal: ord, text });
}

async function tool(sid, msg, name, input, action, resources, metadata, run) {
  const id = nextId("call");
  emit("session.tool.input.started", { sessionID: sid, assistantMessageID: msg, id, name });
  emit("session.tool.called", { sessionID: sid, assistantMessageID: msg, id, input, executed: false });
  const decision = await askPermission(sid, action, resources, metadata, id, msg);
  log({ decision: { action, decision } });
  if (decision === "once") {
    // أمر برمز غير الصفر: OpenCode الحقيقي يرسله success ومعه metadata.exit
    let out, exit;
    try {
      out = run();
    } catch (err) {
      if (name !== "shell" || typeof err.status !== "number") throw err;
      exit = err.status;
      out = `${err.stdout}${err.stderr}`;
    }
    const content = [{ type: "text", text: out }, ...(exit === undefined ? [] : [{ type: "text", text: `Exit code: ${exit}` }])];
    emit("session.tool.success", { sessionID: sid, assistantMessageID: msg, id, content, ...(name === "shell" ? { metadata: { status: "completed", truncated: false, exit: exit ?? 0 } } : {}), executed: false });
    return `ok:${out}`;
  }
  emit("session.tool.failed", { sessionID: sid, assistantMessageID: msg, id, error: { type: decision === "deny" ? "permission.denied" : "permission.rejected", message: decision }, executed: false });
  return decision;
}

async function runScript(sid, text) {
  const r = { interrupted: false, steers: [] };
  running.set(sid, r);
  emit("session.execution.started", { sessionID: sid });
  const memoryEnd = "[End of project memory]\n\n";
  if (text.startsWith("[SeeWork project memory]")) text = text.slice(text.indexOf(memoryEnd) + memoryEnd.length);
  const prompt = text.startsWith("[Workspace instructions from AGENTS.md]") ? text.slice(text.indexOf("[End of workspace instructions]\n\n") + "[End of workspace instructions]\n\n".length) : text;
  const body = prompt.startsWith("[SeeWork plan mode]") ? prompt.slice(prompt.indexOf("\n\n") + 2) : prompt;
  let ord = 0;
  try {
    for (const step of body.split(" ;; ")) {
      if (r.interrupted) break;
      const msg = nextId("msg");
      const [kind, ...rest] = step.split(":");
      const arg = rest.join(":");
      if (kind === "say") await say(sid, msg, ord++, arg);
      else if (kind === "think") {
        emit("session.reasoning.started", { sessionID: sid, assistantMessageID: msg, ordinal: ord });
        emit("session.reasoning.delta", { sessionID: sid, assistantMessageID: msg, ordinal: ord, delta: arg });
        emit("session.reasoning.ended", { sessionID: sid, assistantMessageID: msg, ordinal: ord++, text: arg });
      }
      else if (kind === "edit") {
        const [file, content = ""] = arg.split("=");
        const abs = path.join(cwd, file);
        const before = existsSync(abs) ? readFileSync(abs, "utf8") : null;
        const after = content.replace(/\\n/g, "\n");
        const patch = createPatch(file, before ?? "", after);
        const res = await tool(sid, msg, "write", { path: file, content: after }, "edit", [file], { files: [{ file, patch, status: before === null ? "added" : "modified", additions: 1, deletions: 0 }] }, () => (writeFileSync(abs, after), `wrote ${file}`));
        await say(sid, msg, ord++, `edit ${file}: ${res}`);
      } else if (kind === "shell") {
        const res = await tool(sid, msg, "shell", { command: arg }, "shell", [arg], {}, () => execSync(arg, { cwd, encoding: "utf8", shell: true }).trim());
        await say(sid, msg, ord++, `shell: ${res}`);
      } else if (kind === "fetch") {
        const res = await tool(sid, msg, "webfetch", { url: arg }, "webfetch", [arg], {}, () => "fetched");
        await say(sid, msg, ord++, `fetch: ${res}`);
      } else if (kind === "outside") {
        const res = await tool(sid, msg, "read", { path: arg }, "external_directory", [path.join(arg, "*")], {}, () => "read outside");
        await say(sid, msg, ord++, `outside: ${res}`);
      } else if (kind === "ask") {
        const form = { id: nextId("frm"), sessionID: sid, title: "أسئلة", fields: [
          { key: "go", type: "boolean", title: "نكمل؟" },
          { key: "colors", type: "multiselect", title: "الألوان؟", options: [{ value: "r", label: "أحمر" }, { value: "b", label: "أزرق" }] },
        ] };
        const answer = await new Promise((resolve) => {
          forms.set(form.id, { sid, form, resolve });
          emit("form.created", { form });
        });
        await say(sid, msg, ord++, `answer: ${JSON.stringify(answer)}`);
      } else if (kind === "awaitsteer") {
        // ينتظر رسالة delivery "steer" تدخل نفس الدور، ويرد عليها بدون ما يبدأ دوراً ثانياً
        while (!r.interrupted && !r.steers.length) await new Promise((res) => setTimeout(res, 20));
        if (!r.interrupted) await say(sid, msg, ord++, `steered: ${r.steers.join(" | ")}`);
      } else if (kind === "hang") {
        while (!r.interrupted) await new Promise((res) => setTimeout(res, 20));
      } else if (kind === "drop") {
        dropStreams();
      } else if (kind === "child") {
        emit("session.created", { sessionID: "ses_unexpected_child", parentID: sid });
        emit("permission.asked", { id: "per_child", sessionID: "ses_unexpected_child", action: "shell", resources: ["git status"] });
      } else if (kind === "fail") {
        emit("session.execution.failed", { sessionID: sid, error: arg.startsWith("provider.") ? { type: arg, message: "x" } : { type: "provider", message: arg } });
        return;
      } else await say(sid, msg, ord++, `echo: ${step}`);
      usageStep(sid, msg);
    }
    if (r.interrupted) emit("session.execution.interrupted", { sessionID: sid, reason: "user" });
    else emit("session.execution.succeeded", { sessionID: sid });
  } finally {
    running.delete(sid);
  }
}

// ------------------------------------------------------------------ HTTP
const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body === undefined ? "" : JSON.stringify(body));
};
const notFound = (res, tag, message) => json(res, 404, { _tag: tag, message });

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${host}:${port}`);
  const p = url.pathname;
  const expected = "Basic " + Buffer.from(`opencode:${password}`).toString("base64");
  if (!password || req.headers.authorization !== expected) {
    log({ unauthorized: p });
    return json(res, 401, { _tag: "UnauthorizedError", message: "Authentication required" });
  }
  let raw = "";
  for await (const c of req) raw += c;
  const body = raw ? JSON.parse(raw) : undefined;
  log({ req: { method: req.method, path: p, query: url.search, body } });
  let m;

  if (p === "/api/info") return json(res, 200, { version: flags.has("--old") ? "2.0.0" : "2.4.4", pid: flags.has("--wrong-pid") ? process.ppid : process.pid });
  if (p === "/api/event") {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ type: "server.connected", data: {} })}\n\n`);
    clients.add(res);
    req.on("close", () => clients.delete(res));
    return;
  }
  if (p === "/__drop") {
    dropStreams();
    return json(res, 204);
  }
  if (p === "/api/session" && req.method === "POST") {
    const id = nextId("ses");
    const permissions = flags.has("--ignore-perms") ? [] : body.permissions ?? [];
    if (flags.has("--extra-allow")) permissions.push({ action: "*", resource: "*", effect: "allow" });
    state.sessions[id] = { id, permissions, model: body.model ?? null, location: body.location };
    save();
    return json(res, 200, { data: { ...state.sessions[id], projectID: "p", cost: 0, tokens: {}, time: { created: Date.now(), updated: Date.now() } } });
  }
  if (p === "/api/session/active") return json(res, 200, { data: Object.fromEntries([...running.keys()].map((id) => [id, { type: "running" }])) });
  if ((m = p.match(/^\/api\/session\/([^/]+)$/))) {
    const s = state.sessions[m[1]];
    if (!s) return notFound(res, "SessionNotFoundError", `Session not found: ${m[1]}`);
    if (req.method === "PATCH") {
      if (body.permissions && !flags.has("--ignore-perms")) s.permissions = body.permissions;
      save();
      return json(res, 204);
    }
    return json(res, 200, { data: s });
  }
  if ((m = p.match(/^\/api\/session\/([^/]+)\/(prompt|command)$/))) {
    const sid = m[1];
    if (!state.sessions[sid]) return notFound(res, "SessionNotFoundError", "missing");
    const text = m[2] === "command" ? `say:command ${body.name} ${body.text}` : body.text;
    const active = running.get(sid);
    if (active && flags.has("--reject-steer")) return json(res, 409, { _tag: "BusyError", message: "steer rejected" });
    if (active && body.delivery === "steer") active.steers.push(text);
    json(res, 200, { data: { id: nextId("msg"), sessionID: sid, type: "user", payload: { text } } });
    if (!running.has(sid)) void runScript(sid, text);
    return;
  }
  if ((m = p.match(/^\/api\/session\/([^/]+)\/interrupt$/))) {
    const r = running.get(m[1]);
    if (r) {
      r.interrupted = true;
      for (const [id, q] of pending) if (q.sid === m[1]) settle(id, "reject", "interrupted");
    }
    return json(res, 200, { interrupted: !!r });
  }
  if ((m = p.match(/^\/api\/session\/([^/]+)\/model$/))) {
    state.sessions[m[1]].model = body.model;
    save();
    return json(res, 204);
  }
  if ((m = p.match(/^\/api\/session\/([^/]+)\/permission\/([^/]+)\/reply$/))) {
    log({ reply: { id: m[2], decision: body.decision, message: body.message ?? null } });
    if (!["once", "always", "reject"].includes(body.decision)) return json(res, 400, { message: "bad decision" });
    return settle(m[2], body.decision, body.message) ? json(res, 204) : notFound(res, "PermissionNotFoundError", "gone");
  }
  if ((m = p.match(/^\/api\/session\/([^/]+)\/permission$/))) return json(res, 200, { data: [...pending.values()].filter((q) => q.sid === m[1]).map((q) => q.req) });
  if ((m = p.match(/^\/api\/session\/([^/]+)\/form$/))) return json(res, 200, { data: [...forms.values()].filter((f) => f.sid === m[1]).map((f) => f.form) });
  if ((m = p.match(/^\/api\/session\/([^/]+)\/form\/([^/]+)(\/reply)?$/))) {
    const f = forms.get(m[2]);
    if (!f) return notFound(res, "FormNotFoundError", "gone");
    forms.delete(m[2]);
    if (req.method === "DELETE") {
      emit("form.cancelled", { id: m[2], sessionID: f.sid });
      f.resolve("cancelled");
    } else {
      emit("form.replied", { id: m[2], sessionID: f.sid, answer: body.answer });
      f.resolve(body.answer);
    }
    return json(res, 204);
  }
  // --empty-catalog: كما رجع 2.4.4 الحقيقي مع المزوّد المجاني بس: قائمة فاضية والافتراضي بدون variants
  if (p === "/api/model" && flags.has("--empty-catalog")) return json(res, 200, { location: { directory: cwd }, data: [] });
  // والكتالوج يتحمّل بالخلفية: أول طلب للافتراضي يرجع null
  if (p === "/api/model/default" && flags.has("--empty-catalog") && !defaultAsked++) return json(res, 200, { data: null });
  if (p === "/api/model/default" && flags.has("--empty-catalog")) return json(res, 200, { data: { id: "seaglass-alpha-free", modelID: "seaglass-alpha-free", providerID: "opencode", type: "chat", name: "Seaglass Alpha Free" } });
  // اتصال حساب محفوظ: المدفوع معروض ومفعّل، واستخدامه ممنوع بسياسة SeeWork
  const paid = { id: "kimi-k3", providerID: "opencode", name: "Kimi K3", enabled: true, variants: [], cost: [{ input: 4, output: 20 }] };
  if (p === "/api/model" && flags.has("--account")) return json(res, 200, { location: { directory: cwd }, data: [paid, ...[["free-a", "Free A"], ["big-pickle", "Big Pickle"]].map(([id, name]) => ({ id, name, providerID: "opencode", enabled: true, variants: [], cost: [{ input: 0, output: 0 }] }))] });
  if (p === "/api/model/default" && flags.has("--account")) return json(res, 200, { data: paid });
  // دفعتان مثل 2.4.4: المزوّد اللي في الإعداد يظهر بعد نماذج OpenCode
  if (p === "/api/model" && flags.has("--late-provider")) return json(res, 200, { location: { directory: cwd }, data: [
    { id: "paid", providerID: "router", name: "Paid", enabled: true, variants: [], cost: [{ input: 1, output: 2 }], capabilities: { tools: true }, limit: { context: 200000 } },
    { id: "free", providerID: "opencode", name: "Free", enabled: true, variants: [], cost: [{ input: 0, output: 0 }], capabilities: { tools: false }, limit: { context: 200000 } },
    ...(modelsAsked++ ? [{ id: "q", providerID: "sw-llamacpp", name: "Q", enabled: true, variants: [], cost: [], settings: { baseURL: "http://127.0.0.1:8080/v1", apiKey: "none" }, capabilities: { tools: true }, limit: { context: 32768 } }] : []),
  ] });
  if (p === "/api/model" && flags.has("--go")) return json(res, 200, { location: { directory: cwd }, data: [{ id: "kimi-k3", providerID: "opencode-go", name: "Kimi K3", variants: [] }, { id: "free", providerID: "opencode", name: "Free", variants: [] }] });
  if (p === "/api/model") return json(res, 200, { location: { directory: cwd }, data: [
    { id: "m1", providerID: "prov", name: "Model One", type: "chat", enabled: true, status: "active", variants: [{ id: "low" }, { id: "high" }, { id: "minimal" }] },
    { id: "vendor/m2", providerID: "router", name: "Model Two", type: "chat", enabled: true, status: "active", variants: [] },
    { id: "old", providerID: "prov", name: "Old", type: "chat", enabled: true, status: "deprecated", variants: [] },
  ] });
  if (p === "/api/model/default") return json(res, 200, { data: { id: "m1", providerID: "prov", name: "Model One", variants: [] } });
  if (p === "/api/provider") return json(res, 200, { data: [{ id: "prov", name: "Provider" }, { id: "router", name: "Router" }] });
  if (p === "/api/command") return json(res, 200, { data: [{ name: "review", description: "review changes" }, { name: "bad name", description: "x" }] });
  if (p === "/api/experimental/usage/limits") return json(res, 200, { data: flags.has("--limits") ? { workspace: { id: "w", name: "Personal", usageURL: "u" }, go: { rolling: { percent: 12, limited: false, resetsAt: 1e12 }, weekly: { percent: 40, limited: false, resetsAt: 1e12 }, monthly: { percent: 5, limited: false, resetsAt: 1e12 } }, budgets: [] } : null });
  if (p === "/api/credential") log({ credentialRead: true });
  return notFound(res, "NotFound", p);
});
server.on("error", (err) => {
  log({ listenError: err.message });
  process.exit(1);
});
server.listen(port, host, () => process.stdout.write(`Server listening on http://${host}:${port}\n`));
