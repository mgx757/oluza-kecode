import { randomUUID } from "node:crypto";
import {
  ENGINES,
  PLAN_READ_ONLY,
  type CheckRun,
  type ReviewScope,
  type ChangedFile,
  type Engine,
  type HistoryEvent,
} from "@kecode/shared";
import { detectInstall, INSTALL_TIMEOUT_MS, runProcess, type RunningProc } from "./install.js";
import {
  buildDiff,
  changesFromHistory,
  changesFromWorkspace,
  reviewPrompt,
  runReview,
  ReviewCancelled,
} from "./review.js";
import {
  CHECK_ARG,
  ChecksError,
  parseCheck,
  readChecks,
  suggestChecks,
  turnChangedFiles,
} from "./checks.js";
import { engineSource, scope } from "./log.js";
import { workspaceChanges } from "./workspace.js";
import type { EngineAdapter } from "./engines/types.js";
import type { Session } from "./session.js";

/** إعداد فحوص مشروع الجلسة: المحفوظ، أو المقترح من ملفات المشروع لو ما فيه إعداد */
export function checksConfig(s: Session): { commands: string[]; auto: boolean; configured: boolean; suggested: string[] } {
  const saved = readChecks(s.memory.scope);
  return { commands: saved?.commands ?? [], auto: saved?.auto ?? false, configured: !!saved, suggested: suggestChecks(s.cwd) };
}

/**
 * «شغّل الفحوص»: أوامر المشروع بالترتيب في مجلد الجلسة، كل أمر بدون shell وبمهلة. النتيجة بطاقة في السجل
 * (نجاح/فشل كل أمر وآخر جزء من مخرجاته). ما فيه إعداد = الأوامر المقترحة اللي يشوفها المستخدم جنب الزر.
 * auto = بعد دور غيّر ملفات والمستخدم مفعّل التشغيل التلقائي.
 */
export async function runChecks(s: Session, opts: { auto?: boolean } = {}): Promise<void> {
  if (s.checksRun) throw new Error("الفحوص شغّالة الحين.");
  if (s.workspace.scratch) throw new Error("الفحوص للمشاريع، مو للمحادثات السريعة.");
  if (s.planning || s.changingMode) throw new Error(PLAN_READ_ONLY);
  if (s.busy) throw new Error("الجلسة تعمل الحين. انتظر نهاية الدور أو أوقفه، وبعدها شغّل الفحوص.");
  if (s.workspaceOp) throw new Error("فيه عملية على النسخة شغّالة؛ انتظر تخلص.");
  if (s.installProc) throw new Error("تثبيت الحزم شغّال الحين؛ انتظره أو أوقفه.");
  const blocked = s.unusable;
  if (blocked) throw new Error(blocked);
  const config = s.checksConfig();
  const commands = config.configured ? config.commands : config.suggested;
  if (!commands.length) throw new Error("ما فيه أوامر فحص لهذا المشروع. أضفها من «إعداد الفحوص» (مثل pnpm test).");
  let argvs: string[][];
  try {
    argvs = commands.map(parseCheck);
  } catch (err) {
    if (err instanceof ChecksError) throw new Error(err.message);
    throw err;
  }
  const started = Date.now();
  const run = { proc: null as RunningProc | null, current: commands[0]!, index: 0, total: commands.length, stopped: false };
  s.checksRun = run;
  s.log.info(opts.auto ? "بدأت الفحوص تلقائياً بعد الدور" : "بدأت الفحوص بطلب المستخدم", { data: { commands: commands.length } });
  s.emitLive({ type: "session", session: s.info() });
  const results: CheckRun[] = [];
  try {
    for (const [i, argv] of argvs.entries()) {
      const command = commands[i]!;
      if (run.stopped || s.closed) {
        results.push({ command, ok: false, output: "", message: "ما انشغّل: أُوقفت الفحوص." });
        continue;
      }
      Object.assign(run, { current: command, index: i });
      s.emitLive({ type: "session", session: s.info() });
      const proc = runProcess(argv[0]!, argv.slice(1), s.cwd, INSTALL_TIMEOUT_MS, CHECK_ARG);
      run.proc = proc;
      const r = await proc.done;
      run.proc = null;
      const ok = r.kind === "done" && r.code === 0;
      const message =
        ok ? undefined
        : r.kind === "timeout" ? "تجاوز المهلة (10 دقائق) فأوقفته."
        : r.kind === "stopped" ? "أُوقف."
        : r.kind === "done" ? undefined
        : (r.message ?? "تعذّر التشغيل.");
      results.push({ command, ok, ...(r.code !== undefined && r.kind === "done" ? { code: r.code } : {}), output: r.output, ...(message ? { message } : {}) });
    }
  } finally {
    s.checksRun = null;
  }
  const ok = results.every((r) => r.ok);
  s.log[ok ? "info" : "warn"]("انتهت الفحوص", { data: { ok, failed: results.filter((r) => !r.ok).length, ms: Date.now() - started } });
  if (s.closed) return;
  s.publish({ type: "checks-result", sessionId: s.id, id: randomUUID(), ok, results, ...(opts.auto ? { auto: true as const } : {}), durationMs: Date.now() - started });
  s.emitLive({ type: "session", session: s.info() });
}

/**
 * «راجع بمحرّك ثاني»: محرّك غير محرّك الجلسة يقرأ تغييراتها (آخر دور أو كل الجلسة) بوضع قراءة فقط ويكتب ملاحظاته.
 * adapter = محوّل جديد للمحرّك المراجِع (الخادم يبنيه بعد ما يتأكد إنه جاهز). النتيجة بطاقة review-result في السجل.
 */
export async function review(s: Session, engine: Engine, adapter: EngineAdapter, range: unknown, lang: unknown = "ar"): Promise<void> {
  if (range !== "turn" && range !== "session") throw new Error("نطاق المراجعة غير معروف.");
  if (engine === s.engine) throw new Error("المراجعة تكون بمحرّك غير محرّك الجلسة.");
  if (s.reviewRun) throw new Error("فيه مراجعة شغّالة الحين.");
  if (s.busy) throw new Error("الجلسة تعمل الحين. انتظر نهاية الدور، وبعدها راجع التغييرات.");
  const blocked = s.unusable;
  if (blocked) throw new Error(blocked);
  const events = s.store?.readEvents(s.id) ?? [];
  const files =
    range === "session" && s.hasActiveWorktree ? changesFromWorkspace((await workspaceChanges(s.workspace, s.cwd)).files)
    : changesFromHistory(events, range);
  if (!files.length) throw new Error(range === "turn" ? "ما لقيت تغييرات في آخر دور تنراجع." : "ما فيه تغييرات في الجلسة تنراجع.");
  const { diff, omitted } = buildDiff(files);
  const goal = [...events].reverse().find((e): e is Extract<HistoryEvent, { type: "user-text" }> => e.type === "user-text")?.text;
  const author = ENGINES.find((e) => e.id === s.engine)?.label ?? s.engine;
  const prompt = reviewPrompt({ diff, omitted, scope: range, ...(goal ? { goal: goal.slice(0, 2000) } : {}), author, lang: lang === "en" ? "en" : "ar" });
  const run = { engine, scope: range as ReviewScope, startedAt: Date.now(), abort: new AbortController() };
  s.reviewRun = run;
  const log = scope(engineSource(engine), { sessionId: s.id, engine });
  s.log.info("بدأت مراجعة بمحرّك ثاني", { data: { engine, scope: range, files: files.length, diffChars: diff.length, omitted: omitted.length } });
  s.emitLive({ type: "session", session: s.info() });
  let text = "";
  let error: string | undefined;
  let cancelled = false;
  try {
    text = await runReview(adapter, { cwd: s.cwd, uploadsDir: s.uploadsDir, prompt, log, signal: run.abort.signal });
    if (!text) error = "المراجِع ما رجّع رد.";
  } catch (err) {
    cancelled = err instanceof ReviewCancelled;
    error = (err as Error).message;
  } finally {
    s.reviewRun = null;
  }
  s.log[error ? "warn" : "info"]("انتهت المراجعة", { data: { engine, ok: !error, cancelled, chars: text.length, ms: Date.now() - run.startedAt } });
  if (s.closed) return;
  s.publish({
    type: "review-result", sessionId: s.id, id: randomUUID(), engine, scope: run.scope, ok: !error, text, files: files.length,
    ...(error ? { error } : {}), ...(cancelled ? { cancelled: true as const } : {}), durationMs: Date.now() - run.startedAt,
  });
  s.emitLive({ type: "session", session: s.info() });
}

/** يلغي المراجعة الشغّالة (المحرّك المراجِع ينقفل) */
export function cancelReview(s: Session) {
  s.reviewRun?.abort.abort();
}

/** يوقف الفحوص: الأمر الحالي (وأبناءه) والباقي ما ينشغّل */
export function stopChecks(s: Session) {
  if (!s.checksRun) return;
  s.checksRun.stopped = true;
  s.checksRun.proc?.stop();
}

/** بعد دور ناجح: لو المستخدم مفعّل التشغيل التلقائي والدور غيّر ملفات، نشغّل الفحوص */
export function autoChecks(s: Session) {
  if (s.workspace.scratch || s.planning || !s.store) return;
  const saved = readChecks(s.memory.scope);
  if (!saved?.auto || !saved.commands.length) return;
  if (!turnChangedFiles(s.store.readEvents(s.id))) return;
  s.runChecks({ auto: true }).catch((err) => s.log.warn("تعذّر تشغيل الفحوص التلقائية", { err }));
}

/** لوحة التغييرات: كل ما تغيّر في النسخة مقارنة بنقطة البداية */
export async function changes(s: Session): Promise<ChangedFile[]> {
  if (s.workspace.mode !== "worktree") throw new Error("لوحة التغييرات متوفرة لجلسات النسخة المستقلة (worktree) فقط.");
  const blocked = s.unusable;
  if (blocked) throw new Error(blocked);
  return (await workspaceChanges(s.workspace, s.cwd)).files;
}

/** يثبّت الحزم داخل النسخة بالأمر اللي عرضناه للمستخدم؛ يرجع عند انتهاء التثبيت، والنتيجة تنحفظ في السجل */
export async function installPackages(s: Session): Promise<void> {
  if (s.installProc) throw new Error("تثبيت الحزم شغّال الحين.");
  s.guardWorkspaceOp();
  const plan = s.workspace.worktreePath ? detectInstall(s.workspace.worktreePath, s.cwd) : null;
  if (!plan) throw new Error("ما لقيت ملف lock في النسخة (pnpm-lock.yaml أو package-lock.json أو yarn.lock أو bun.lockb).");
  s.log.info("بدأ تثبيت الحزم بطلب المستخدم", { data: { command: plan.command, dir: plan.dir } });
  const started = Date.now();
  const proc = runProcess(plan.manager, plan.args, plan.absDir);
  s.installProc = proc;
  s.emitLive({ type: "session", session: s.info() });
  const r = await proc.done;
  s.installProc = null;
  const ok = r.kind === "done" && r.code === 0;
  const message =
    ok ? "اكتمل التثبيت بنجاح."
    : r.kind === "timeout" ? "تجاوز التثبيت المهلة (10 دقائق) فأوقفته."
    : r.kind === "stopped" ? "أُوقف التثبيت."
    : r.kind === "done" ? `فشل التثبيت (الكود ${r.code}).`
    : (r.message ?? "تعذّر تشغيل التثبيت.");
  s.log[ok ? "info" : "warn"]("انتهى تثبيت الحزم", { data: { command: plan.command, result: r.kind, code: r.code, ms: Date.now() - started } });
  s.publish({ type: "install-result", sessionId: s.id, command: plan.command, ok, ...(r.code !== undefined ? { code: r.code } : {}), output: r.output, message });
  s.emitLive({ type: "session", session: s.info() });
}

/** يوقف التثبيت الشغّال (العملية وأبناءها) */
export function stopInstall(s: Session) {
  s.installProc?.stop();
}
