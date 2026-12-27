// تجربة حقيقية على الوكلاء: مهمة وحدة بمحاولات متوازية، كل محرّك جاهز بنسخة worktree، ونتيجة نجح/فشل لكل محرّك.
// تكشف اللي ما تكشفه الاختبارات الوهمية: شكل طلبات الإذن الحقيقي، أدوات SeeWork، ملفات الوكيل الغريبة، مهل المحرّكات.
//
//   pnpm smoke:real                                   كل المحرّكات الجاهزة
//   pnpm smoke:real --engines codex,cursor --budget 120
//   pnpm smoke:real --approval partial --keep --log debug
//
// خيارات: --engines a,b (افتراضي: الجاهزة بعد فحصها؛ المسمّاة تتجرّب بدون فحص) · --budget ثواني المحاولات (90) · --approval full|partial (full)
//         --claude-login مجلد claude/ داخل بيانات SeeWork (يجرّب Claude بدخوله، بدون نسخه)
//         --task "نص المهمة" · --keep تخلّي المجلدات المؤقتة · --log مستوى سجل الخادم (warn)
// الخروج: 0 الكل نجح · 1 فيه محرّك فشل · 2 ما فيه محرّك جاهز أو خطأ في السكربت · 3 انتهت مهلة الحماية
import { execFileSync, spawn } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
const flag = (name: string) => process.argv.includes(`--${name}`);
const BUDGET_MS = Number(arg("budget") ?? 90) * 1000;
// full افتراضياً: المشروع مؤقت، وفي partial أوامر الطرفية تنتظر موافقة فتعلق التجربة (partial يختبر مسار الموافقات)
const APPROVAL = arg("approval") ?? "full";
const KEEP = flag("keep");
const TASK = arg("task") ?? "Create greet.js exporting greet(name) that returns `Hello, ${name}!` (CommonJS, module.exports). First call the seework update_plan tool with a 2-step plan. Be brief.";

const t0 = Date.now();
const el = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const log = (s: string) => console.log(`[${el()}] ${s}`);

// حماية: لو علق شي (وكيل، خادم) نقتل شجرة العمليات كاملة، مو بس هذي العملية.
// مرحلتين: التجهيز وفحص المحرّكات (75 ثانية)، ثم المحاولات (الميزانية + 30 ثانية للفحوص والتقرير والإغلاق)
let watchdog: NodeJS.Timeout | undefined;
const arm = (ms: number, stage: string) => {
  clearTimeout(watchdog);
  watchdog = setTimeout(() => {
    try { unlinkClaude(); } catch { console.log(`فك رابط ${dataDir}\\claude بـ rmdir قبل حذف المجلد`); }
    console.log(`[${el()}] WATCHDOG: ${stage} تجاوز ${ms / 1000}s، أقتل شجرة العمليات. احذف يدوياً: ${dataDir} ${proj}`);
    if (process.platform === "win32") spawn("taskkill", ["/T", "/F", "/PID", String(process.pid)], { detached: true, stdio: "ignore" }).unref();
    setTimeout(() => process.exit(3), 2000).unref();
  }, ms);
  watchdog.unref();
};

const tmp = (prefix: string) => mkdtempSync(path.join(os.tmpdir(), prefix));
const dataDir = tmp("seework-real-data-");
const proj = tmp("seework-real-proj-");
process.env.SEEWORK_DATA_DIR = dataDir;
// --claude-login: دخول Claude الموجود في مجلد SeeWork ثاني، برابط بدون نسخ. الرابط ينفك قبل أي حذف
const claudeLogin = arg("claude-login");
const claudeLink = path.join(dataDir, "claude");
if (claudeLogin) {
  if (!existsSync(path.join(claudeLogin, ".credentials.json"))) throw new Error(`ما فيه دخول Claude في ${claudeLogin}`);
  symlinkSync(path.resolve(claudeLogin), claudeLink, "junction");
}
const unlinkClaude = () => {
  if (claudeLogin && lstatSync(claudeLink, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(claudeLink);
};
arm(75_000, "التجهيز");
process.env.SEEWORK_LOG_LEVEL = arg("log") ?? "warn";

const git = (...a: string[]) => execFileSync("git", a, { cwd: proj, stdio: "pipe" });
writeFileSync(path.join(proj, "package.json"), JSON.stringify({ name: "demo", version: "1.0.0", private: true }, null, 2));
writeFileSync(path.join(proj, "test.js"), "const { greet } = require('./greet');\nif (greet('Ali') !== 'Hello, Ali!') { console.error('greet is wrong'); process.exit(1); }\nconsole.log('ok');\n");
writeFileSync(path.join(proj, "AGENTS.md"), "# Demo\n- Keep answers short.\n");
git("init", "-q", "-b", "main");
git("add", ".");
git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");

const mod = (rel: string) => import(pathToFileURL(path.join(ROOT, rel)).href);
const { startServer } = await mod("apps/server/src/server.ts");
const { WS_PROTOCOL, WS_TOKEN_PREFIX } = await mod("packages/shared/src/index.ts");
const { default: WebSocket } = await mod("apps/server/node_modules/ws/index.js");

const h = await startServer({ port: 0, host: "127.0.0.1" });
const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
const got: any[] = [];
ws.on("message", (m: Buffer) => {
  const event = JSON.parse(m.toString());
  // نرد على النبض مثل الواجهة: بدونه الخادم يقطعنا بعد 40 ثانية وما نشوف نتيجة أي مهمة أطول
  if (event.type === "ping") return ws.send(JSON.stringify({ type: "pong" }));
  got.push(event);
});
await new Promise((r) => ws.once("open", r));
const send = (c: object) => ws.send(JSON.stringify(c));
const waitFor = async (cond: () => boolean, ms: number) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  return cond();
};
const last = (type: string, pred: (e: any) => boolean = () => true) => [...got].reverse().find((e) => e.type === type && pred(e));
const sessions = () => { const m = new Map<string, any>(); for (const e of got) if (e.type === "session") m.set(e.session.id, e.session); return m; };
const errors = () => got.filter((e) => e.type === "error").map((e) => e.message);

interface Verdict { engine: string; ok: boolean; why: string[] }
const verdicts: Verdict[] = [];
let exitCode = 0;
try {
  // --engines: نثق بالاختيار ونتخطى الفحص (فحص دخول Cursor لحاله ياخذ لين 30 ثانية لما الشبكة بطيئة)
  const named = arg("engines")?.split(",").map((e) => e.trim()).filter(Boolean);
  let engines = named ?? [];
  if (!named) {
    send({ type: "check-engines" });
    await waitFor(() => !!last("engines-status"), 60_000);
    const statuses: any[] = last("engines-status")?.statuses ?? [];
    for (const s of statuses) log(`engine ${s.engine}: ${s.state}${s.version ? ` ${s.version}` : ""}${s.message ? ` (${s.message})` : ""}`);
    engines = statuses.filter((s) => s.state === "ready").map((s) => s.engine as string);
  }
  if (!engines.length) throw new Error("ما فيه محرّك جاهز للتجربة");

  // جلسة مرساة للأوامر (بدون رسالة): Codex لأنه يبدأ أسرع، وإلا أول محرّك
  const anchorEngine = engines.includes("codex") ? "codex" : engines[0];
  send({ type: "start-session", cwd: proj, engine: anchorEngine, isolation: "direct" });
  if (!(await waitFor(() => sessions().size > 0, 60_000))) throw new Error(`جلسة ${anchorEngine} المرساة ما بدأت`);
  const anchor = [...sessions().keys()][0];
  send({ type: "set-checks", sessionId: anchor, commands: ["node test.js"], auto: false });
  send({ type: "add-tasks", sessionId: anchor, tasks: [{ title: "Add greet.js", detail: TASK }] });
  if (!(await waitFor(() => !!last("tasks", (e) => !e.error)?.tasks?.length, 10_000))) throw new Error("المهمة ما انضافت");
  const taskId = last("tasks", (e) => !e.error).tasks[0].id;

  log(`task ${taskId.slice(0, 8)}; attempts: ${engines.join(", ")} (approval ${APPROVAL}, budget ${BUDGET_MS / 1000}s)`);
  const attemptsStart = Date.now();
  arm(BUDGET_MS + 30_000, "المحاولات");
  for (const engine of engines) send({ type: "start-session", cwd: proj, engine, approvalMode: APPROVAL, task: { id: taskId, lang: "en", attempt: true } });
  const task = () => last("tasks", (e) => !e.error)?.tasks?.find((t: any) => t.id === taskId);
  // كل محرّك: يا انربطت محاولته يا رفضها الخادم (محرّك مو جاهز)، وفشل واحد ما يوقف الباقين
  await waitFor(() => (task()?.attempts?.length ?? 0) + errors().length >= engines.length, 30_000);
  const attempts: string[] = task()?.attempts ?? [];
  log(`attempts linked: ${attempts.length}/${engines.length}${errors().length ? ` errors: ${errors().join(" | ")}` : ""}`);

  // كل محاولة: تشتغل (running) ثم ترجع، أو تنتهي الميزانية. انتظار موافقة = علقت
  const seenRunning = new Set<string>();
  const settled = (id: string) => {
    const s = sessions().get(id);
    if (s?.status === "running") seenRunning.add(id);
    return seenRunning.has(id) && !!s && s.status !== "running";
  };
  // map قبل every: كل محاولة تنفحص كل مرة، وإلا اللي بعد أول محاولة شغّالة ما تنسجّل أنها بدأت
  await waitFor(() => attempts.map(settled).every(Boolean), Math.max(1000, BUDGET_MS - (Date.now() - attemptsStart)));
  // الفحوص التلقائية للمحاولات تشتغل بعد الدور
  await waitFor(() => attempts.every((id) => !sessions().get(id)?.checks), 5000);
  for (const id of attempts) { send({ type: "load-history", sessionId: id }); send({ type: "get-changes", sessionId: id }); }
  await waitFor(() => attempts.every((id) => !!last("history", (e) => e.sessionId === id) && !!last("workspace-changes", (e) => e.sessionId === id)), 10_000);

  console.log(`\n[${el()}] RESULTS`);
  for (const engine of engines) {
    const id = attempts.find((a) => sessions().get(a)?.engine === engine);
    const s = id ? sessions().get(id) : undefined;
    const why: string[] = [];
    if (!s || !id) {
      verdicts.push({ engine, ok: false, why: ["المحاولة ما انربطت بالمهمة"] });
      console.log(`- ${engine}: FAIL\n    ✗ المحاولة ما انربطت بالمهمة (شوف أخطاء الخادم تحت)`);
      continue;
    }
    const hist: any[] = last("history", (e) => e.sessionId === id)?.events ?? [];
    const uses = hist.filter((e) => e.type === "tool-use");
    const errs = hist.filter((e) => e.type === "error" || e.type === "turn-error").map((e) => String(e.message ?? "").slice(0, 160));
    const changes = last("workspace-changes", (e) => e.sessionId === id);
    const texts = hist.filter((e) => e.type === "assistant-text").map((e) => String(e.text).replace(/\s+/g, " ").slice(0, 140));

    if (s.status === "running") why.push("ما خلص في الميزانية");
    else if (!seenRunning.has(id)) why.push("ما بدأ الدور");
    if (s.status === "awaiting-approval") why.push("علق ينتظر موافقة");
    if (s.status === "awaiting-answer") why.push("علق ينتظر جواب سؤال");
    if (s.status === "error") why.push(`انتهى بخطأ: ${errs.at(-1) ?? ""}`);
    if (!uses.some((u) => /update_plan/.test(`${u.tool} ${u.summary}`))) why.push("ما استدعى seework/update_plan");
    if (!hist.some((e) => e.type === "agent-plan")) why.push("خطة الوكيل ما ظهرت");
    const wt = s.workspace?.worktreePath;
    let testOk = false;
    if (wt) {
      try { execFileSync(process.execPath, ["test.js"], { cwd: wt, stdio: "pipe", timeout: 15_000 }); testOk = true; }
      catch (err: any) {
        const out = String(err.stderr ?? err.message);
        why.push(`test.js فشل: ${(out.split(/\r?\n/).find((l) => /Error|wrong/.test(l)) ?? out).trim().slice(0, 120)}`);
      }
    } else why.push("بدون worktree");
    verdicts.push({ engine, ok: why.length === 0, why });

    console.log(`- ${engine}: ${why.length ? "FAIL" : "PASS"} status=${s.status} model=${s.model ?? "default"} cost=${s.usage?.costUsd ?? "n/a"} tokens=${(s.usage?.inputTokens ?? 0) + (s.usage?.outputTokens ?? 0)} test=${testOk ? "ok" : "fail"} lastChecks=${s.lastChecks ? `${s.lastChecks.ok}` : "-"}`);
    console.log(`    calls (${uses.length}): ${uses.slice(-8).map((u) => `${u.tool}: ${String(u.summary).replace(/\s+/g, " ").slice(0, 50)}`).join(" · ") || "-"}`);
    console.log(`    changed: ${changes ? (changes.error ?? changes.files.map((f: any) => f.path).join(", ")) : "?"}`);
    for (const w of why) console.log(`    ✗ ${w}`);
    if (texts.length) console.log(`    last text: ${texts.at(-1)}`);
  }
  const failed = verdicts.filter((v) => !v.ok);
  console.log(`\nSUMMARY: ${verdicts.length - failed.length}/${verdicts.length} passed${failed.length ? ` · failed: ${failed.map((v) => v.engine).join(", ")}` : ""}${errors().length ? ` · server errors: ${errors().join(" | ")}` : ""}`);
  exitCode = failed.length ? 1 : 0;
} catch (err) {
  console.log(`SCRIPT ERROR: ${err instanceof Error ? err.message : String(err)}`);
  exitCode = 2;
} finally {
  ws.close();
  await Promise.race([h.stop(), new Promise((r) => setTimeout(r, 10_000))]);
  unlinkClaude();
  if (KEEP) log(`kept data=${dataDir} proj=${proj}`);
  else {
    // ويندوز: البادئة \\?\ عشان أسماء محجوزة (nul) لو كتبها وكيل
    const long = (p: string) => (process.platform === "win32" ? `\\\\?\\${p}` : p);
    for (const dir of [dataDir, proj]) {
      // العمليات تفك أقفال الملفات بعد إغلاقها بشوي
      try { rmSync(long(dir), { recursive: true, force: true, maxRetries: 12, retryDelay: 500 }); }
      catch (err: any) { log(`ما قدرت أحذف ${dir}: ${err.code ?? err.message}`); }
    }
  }
  log("done");
  process.exit(exitCode);
}
