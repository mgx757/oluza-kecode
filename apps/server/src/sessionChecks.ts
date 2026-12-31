import { randomUUID } from "node:crypto";
import {
  PLAN_READ_ONLY,
  type CheckRun,
  type ReviewScope,
  type ChangedFile,
  type Engine,
  type PendingPlan,
} from "@seework/shared";
import { detectInstall, detectRebuild, INSTALL_TIMEOUT_MS, runProcess, type InstallPlan, type RunningProc } from "./install.js";
import { clearProblem, noteOutput } from "./problems.js";
import { trustRoot } from "./projectTrust.js";
import { linkShared, protectOriginalPackages, unlinkPackages, type SharedInstall } from "./packages.js";
import { cancelDelegation, checkCanDelegate, runDelegation } from "./delegation.js";
import { EXECUTE_PLAN_PREFIX } from "./handoff.js";
import { boardOf } from "./taskBoards.js";
import { readTasks } from "./tasks.js";
import {
  CHECK_ARG,
  ChecksError,
  parseCheck,
  readChecks,
  suggestChecks,
  turnChangedFiles,
} from "./checks.js";
import { acceptCheckFiles, autoChecksBlocked, noteCheckFiles } from "./checkGuard.js";
import { workspaceChanges } from "./workspace.js";
import type { EngineAdapter } from "./engines/types.js";
import { endFix, fixAfterChecks, fixChangedNothing } from "./sessionFix.js";
import type { GhRunner } from "./pr.js";
import { recordChecks } from "./engineStats.js";
import type { Session } from "./session.js";
import { normalizeModel } from "./sessionSupport.js";

/** إعداد فحوص مشروع الجلسة: المحفوظ، أو المقترح من ملفات المشروع لو ما فيه إعداد */
export function checksConfig(s: Session): { commands: string[]; auto: boolean; fix?: boolean; configured: boolean; suggested: string[] } {
  const saved = readChecks(s.memory.scope);
  return { commands: saved?.commands ?? [], auto: saved?.auto ?? false, ...(saved?.fix ? { fix: true } : {}), configured: !!saved, suggested: suggestChecks(s.cwd) };
}

/**
 * «شغّل الفحوص»: أوامر المشروع بالترتيب في مجلد الجلسة، كل أمر بدون shell وبمهلة. النتيجة بطاقة في السجل
 * (نجاح/فشل كل أمر وآخر جزء من مخرجاته). ما فيه إعداد = الأوامر المقترحة اللي يشوفها المستخدم جنب الزر.
 * auto = بعد دور غيّر ملفات والمستخدم مفعّل التشغيل التلقائي.
 * agent = الوكيل نفسه طلبها (أداة run_checks) أثناء دوره، فالجلسة مشغولة بطبيعتها؛ commands = الأوامر اللي وافق عليها
 * (المقترحة تمر على بطاقة قبل). ترجع النتائج (null = انقفلت الجلسة).
 */
export async function runChecks(s: Session, opts: { auto?: boolean; agent?: { commands: string[] } } = {}): Promise<{ ok: boolean; results: CheckRun[]; durationMs: number; stopped: boolean } | null> {
  if (s.checksRun) throw new Error("الفحوص قيد التشغيل الآن.");
  if (s.workspace.scratch) throw new Error("الفحوص للمشاريع، وليست للمحادثات السريعة.");
  if (s.planning || s.changingMode) throw new Error(PLAN_READ_ONLY);
  if (s.busy && !opts.agent) throw new Error("الجلسة تعمل الآن. انتظر نهاية الدور أو أوقفه، ثم شغّل الفحوص.");
  if (s.workspaceOp) throw new Error("توجد عملية قيد التشغيل على النسخة؛ انتظر حتى تنتهي.");
  if (s.installProc) throw new Error("تثبيت الحزم قيد التشغيل الآن؛ انتظره أو أوقفه.");
  const blocked = s.unusable;
  if (blocked) throw new Error(blocked);
  const config = s.checksConfig();
  const commands = opts.agent?.commands ?? (config.configured ? config.commands : config.suggested);
  if (!commands.length) throw new Error("لا توجد أوامر فحص لهذا المشروع. أضفها من «إعداد الفحوص» (مثل pnpm test).");
  let argvs: string[][];
  try {
    argvs = commands.map(parseCheck);
  } catch (err) {
    if (err instanceof ChecksError) throw new Error(err.message);
    throw err;
  }
  protectOriginalPackages(s, commands.join("\n"));
  const started = Date.now();
  const run = { proc: null as RunningProc | null, current: commands[0]!, index: 0, total: commands.length, stopped: false };
  s.checksRun = run;
  s.log.info(opts.agent ? "بدأت الفحوص بطلب الوكيل" : opts.auto ? "بدأت الفحوص تلقائياً بعد الدور" : "بدأت الفحوص بطلب المستخدم", { data: { commands: commands.length } });
  s.emitLive({ type: "session", session: s.info() });
  const results: CheckRun[] = [];
  try {
    const blockedAuto = opts.auto ? await autoChecksBlocked(s) : null;
    if (blockedAuto) {
      s.checksRun = null;
      if (s.closed) return null;
      s.log.info("لم تعمل الفحوص التلقائية: تغيّر تعريفها منذ آخر موافقة");
      s.publish({ type: "notice", sessionId: s.id, text: blockedAuto });
      endFix(s);
      s.emitLive({ type: "session", session: s.info() });
      return null;
    }
    // ضغطة المستخدم نفسها موافقة على الفحوص بتعريفها الحالي
    if (!opts.auto && !opts.agent) await acceptCheckFiles(s);
    for (const [i, argv] of argvs.entries()) {
      const command = commands[i]!;
      if (run.stopped || s.closed) {
        results.push({ command, ok: false, output: "", message: "لم يُشغَّل: أُوقفت الفحوص." });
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
        : r.kind === "timeout" ? "تجاوز المهلة (10 دقائق) فأُوقف."
        : r.kind === "stopped" ? "أُوقف."
        : r.kind === "done" ? undefined
        : (r.message ?? "تعذّر التشغيل.");
      results.push({ command, ok, ...(r.code !== undefined && r.kind === "done" ? { code: r.code } : {}), output: r.output, ...(message ? { message } : {}) });
      if (!ok) noteOutput(s, r.output);
    }
  } finally {
    s.checksRun = null;
  }
  const ok = results.every((r) => r.ok);
  s.log[ok ? "info" : "warn"]("انتهت الفحوص", { data: { ok, failed: results.filter((r) => !r.ok).length, ms: Date.now() - started } });
  if (s.closed) return null;
  if (!opts.agent && !run.stopped) recordChecks(s, results, ok);
  const durationMs = Date.now() - started;
  s.lastChecks = { ok, failed: results.filter((r) => !r.ok).length, total: results.length, at: Date.now() };
  s.saveMeta();
  s.publish({ type: "checks-result", sessionId: s.id, id: randomUUID(), ok, results, ...(opts.auto ? { auto: true as const } : {}), ...(opts.agent ? { agent: true as const } : {}), durationMs });
  s.emitLive({ type: "session", session: s.info() });
  return { ok, results, durationMs, stopped: run.stopped };
}

/**
 * «راجع بمحرّك ثاني»: صار تفويض review (للقراءة فقط دائماً). adapter = محوّل جديد للمحرّك المراجِع.
 * النتيجة delegation-result في السجل، وبطاقات review-result القديمة تبقى تنعرض
 */
export function review(s: Session, engine: Engine, adapter: EngineAdapter, range: unknown, lang: unknown = "ar"): Promise<void> {
  if (range !== "turn" && range !== "session") return Promise.reject(new Error("نطاق المراجعة غير معروف."));
  return delegate(s, engine, adapter, { mode: "review", scope: range, lang });
}

/** يلغي المراجعة الشغّالة (تفويض review) */
export function cancelReview(s: Session) {
  if (s.delegationRun?.mode === "review") cancelDelegation(s);
}

/**
 * تفويض من الواجهة: execute ينفّذ task أو الخطة المعتمدة (planId، والجلسة تطلع من وضع التخطيط مثل «نفّذ»)،
 * review يراجع التغييرات. يرجع لما يخلص التفويض؛ الرفض قبل البداية يرمي
 */
export async function delegate(s: Session, engine: Engine, adapter: EngineAdapter, opts: { mode: unknown; task?: unknown; planId?: unknown; scope?: unknown; model?: unknown; lang?: unknown; pr?: { url: string; gh: GhRunner } }): Promise<void> {
  const mode = opts.mode;
  const lang = opts.lang === "en" ? "en" : "ar";
  let model: string | undefined;
  const close = () => Promise.resolve(adapter.close()).catch(() => {});
  try {
    if (mode !== "execute" && mode !== "review") throw new Error("نوع التفويض غير معروف.");
    if (opts.scope !== undefined && opts.scope !== "turn" && opts.scope !== "session") throw new Error("نطاق المراجعة غير معروف.");
    if (opts.task !== undefined && typeof opts.task !== "string") throw new Error("نص المهمة غير صالح.");
    model = normalizeModel(opts.model);
    checkCanDelegate(s, engine, false, !!opts.pr);
  } catch (err) {
    await close();
    throw err;
  }
  const scope = opts.scope as ReviewScope | undefined;
  let task = typeof opts.task === "string" ? opts.task.trim() : "";
  // «نفّذها بـ…» من بطاقة الخطة: الجلسة تطلع من التخطيط والخطة تصير مهمة الوكيل الفرعي
  let plan: PendingPlan | undefined;
  if (mode === "execute" && opts.planId !== undefined) {
    try {
      plan = s.requirePlan(opts.planId);
      if (!s.adapter.setPlanMode) throw new Error("المحرّك لا يدعم تنفيذ الخطة.");
      s.changingMode = true;
      await s.adapter.setPlanMode(false);
      s.planning = false;
      s.pendingPlan = undefined;
      s.publishMode();
    } catch (err) {
      await close();
      throw err;
    } finally {
      s.changingMode = false;
    }
    task = `${EXECUTE_PLAN_PREFIX}\n\n${plan.text}`;
  }
  try {
    // الوكيل الفرعي ممكن يغيّر الملفات قبل أول رسالة في الجلسة
    if (!s.checksSeen) await noteCheckFiles(s);
    await runDelegation(s, { engine, mode, task, source: "ui", adapter, lang, ...(scope ? { scope } : {}), ...(model ? { model } : {}), ...(opts.pr ? { pr: opts.pr } : {}) });
  } catch (err) {
    // ما بدأ التفويض: الخطة ترجع مثل ما كانت
    if (plan && !s.closed && s.adapter.setPlanMode) {
      s.changingMode = true;
      try {
        await s.adapter.setPlanMode(true);
        s.planning = true;
        s.pendingPlan = plan;
        s.publishMode();
      } finally {
        s.changingMode = false;
      }
    }
    throw err;
  }
}

/** يوقف الفحوص: الأمر الحالي (وأبناءه) والباقي ما ينشغّل */
export function stopChecks(s: Session) {
  if (!s.checksRun) return;
  s.checksRun.stopped = true;
  s.checksRun.proc?.stop();
}

/**
 * بعد دور ناجح: لو المستخدم مفعّل التشغيل التلقائي والدور غيّر ملفات، نشغّل الفحوص.
 * محاولة متوازية لمهمة (المهمة فيها أكثر من محاولة) تنفحص دائماً لو للمشروع أوامر محفوظة: النتيجة تنعرض في المقارنة
 */
export function autoChecks(s: Session) {
  // أي خروج بدون فحص ينهي الإصلاح التلقائي لو كان شغّال (مثلاً المستخدم أطفأ الفحص وسط المحاولة)
  if (s.workspace.scratch || s.planning || !s.store) return endFix(s);
  const saved = readChecks(s.memory.scope);
  if (!saved?.commands.length) return endFix(s);
  if (!saved.auto && !isParallelAttempt(s)) return endFix(s);
  if (!turnChangedFiles(s.store.readEvents(s.id))) return fixChangedNothing(s);
  // تثبيت الحزم شغّال: الفحوص تحتاجه، فتنتظره
  (s.installProc ? s.installProc.done.then(() => s.runChecks({ auto: true })) : s.runChecks({ auto: true }))
    .then((r) => fixAfterChecks(s, saved, r))
    .catch((err) => {
      s.log.warn("تعذّر تشغيل الفحوص التلقائية", { err });
      endFix(s);
    });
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
  if (s.installProc) throw new Error("تثبيت الحزم قيد التشغيل الآن.");
  // مسموح والوكيل شغّال: ينتظر الحزم أصلاً، والتثبيت يكتب في node_modules بس
  s.guardWorkspaceOp({ whileBusy: true });
  const plan = s.workspace.worktreePath ? detectInstall(s.workspace.worktreePath, s.cwd) : null;
  if (!plan) throw new Error("لم أجد ملف lock في النسخة (pnpm-lock.yaml أو package-lock.json أو yarn.lock أو bun.lockb).");
  s.log.info("بدأ تثبيت الحزم بطلب المستخدم", { data: { command: plan.command, dir: plan.dir } });
  // التثبيت فوق الرابط يكتب في المشروع الأصلي
  unlinkPackages(s);
  await runPackages(s, plan, plan.command, plan.args, "اكتمل التثبيت بنجاح.");
}

/** تثبيت شغّال في مشروع أصلي: محادثة ثانية تطلبه تنتظر نفسه بدل ما يشتغلون اثنين على نفس المجلد */
const sharedRuns = new Map<string, RunningProc>();

/** يثبّت الحزم في المشروع الأصلي مرة وحدة، ثم يربط النسخة بها */
export async function installShared(s: Session, plan: InstallPlan, shared: SharedInstall): Promise<void> {
  if (s.installProc) throw new Error("تثبيت الحزم قيد التشغيل الآن.");
  s.guardWorkspaceOp({ whileBusy: true });
  let proc = sharedRuns.get(shared.dir);
  if (!proc) {
    s.log.info("بدأ تثبيت الحزم في المشروع الأصلي", { data: { command: shared.command } });
    const mine = runProcess(plan.manager, shared.args, shared.dir);
    proc = mine;
    sharedRuns.set(shared.dir, mine);
    void mine.done.finally(() => sharedRuns.delete(shared.dir));
  }
  await runPackages(s, plan, shared.command, shared.args, "", {
    proc,
    after: async () => ((await linkShared(s, plan)) ? "ثُبّتت الحزم في مشروعك الأصلي مرة واحدة، وارتبطت بها المحادثة." : "ثُبّتت الحزم في مشروعك الأصلي، لكن المحادثة لم ترتبط بها. ثبّتها في النسخة."),
  });
}

/** زر «أعد بناء المكتبات»: لأي جلسة لها ملف lock، بنفس قواعد التثبيت */
export async function rebuildPackages(s: Session): Promise<void> {
  if (s.planning || s.changingMode) throw new Error(PLAN_READ_ONLY);
  const blocked = s.unusable ?? s.workspaceOpBlock;
  if (blocked) throw new Error(blocked);
  if (s.installProc) throw new Error("تثبيت الحزم قيد التشغيل الآن.");
  const root = s.workspace.worktreePath ?? trustRoot(s.cwd);
  const plan = detectInstall(root, s.cwd);
  if (!plan) throw new Error("لم أجد ملف lock في المشروع، فأمر إعادة البناء غير معروف.");
  const { command, args } = detectRebuild(root, plan);
  s.log.info("بدأت إعادة بناء المكتبات بطلب المستخدم", { data: { command, dir: plan.dir } });
  await runPackages(s, plan, command, args, "أُعيد بناء المكتبات.");
}

async function runPackages(s: Session, plan: InstallPlan, command: string, args: readonly string[], done: string, shared?: { proc: RunningProc; after: () => Promise<string> }): Promise<void> {
  const started = Date.now();
  const proc = shared?.proc ?? runProcess(plan.manager, args, plan.absDir);
  s.installProc = proc;
  s.emitLive({ type: "session", session: s.info() });
  const r = await proc.done;
  s.installProc = null;
  const ok = r.kind === "done" && r.code === 0;
  // الجلسة ممكن تنقفل وهي تنتظر
  const success = ok && shared && !s.closed ? await shared.after() : done;
  const message =
    ok ? success
    : r.kind === "timeout" ? "تجاوز التثبيت المهلة (10 دقائق) فأُوقف."
    : r.kind === "stopped" ? "أُوقف التثبيت."
    : r.kind === "done" ? `فشل التثبيت (الرمز ${r.code}).`
    : (r.message ?? "تعذّر تشغيل التثبيت.");
  s.log[ok ? "info" : "warn"]("انتهى تثبيت الحزم", { data: { command, result: r.kind, code: r.code, ms: Date.now() - started } });
  s.publish({ type: "install-result", sessionId: s.id, command, ok, ...(r.code !== undefined ? { code: r.code } : {}), output: r.output, message });
  if (ok && s.problem?.kind === "native") clearProblem(s);
  s.emitLive({ type: "session", session: s.info() });
  if (!ok) noteOutput(s, r.output);
  // رسائل انتظرت التثبيت
  s.drainQueue();
}

/** يوقف التثبيت الشغّال (العملية وأبناءها) */
export function stopInstall(s: Session) {
  s.installProc?.stop();
}

/** الجلسة محاولة من محاولات مهمة فيها أكثر من محاولة وحدة */
export function isParallelAttempt(s: Session): boolean {
  return readTasks(boardOf(s).scope).some((t) => (t.attempts?.length ?? 0) > 1 && t.attempts!.includes(s.id));
}
