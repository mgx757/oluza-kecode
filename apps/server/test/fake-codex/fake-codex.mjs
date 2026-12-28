// عملية وهمية تحاكي `codex app-server` للاختبارات: نفس JSON-RPC سطراً سطراً على stdio،
// والرسائل مبنية من قوالب مسجّلة من تشغيل حقيقي لـ codex 0.162.1 (recorded-0.162.1.json، بعد إخفاء المحتوى الحساس).
//
// usage: node fake-codex.mjs <log.jsonl> [--no-login] [--api-key] [--old] [--bad-policy]
// السيناريو يتحدد من نص رسالة المستخدم: "scenario:<name>" (text | command | command:write | edit:ok | edit:multi | edit:outside |
// edit:badpatch | unknown | die | slow | steerable | fail). كل رسالة تصل تنكتب في ملف السجل حتى تتحقق منها الاختبارات.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const { templates } = JSON.parse(readFileSync(path.join(here, "recorded-0.162.1.json"), "utf8"));
const [logFile, ...flags] = process.argv.slice(2);
const has = (f) => flags.includes(f);
const cwd = process.cwd();

const log = (entry) => appendFileSync(logFile, JSON.stringify(entry) + "\n");
// هل وصلنا أي مفتاح API من البيئة؟ (المحوّل لازم يشيلها)
log({ pid: process.pid, cwd, memoryLogin: flags.some((f) => f.includes("cli_auth_credentials_store=\"ephemeral\"")), apiKeyEnv: Object.keys(process.env).filter((k) => /api_key/i.test(k)) });

/** نسخة من القالب مع استبدال {{CWD}} بالمجلد الفعلي */
const tpl = (name) => JSON.parse(JSON.stringify(templates[name]).split("{{CWD}}").join(cwd.replace(/\\/g, "\\\\")).split("{{CODEX_HOME}}").join("C:\\\\codex-home"));
/** --one-chunk: رد turn/start والدور كامل في كتابة وحدة (Codex سريع أو جهاز مضغوط: الأسطر توصل في نفس الـ chunk) */
let batch = null;
const send = (msg) => (batch ? batch.push(JSON.stringify(msg) + "\n") : process.stdout.write(JSON.stringify(msg) + "\n"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let threadId = null;
let turnSeq = 0;
let currentTurn = null;
let reqSeq = 0;
const waiting = new Map();
let steers = [];
let usageTotal = 0;
let interrupted = null;

function notify(name, patch = {}) {
  const m = tpl(name);
  if (m.params) Object.assign(m.params, { threadId, ...(currentTurn && "turnId" in m.params ? { turnId: currentTurn } : {}) }, patch);
  send(m);
  return m;
}

/** يرسل طلباً من "الخادم" للعميل وينتظر الرد */
function serverRequest(name, patch = {}) {
  const m = tpl(name);
  m.id = reqSeq++;
  Object.assign(m.params, { threadId, turnId: currentTurn }, patch);
  send(m);
  return new Promise((resolve) => waiting.set(m.id, resolve));
}

function agentText(text, phase = "final_answer") {
  const m = tpl("agentMessageFinal");
  Object.assign(m.params, { threadId, turnId: currentTurn });
  m.params.item.text = text;
  m.params.item.phase = phase;
  send(m);
}

function usage() {
  usageTotal += 1000;
  const m = tpl("tokenUsage");
  Object.assign(m.params, { threadId, turnId: currentTurn });
  m.params.tokenUsage.total = { totalTokens: usageTotal + 50, inputTokens: usageTotal, cachedInputTokens: usageTotal / 2, cacheWriteInputTokens: 0, outputTokens: 50 * (usageTotal / 1000), reasoningOutputTokens: 0 };
  send(m);
}

function complete(status = "completed", error = null) {
  const m = tpl("turnCompleted");
  m.params.threadId = threadId;
  Object.assign(m.params.turn, { id: currentTurn, rootTurnId: currentTurn, status, error });
  currentTurn = null;
  send(m);
}

const lastSteer = () => steers.at(-1) ?? "بدون سبب";

function fileChanges(variant) {
  const a = path.join(cwd, "a.txt");
  const update = { path: a, kind: { type: "update", move_path: null }, diff: "@@ -1,3 +1,3 @@\n hello\n-world\n+seework\n line3\n" };
  if (variant === "ok") return [update];
  if (variant === "multi") {
    const real = tpl("fileChangeStarted").params.item.changes;
    return real;
  }
  if (variant === "outside") return [update, { path: path.join(cwd, "..", "outside-seework.txt"), kind: { type: "add" }, diff: "x\n" }];
  if (variant === "badpatch") return [{ path: a, kind: { type: "update", move_path: null }, diff: "@@ -1 +1 @@\n-not in the file\n+y\n" }];
  throw new Error("variant " + variant);
}

async function runScenario(text) {
  const scenario = /scenario:([\w:]+)/.exec(text)?.[1] ?? "text";
  const started = tpl("turnStarted");
  started.params.threadId = threadId;
  Object.assign(started.params.turn, { id: currentTurn, rootTurnId: currentTurn });
  send(started);
  notify("userMessageStarted");

  if (scenario === "plan") {
    send({ method: "item/completed", params: { threadId, turnId: currentTurn, item: { id: "p1", type: "plan", text: "A native proposal" } } });
    return complete();
  }
  if (scenario === "plan:question") {
    const id = reqSeq++;
    send({ id, method: "item/tool/requestUserInput", params: { threadId, turnId: currentTurn, isBlocking: true,
      questions: [{ id: "scope", header: "Scope", question: "Which scope?", options: [{ label: "Local", description: "Just this project" }] }],
    } });
    const { result } = await new Promise((resolve) => waiting.set(id, resolve));
    agentText(result.answers.scope.answers[0]);
    return complete();
  }
  if (scenario === "reasoning") {
    // عنصر reasoning بشكل بروتوكول 0.162 (summary وcontent)، وواحد ملخّصه فاضي
    notify("agentMessageFinal", { item: { type: "reasoning", id: "rs_1", summary: ["**Planning**", "Check the file first."], content: ["raw chain of thought"] } });
    notify("agentMessageFinal", { item: { type: "reasoning", id: "rs_2", summary: [], content: ["hidden"] } });
    agentText("تم.");
    return complete();
  }
  if (scenario === "text") {
    agentText("سأشغّل أمراً.", "commentary");
    notify("commandStarted");
    usage();
    agentText("تم.");
    return complete();
  }
  if (scenario === "read") {
    // قراءة ملف كامل، ثم جزء منه: Codex يقرأ بأوامر shell ويقول أي ملف في commandActions
    for (const [i, command] of ["Get-Content -LiteralPath big.txt", "Get-Content big.txt -TotalCount 20"].entries()) {
      const item = { ...tpl("commandStarted").params.item, id: `exec-read-${i}`, command, commandActions: [{ type: "read", command, name: "big.txt", path: "big.txt" }] };
      notify("commandStarted", { item });
      const done = tpl("commandStarted");
      Object.assign(done, { method: "item/completed" });
      Object.assign(done.params, { threadId, turnId: currentTurn, item: { ...item, status: "completed", exitCode: 0, aggregatedOutput: "x" } });
      send(done);
    }
    agentText("تم.");
    return complete();
  }
  if (scenario === "foreign:approval") {
    const foreignThread = "unowned-child";
    notify("commandStarted", { threadId: foreignThread });
    const childText = tpl("agentMessageFinal");
    Object.assign(childText.params, { threadId: foreignThread, turnId: currentTurn });
    childText.params.item.text = "Unowned child output";
    send(childText);
    const first = await serverRequest("commandRequest", { threadId: foreignThread });
    const second = await serverRequest("commandRequest", { turnId: "stale-turn" });
    agentText(`Denied requests: ${first.result.decision}, ${second.result.decision}`);
    return complete();
  }
  if (scenario === "command" || scenario === "command:write" || scenario === "die") {
    notify("commandStarted");
    const answer = serverRequest("commandRequest");
    if (scenario === "die") {
      await sleep(150);
      process.exit(3);
    }
    const { result } = await answer;
    notify("serverRequestResolved", { requestId: reqSeq - 1 });
    if (result.decision === "cancel" || interrupted) return complete("interrupted");
    if (result.decision === "decline") {
      notify("commandCompletedDeclined");
      usage();
      agentText(`رفضت لأن: ${lastSteer()}`);
      return complete();
    }
    usage();
    if (scenario === "command:write") {
      // الأمر يعدّل ملفاً (مثل Set-Content في PowerShell) ثم ينتهي بـ item/completed لنفس العنصر
      writeFileSync(path.join(cwd, "a.txt"), "hello\nfrom shell\n");
      const done = tpl("commandStarted");
      done.method = "item/completed";
      Object.assign(done.params, { threadId, turnId: currentTurn });
      done.params.item.status = "completed";
      send(done);
    }
    agentText("نفّذت الأمر.");
    return complete();
  }
  if (scenario.startsWith("edit:")) {
    const variant = scenario.slice(5);
    const changes = fileChanges(variant);
    const item = tpl("fileChangeStarted").params.item;
    const started2 = tpl("fileChangeStarted");
    Object.assign(started2.params, { threadId, turnId: currentTurn });
    started2.params.item = { ...item, changes };
    send(started2);
    const { result } = await serverRequest("fileChangeRequest", { itemId: item.id });
    notify("serverRequestResolved", { requestId: reqSeq - 1 });
    if (result.decision === "accept" && variant === "ok") writeFileSync(path.join(cwd, "a.txt"), "hello\nseework\nline3\n");
    usage();
    agentText(result.decision === "accept" ? "عدّلت الملف." : `ما عدّلت، لأن: ${lastSteer()}`);
    return complete();
  }
  if (scenario === "unknown") {
    process.stdout.write("هذا سطر مو JSON\n");
    send({ method: "thread/fancyNewThing/updated", params: { threadId, anything: [1, 2, 3] } });
    send({ method: "item/started", params: { threadId, turnId: currentTurn, item: { type: "hologram", id: "h1" } } });
    send({ id: 900, method: "item/tool/requestUserInput", params: { threadId, turnId: currentTurn, questions: [] } });
    send({ id: 901, result: { orphan: true } });
    notify("warning");
    await sleep(50);
    agentText("ما زلت شغّال.");
    return complete();
  }
  if (scenario === "slow") {
    agentText("أشتغل على شي طويل…", "commentary");
    await new Promise((r) => (interrupted = r));
    return complete("interrupted");
  }
  if (scenario === "steerable") {
    // ينتظر توجيهاً (turn/steer) أو إيقافاً، ثم يرد على نص التوجيه في نفس الدور
    agentText("أشتغل؛ وجّهني لو تبي.", "commentary");
    while (!steers.length && !interrupted) await sleep(10);
    if (interrupted) return complete("interrupted");
    agentText(`وصلني التوجيه: ${steers.join(" | ")}`);
    return complete();
  }
  // انقطاع شبكة: Codex يعيد الاتصال بنفسه ثم يرجع (network:back)، أو يستسلم (network:lost)، أو الخادم يرفض بكود (network:403)
  if (scenario.startsWith("network:")) {
    const info = { responseStreamDisconnected: { httpStatusCode: null } };
    send({ method: "error", params: { threadId, turnId: currentTurn, willRetry: true, error: { message: "Reconnecting... waiting for network", codexErrorInfo: info, additionalDetails: null } } });
    await sleep(150);
    if (scenario === "network:back") {
      agentText("رجعت");
      return complete();
    }
    const last = scenario === "network:403" ? { responseStreamConnectionFailed: { httpStatusCode: 403 } } : info;
    return complete("failed", { message: "stream disconnected before completion", codexErrorInfo: last, additionalDetails: null });
  }
  if (scenario === "fail") {
    send({ method: "error", params: { threadId, turnId: currentTurn, willRetry: false, error: { message: "usage limit reached", codexErrorInfo: "usageLimitExceeded", additionalDetails: null } } });
    return complete("failed", { message: "usage limit reached", codexErrorInfo: "usageLimitExceeded", additionalDetails: null });
  }
  throw new Error("سيناريو غير معروف: " + scenario);
}

function respond(id, result) {
  send({ id, result });
}

let signedInWithKey = false;
async function onRequest(msg) {
  const { id, method, params } = msg;
  switch (method) {
    case "initialize": {
      const r = tpl("initialize");
      if (has("--old")) r.userAgent = r.userAgent.replace("0.162.1", "0.130.0");
      return respond(id, r);
    }
    case "account/login/start":
      signedInWithKey = params.type === "apiKey";
      return respond(id, { type: "apiKey" });
    case "account/read": {
      if (has("--no-login")) return respond(id, { account: null, requiresOpenaiAuth: true });
      if (has("--api-key") || signedInWithKey) return respond(id, { account: { type: "apiKey" }, requiresOpenaiAuth: true });
      return respond(id, tpl("accountRead"));
    }
    case "model/list": {
      if (!has("--effort-models")) return send({ id, error: { code: -32601, message: "no catalog fixture" } });
      const model = (name, efforts, isDefault) => ({ id: name, model: name, isDefault, hidden: false, defaultReasoningEffort: "low",
        supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort })),
      });
      return respond(id, { data: [model("gpt-6.1-sol", ["low", "high", "ultra"], true), model("other-model", ["low", "medium"], false)], nextCursor: null });
    }
    case "collaborationMode/list":
      return respond(id, { data: has("--no-plan") ? [] : [{ mode: "plan" }] });
    case "configRequirements/read":
      return respond(id, { requirements: has("--managed-hooks") ? { hooks: {} } : null });
    case "config/read":
      return respond(id, { config: { notify: [], web_search: "disabled",
        features: { ...Object.fromEntries(flags.flatMap((arg, i) => arg === "--disable" ? [[flags[i + 1], false]] : [])),
          ...(has("--enabled-subagents") ? { multi_agent_v2: true } : {}),
        },
        mcp_servers: { approved: { enabled: true } },
        ...(has("--other-provider") ? { model_provider: "elsewhere" } : {}),
      } });
    case "mcpServerStatus/list":
      return respond(id, { data: [{ name: "approved", runtimeStatus: has("--active-mcp") ? "connected" : "disabled" }], nextCursor: null });
    case "thread/start": {
      const r = tpl("threadStart");
      if (params.sandbox === "read-only" && !has("--ignore-sandbox")) r.sandbox = { type: "readOnly", networkAccess: false };
      if (has("--bad-policy")) r.approvalPolicy = "never";
      if (has("--bad-reviewer")) r.approvalsReviewer = "auto_review";
      threadId = r.thread.id;
      return respond(id, r);
    }
    case "thread/fork": {
      const r = tpl("threadStart");
      r.thread.forkedFromId = params.threadId;
      threadId = r.thread.id;
      return respond(id, r);
    }
    case "thread/resume": {
      if (params.threadId.includes("missing")) return send({ id, error: { ...tpl("resumeNotFound"), message: `no rollout found for thread id ${params.threadId}` } });
      const r = tpl("threadResume");
      if (has("--resume-child")) r.thread.parentThreadId = "some-parent";
      if (params.sandbox === "read-only" && !has("--ignore-sandbox")) r.sandbox = { type: "readOnly", networkAccess: false };
      threadId = params.threadId;
      r.thread.id = threadId;
      respond(id, r);
      // مثل الحقيقي: مجاميع الـ thread القديمة تنرسل بعد الاستئناف مباشرة
      const u = tpl("tokenUsage");
      Object.assign(u.params, { threadId, turnId: "old-turn" });
      u.params.tokenUsage.total = { totalTokens: 90050, inputTokens: 90000, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 50, reasoningOutputTokens: 0 };
      return send(u);
    }
    case "turn/start": {
      currentTurn = `turn-${++turnSeq}`;
      steers = [];
      interrupted = null;
      const r = tpl("turnStart");
      Object.assign(r.turn, { id: currentTurn, rootTurnId: currentTurn });
      if (has("--one-chunk")) batch = [];
      respond(id, r);
      const text = params.input.map((i) => i.text ?? "").join(" ");
      // ساندبوكس ويندوز اللي يرفض تشغيل الطرفية: Codex يكتبه في stderr بس (مرتين: التنبيه ما يتكرر)
      if (text.includes("stderr:sandbox"))
        for (let i = 0; i < 2; i++)
          process.stderr.write('2026-12-21T05:05:03Z ERROR codex_core::tools::router: error=exec_command failed: CreateProcess { message: "Rejected(\\"Failed to create unified exec process: CreateProcessAsUserW failed: 5 (Access is denied.) | cwd=C:\\\\p\\")" }\n');
      const run = runScenario(text).catch((err) => log({ fakeError: String(err) }));
      if (batch) {
        // الجزء المتزامن من السيناريو (text كامل) انكتب في الدفعة
        process.stdout.write(batch.join(""));
        batch = null;
      }
      return void run;
    }
    case "turn/steer": {
      // --slow-steer: الطلب يتأخر قبل فحص الدور (اختبار الإيقاف وسط التوجيه: الدور ينتهي فيُرفض)
      if (has("--slow-steer")) await sleep(300);
      if (params.expectedTurnId !== currentTurn) return send({ id, error: { code: -32600, message: "no active turn" } });
      if (has("--reject-steer")) return send({ id, error: { code: -32600, message: "steer rejected" } });
      steers.push(params.input.map((i) => i.text).join(" "));
      return respond(id, { turnId: currentTurn });
    }
    case "turn/interrupt": {
      respond(id, {});
      if (interrupted) interrupted();
      interrupted = interrupted ?? true;
      // طلب موافقة معلّق: codex يحلّه بنفسه عند الإيقاف
      for (const [rid, resolve] of waiting) {
        waiting.delete(rid);
        send({ method: "serverRequest/resolved", params: { threadId, requestId: rid } });
        resolve({ result: { decision: "cancel" } });
      }
      return;
    }
    case "skills/list": {
      log({ skillsList: params });
      if (has("--no-skills")) return send({ id, error: { code: -32601, message: "unknown method skills/list" } });
      return respond(id, {
        data: [
          {
            cwd,
            skills: [
              { name: "project-map", description: "خريطة المشروع", shortDescription: "خريطة مختصرة", path: "/skills/project-map/SKILL.md", scope: "user", enabled: true, pluginId: null },
              { name: "off-skill", description: "معطّل", path: "/skills/off/SKILL.md", scope: "user", enabled: false, pluginId: null },
            ],
            errors: [],
          },
        ],
      });
    }
    case "thread/compact/start": {
      log({ compact: params });
      respond(id, {});
      // Codex يبدأ دوراً لحاله لتلخيص الـ thread ثم ينهيه
      currentTurn = `turn-${++turnSeq}`;
      const started = tpl("turnStarted");
      started.params.threadId = threadId;
      Object.assign(started.params.turn, { id: currentTurn, rootTurnId: currentTurn });
      send(started);
      await sleep(50);
      return complete();
    }
    default:
      return send({ id, error: { code: -32601, message: `unknown method ${method}` } });
  }
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    log({ in: msg });
    if (msg.method && msg.id !== undefined) void onRequest(msg);
    else if (!msg.method && msg.id !== undefined && waiting.has(msg.id)) {
      const resolve = waiting.get(msg.id);
      waiting.delete(msg.id);
      resolve(msg);
    }
  }
});
process.stdin.on("end", () => process.exit(0));
