import { archMap } from "./archMap.js";
import { deleteLink, linksOf, saveLink } from "./projectLinks.js";
import { projectRows } from "./seeworkProjectTools.js";
import { deleteRule, publicRules, saveRule } from "./automations.js";
import { ignoreFinding, runSafetyScan, safetyState, setOsv } from "./safety.js";
import { existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ENGINES, MAX_TASK_ATTEMPTS, engineCaps, toApprovalMode, isMerged, type Attachment, type ClientCommand, type MemoryEntry, type ProjectTask, type WorkspaceInfo } from "@seework/shared";
import { chatReport } from "./chatReport.js";
import { scratchDir } from "./datadir.js";
import { clip, scope } from "./log.js";
import { checkNodeVersion } from "./nodeInfo.js";
import { dismissProblem, fixProblem } from "./problems.js";
import { applyPackagesChoice, dismissPackages, linkPackages, planShared, relinkPackages } from "./packages.js";
import { sendAfterPackages } from "./sessionTurns.js";
import { reopenMerged } from "./sessionWorkspace.js";
import { describeCopy, ProjectConfigError, readProjectConfig, writeProjectConfig } from "./projects.js";
import { readTrust, trustRoot, writeTrust } from "./projectTrust.js";
import { MemoryError, addMemory, deleteMemory, generalMemory, readMemory, updateMemory, memoryScope } from "./projectMemory.js";
import { resolveMemoryProposal } from "./seeworkTools.js";
import { acceptCheckFiles } from "./checkGuard.js";
import { ChecksError, writeChecks } from "./checks.js";
import { PrError, PrNeedsReview } from "./pr.js";
import { gitFiles, gitOverview, gitPulls, GitViewError } from "./gitView.js";
import { sessionFiles } from "./fileList.js";
import { addIssues, closesLine, listIssues } from "./issues.js";
import { commentPr, parsePrUrl } from "./prReview.js";
import { setPrAutoFix } from "./prAutoFix.js";
import { fixPrBlock, fixPrPrompt, prFailures } from "./prFailure.js";
import { deleteSchedule, publicSchedules, saveSchedule } from "./schedules.js";
import { boardAnchor, boardAt, boardOf, generalBoard, isGeneral } from "./taskBoards.js";
import { cancelTeamPlan, planTeam, startTeam, teamPlanEvent } from "./team.js";
import { linkTask, TasksError, addTasks, deleteTask, readTasks, setTaskLimits, splitPlan, taskPrompt, taskSessions, updateTask } from "./tasks.js";
import { moveSession } from "./sessionMove.js";
import { sessionMerged, taskFinished } from "./taskChain.js";
import { suggestMergeNotes } from "./mergeNotes.js";
import { writeSummary } from "./sessionSummary.js";
import { judgeAttempts } from "./judge.js";
import { requireSafeEndpoint } from "./serverEngineChecks.js";
import { normalizeModel, Session } from "./session.js";
import { locateRepo } from "./snapshot.js";
import { aggregateTurns, readTurnLogs } from "./usage.js";
import { MergeConflict, MergeNeedsReview, MergeRefused, createWorktree, inspectFolder, type MergeReviewReply } from "./workspace.js";
import type { ServerCtx, Reply } from "./serverContext.js";
import { mcpChoices, notifyTrust, sameRoot } from "./serverProject.js";
import { openFolder } from "./openFolder.js";
import { countUnmerged } from "./sessionUnmerged.js";
import { readMediaChunk } from "./sessionMedia.js";

const log = scope("server");

/** اسم مستخدم النظام (os.userInfo يرمي خطأ في بعض البيئات، فنتجاوزه) */
/** رد بطاقة مراجعة الدمج من الواجهة؛ أي شكل ثاني = بدون رد (الدمج يفحص من جديد) */
function reviewReply(v: unknown): MergeReviewReply | undefined {
  if (!v || typeof v !== "object") return undefined;
  const { action, fingerprint } = v as { action?: unknown; fingerprint?: unknown };
  if ((action !== "exclude" && action !== "asis") || typeof fingerprint !== "string" || !/^[0-9a-f]{1,64}$/.test(fingerprint)) return undefined;
  return { action, fingerprint };
}

/** أول رسالة في start-session: شكلها صحيح وما تجتمع مع مهمة؛ undefined = ما فيه رسالة */
export function firstPrompt(cmd: Extract<ClientCommand, { type: "start-session" }>): { text: string; attachments: Attachment[] } | undefined {
  if (cmd.prompt === undefined) return undefined;
  const p = cmd.prompt as unknown;
  if (!p || typeof p !== "object") throw new Error("الرسالة الأولى غير صالحة.");
  const { text, attachments } = p as { text?: unknown; attachments?: unknown };
  if (typeof text !== "string") throw new Error("الرسالة الأولى غير صالحة.");
  if (attachments !== undefined && !Array.isArray(attachments)) throw new Error("مرفقات الرسالة الأولى غير صالحة.");
  if (cmd.task) throw new Error("تبدأ جلسة المهمة برسالة المهمة، فلا تقبل رسالة أولى أخرى.");
  // رسالة فاضية بدون مرفقات: نرفضها هنا حتى ما تبقى جلسة فاضية
  if (!text.trim() && !attachments?.length) throw new Error("الرسالة فارغة.");
  return { text, attachments: (attachments ?? []) as Attachment[] };
}

/** «ابدأ جلسة»: يتحقق من المحرّك والمجلد والثقة وينشئ الجلسة (ونسختها) */
export async function handleStartSession(ctx: Pick<ServerCtx, "sessions" | "broadcast" | "store" | "auth" | "createAdapter" | "sessionEmit" | "addSession" | "siblings" | "projectOpts" | "engines">, cmd: Extract<ClientCommand, { type: "start-session" }>, reply?: Reply, taskContext?: string) {
  const { sessions, broadcast, store, auth, createAdapter, sessionEmit, addSession, siblings, projectOpts, engines } = ctx;
  if (cmd.type === "start-session") {
    const engine = cmd.engine ?? "claude-code";
    const info = await engines.checkEngineReady(engine);
    // مهمة من لوحة «عام» ما لها مشروع: جلستها محادثة سريعة
    const board = cmd.task ? boardAt(cmd.cwd) : null;
    const scratch = cmd.scratch === true || (!!board && isGeneral(board));
    // المحادثة السريعة: مجلد فاضي خاص بها داخل مجلد البيانات (ما نلمس أي مشروع)
    const scratchId = scratch ? randomUUID() : null;
    const dir = scratchId ? path.join(scratchDir(), scratchId.slice(0, 8)) : path.resolve(cmd.cwd);
    if (scratchId) mkdirSync(dir, { recursive: true });
    if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`المجلد غير موجود: ${dir}`);
    await requireSafeEndpoint(auth, engine, dir);
    if (cmd.isolation !== undefined && cmd.isolation !== "worktree" && cmd.isolation !== "direct") throw new Error("نوع العزل غير معروف.");
    // جلسة لمهمة من لوحة المشروع: المهمة لازم تكون موجودة في لوحة هذا المجلد
    const taskScope = board && (!scratch || isGeneral(board)) ? board.scope : null;
    const task = taskScope ? readTasks(taskScope).find((t) => t.id === cmd.task?.id) : undefined;
    if (cmd.task && !task) throw new Error("المهمة غير موجودة في لوحة هذا المشروع.");
    // محاولة متوازية: الحد قبل ما تنشأ النسخة (المحاولات المحذوفة ما تنحسب)
    const attempt = !!task && cmd.task?.attempt === true;
    if (attempt && taskSessions(task!).filter((x) => sessions.has(x)).length >= MAX_TASK_ATTEMPTS) throw new Error(`أقصى ${MAX_TASK_ATTEMPTS} محاولات للمهمة الواحدة.`);
    if (cmd.approvalMode !== undefined && !toApprovalMode(cmd.approvalMode)) throw new Error("وضع الموافقات غير معروف.");
    if (cmd.planMode !== undefined && typeof cmd.planMode !== "boolean") throw new Error("وضع التخطيط غير معروف.");
    // أول رسالة: نتحقق من شكلها قبل ما تنشأ الجلسة (محتواها يتحقق منه الإرسال نفسه، مثل أي رسالة)
    const first = firstPrompt(cmd);
    // النموذج: نتحقق منه قبل النسخة، ومحرّك ما يدعم اختيار النموذج يتجاهله
    const model = info?.models ? normalizeModel(cmd.model) : undefined;
    // createAdapter يرمي خطأ عربي واضح إذا المحرّك غير معروف أو غير مدعوم؛ نبنيه قبل النسخة حتى ما تبقى نسخة يتيمة
    const adapter = createAdapter(engine);
    // قرار نافذة الثقة: ينحفظ قبل الجلسة (البصمات من .mcp.json في المجلد اللي اختاره المستخدم)
    const trustKind = engineCaps(engine).trust;
    if (!scratch && cmd.trust !== undefined && trustKind && (engine === "claude-code" || engine === "opencode")) {
      const decision = cmd.trust?.decision;
      if (decision !== "trusted" && decision !== "untrusted") throw new Error("قرار الثقة غير معروف.");
      const root = trustRoot(dir);
      if (trustKind === "project" && (typeof cmd.trust.root !== "string" || !sameRoot(root, cmd.trust.root)))
        throw new Error("قرار ثقة OpenCode لا يطابق مجلد المشروع. افتح نافذة بدء الجلسة من جديد.");
      const before = readTrust(root, engine)?.decision ?? null;
      writeTrust(root, decision, trustKind === "claude" ? mcpChoices(cmd.trust.mcp) : {}, dir, engine, trustKind === "claude" ? mcpChoices(cmd.trust.hooks) : {});
      if (before !== decision) notifyTrust(sessions, root, engine);
    }
    const problem = await engines.currentGitProblem();
    const folder = await inspectFolder(dir, problem);
    // الافتراضي: نسخة مستقلة لو المجلد مستودع git
    const isolation = scratch ? "direct" : (cmd.isolation ?? (folder.git ? "worktree" : "direct"));
    if (isolation === "worktree" && !folder.git) throw new Error(`لا يمكن إنشاء نسخة مستقلة لهذا المجلد: ${folder.reason ?? "المجلد ليس مستودع git."}`);
    const id = scratchId ?? randomUUID();
    let cwd = dir;
    let workspace: WorkspaceInfo;
    let notice: string | undefined;
    if (isolation === "worktree") {
      // وافق المستخدم في نافذة البدء على نسخ ملفات (مثل .env) وهذا المشروع ما له إعداد: نحفظها كإعداد قبل إنشاء النسخة.
      // الأنماط المرفوضة ترمي هنا قبل ما تنشأ أي نسخة. مشروع له إعداد قبل ما نغيّره من هنا (التعديل من set-project-config)
      if (Array.isArray(cmd.copyFiles) && cmd.copyFiles.length) {
        const loc = await locateRepo(dir);
        if (loc && !readProjectConfig(loc.top)) writeProjectConfig(loc.top, cmd.copyFiles);
      }
      const created = await createWorktree(dir, id.slice(0, 8));
      cwd = created.cwd;
      workspace = created.workspace;
      notice = describeCopy(created.copy) ?? undefined;
      log.info("أُنشئت نسخة للجلسة", { sessionId: id, data: { branch: workspace.branch, worktree: workspace.worktreePath, base: workspace.baseCommit?.slice(0, 12) } });
    } else {
      // العمل المباشر: لقطات الأوامر والتراجع تشتغل لو المجلد داخل مستودع git (حتى بدون commit)
      workspace = scratch
        ? { mode: "direct", originalDir: dir, git: false, scratch: true, ...(cmd.assistant === true ? { assistant: true as const } : {}) }
        : { mode: "direct", originalDir: dir, git: !problem && !!(await locateRepo(dir).catch(() => null)) };
    }
    const s = new Session(cwd, sessionEmit, engine, adapter, { store, id, workspace, notice, model, approvalMode: cmd.approvalMode, effort: cmd.effort, planMode: cmd.planMode, siblings, ...projectOpts(engine) });
    // محاولة ثانية يبدأها المستخدم من اللوحة مو من الموعد، فما يحذفها التنظيف
    if (task?.schedule && !attempt) s.schedule = { id: task.schedule };
    addSession(s);
    // حزم النسخة قبل ما تظهر الجلسة، فما تطلع بطاقة «الحزم ناقصة» ثم تختفي
    if (isolation === "worktree") await applyPackagesChoice(s);
    broadcast({ type: "session", session: s.info() });
    // تعليمات الوكيل تنبني مع أول رسالة، فننتظر الفحص شوي بس
    if (!scratch) await Promise.race([checkNodeVersion(s), new Promise((r) => setTimeout(r, 1500))]);
    if (task && taskScope) {
      const tasks = updateTask(taskScope, board!.dir, task.id, attempt ? { attempt: s.id, live: (x) => sessions.has(x) } : { sessionId: s.id });
      log.info(attempt ? "بدأت محاولة متوازية لمهمة من لوحة المشروع" : "بدأت جلسة لمهمة من لوحة المشروع", { sessionId: s.id, data: { task: task.id.slice(0, 8), engine } });
      broadcast({ type: "tasks", sessionId: s.id, scope: taskScope, dir: board!.dir, tasks });
      const prompt = taskPrompt(task, cmd.task?.lang === "en" ? "en" : "ar");
      await sendAfterPackages(s, taskContext ? `${prompt}\n\n${taskContext}` : prompt);
    }
    if (first) {
      await sendAfterPackages(s, first.text, first.attachments);
      log.info("بدأت جلسة برسالتها الأولى", { sessionId: s.id, data: { attachments: first.attachments.length } });
      if (typeof cmd.clientId === "string") reply?.({ type: "prompt-ack", sessionId: s.id, clientId: cmd.clientId });
    }
    return s.id;
  }
}

/** يحذف الجلسة ونسختها ويبلّغ الواجهات. يرجّع عدد الملفات اللي ما اندمجت لو تحتاج تأكيد (وما ينحذف شي)، وإلا 0 */
export async function removeSession(ctx: ServerCtx, s: Session, confirmFiles?: number): Promise<number> {
  const r = await s.delete(confirmFiles);
  if ("needConfirm" in r) return r.needConfirm;
  ctx.sessions.delete(s.id);
  ctx.broadcast({ type: "session-deleted", sessionId: s.id });
  ctx.refreshSharers(s.info().workspace.worktreePath);
  return 0;
}

/** أوامر جلسة موجودة (cmd.sessionId): تُوجَّه للجلسة نفسها */
export type SessionCommand = Extract<ClientCommand, { sessionId: string }>;

export async function handleSessionCommand(ctx: ServerCtx, cmd: SessionCommand, reply: Reply) {
  const { sessions, broadcast, store, auth, createAdapter, sessionEmit, addSession, refreshSharers, siblings, projectOpts, gh, engines } = ctx;
  const s = sessions.get(cmd.sessionId);
  if (!s) throw new Error("الجلسة غير موجودة");
  // المستخدم كتب في محادثة مجدولة: ما يحذفها التنظيف
  if ((cmd.type === "prompt" || cmd.type === "answer") && s.schedule && !s.schedule.replied) {
    s.schedule = { ...s.schedule, replied: true };
    s.saveMeta();
  }
  switch (cmd.type) {
    case "switch-engine": {
      if (cmd.engine === s.engine) return;
      const info = await engines.checkEngineReady(cmd.engine);
      if (!info?.available) throw new Error("المحرّك غير متاح.");
      await requireSafeEndpoint(auth, cmd.engine, s.cwd);
      return s.switchEngine(cmd.engine, createAdapter(cmd.engine), cmd.model, projectOpts(cmd.engine), cmd.effort);
    }
    case "prompt": {
      // steer: «وجّه الحين»؛ لو ما وصلت للدور ترجع للانتظار والتأكيد يقول queued
      if (cmd.later === true) {
        await s.queueWithFiles(cmd.text, cmd.attachments);
        if (typeof cmd.clientId === "string") reply({ type: "prompt-ack", sessionId: s.id, clientId: cmd.clientId, queued: true });
        return;
      }
      if (cmd.steer !== true) {
        await reopenMerged(s);
        await relinkPackages(s);
      }
      const queued = cmd.steer === true && (await s.steer(cmd.text, cmd.attachments)) === "queued";
      if (cmd.steer !== true) await s.send(cmd.text, cmd.attachments);
      // للمرسل فقط: الواجهة ما تمسح النص إلا بعد هذا التأكيد
      if (typeof cmd.clientId === "string") reply({ type: "prompt-ack", sessionId: s.id, clientId: cmd.clientId, ...(queued ? { queued: true as const } : {}) });
      return;
    }
    case "approve":
      return s.approve(cmd.id);
    case "reject":
      return s.reject(cmd.id, cmd.reason);
    case "answer":
      return s.answer(cmd.id, cmd.answers, cmd.attachments);
    case "set-model":
      return s.setModel(cmd.model);
    case "get-models":
      return s.loadModels();
    case "get-effort-options":
      await s.loadEffortOptions();
      if (sessions.get(s.id) === s) reply({ type: "session", session: s.info() });
      return;
    case "set-effort":
      return s.setEffort(cmd.effort);
    case "set-approval-mode":
      return s.setApprovalMode(cmd.mode);
    case "set-plan-mode":
      return s.setPlanMode(cmd.enabled);
    case "edit-plan":
      return s.editPlan(cmd.planId, cmd.text);
    case "cancel-plan":
      return s.cancelPlan(cmd.planId);
    case "execute-plan":
      return s.executePlan(cmd.planId, cmd.model);
    case "get-commands":
      try {
        return reply({ type: "commands", sessionId: s.id, commands: await s.loadCommands() });
      } catch (err) {
        log.warn("تعذّر جلب أوامر المحرّك", { sessionId: s.id, err });
        return reply({ type: "commands", sessionId: s.id, commands: s.cachedCommands, error: (err as Error).message });
      }
    case "export-session": {
      const kind = cmd.kind === "full" ? "full" : "summary";
      const lang = cmd.lang === "en" ? "en" : "ar";
      return reply({ type: "session-report", sessionId: s.id, kind, lang, ...chatReport(s, kind, lang, s.hasActiveWorktree ? await s.changes().catch(() => []) : []) });
    }
    case "get-usage": {
      // اليوم والأسبوع من سجلات كل الجلسات الموجودة (فورية)، وحدود الخطة بعدها لأن المحرّك قد يتأخر في ردها
      const { today, week } = aggregateTurns((await readTurnLogs([...sessions.values()])).map((x) => x.turns));
      reply({ type: "usage-report", sessionId: s.id, today, week });
      try {
        const plan = await s.planUsage();
        if (plan) reply({ type: "usage-report", sessionId: s.id, today, week, plan });
      } catch (err) {
        log.warn("تعذّر جلب حدود الخطة", { sessionId: s.id, err });
        reply({ type: "usage-report", sessionId: s.id, today, week, planError: (err as Error).message });
      }
      return;
    }
    case "clear-session": {
      // /clear: جلسة جديدة بنفس المجلد، وبنفس النسخة (worktree) لو الجلسة نسخة مستقلة؛ القديمة تبقى
      const workspace = s.workspaceForClear();
      const adapter = createAdapter(s.engine);
      const fresh = new Session(s.cwd, sessionEmit, s.engine, adapter, { store, workspace, model: s.currentModel, effort: s.currentEffort, approvalMode: s.currentApprovalMode, planMode: s.planMode, siblings, ...projectOpts(s.engine), notice: "جلسة جديدة بدأت بـ /clear في المجلد نفسه" + (workspace.mode === "worktree" ? " والنسخة نفسها (الجلسة القديمة باقية في القائمة)." : ".") });
      addSession(fresh);
      broadcast({ type: "session", session: fresh.info() });
      refreshSharers(workspace.worktreePath);
      return;
    }
    case "interrupt":
      return void s.interrupt();
    case "restart-engine":
      return s.restartEngine();
    case "load-history":
      // للطالب فقط: السجل ممكن يكون كبير وما يحتاجه إلا النافذة اللي فتحت الجلسة
      reply({ type: "history", sessionId: s.id, events: s.history(), lastSeq: s.lastSeq });
      // المستخدم ممكن عدّل أو حذف في النسخة بنفسه من آخر دور
      return void countUnmerged(s);
    case "open-folder":
      if (cmd.project) {
        if (s.workspace.scratch) throw new Error("هذه المحادثة بدون مشروع.");
        return openFolder(s.workspace.originalDir ?? s.cwd);
      }
      if (!s.hasActiveWorktree) throw new Error("ليست للجلسة نسخة.");
      return openFolder(s.workspace.worktreePath!);
    case "get-changes":
      try {
        return reply({ type: "workspace-changes", sessionId: s.id, files: await s.changes() });
      } catch (err) {
        log.warn("تعذّر حساب تغييرات النسخة", { sessionId: s.id, err });
        return reply({ type: "workspace-changes", sessionId: s.id, files: [], error: (err as Error).message });
      }
    case "session-files":
      try {
        return reply({ type: "session-files", sessionId: s.id, ...(await sessionFiles(s.cwd)) });
      } catch (err) {
        log.warn("تعذّرت قراءة ملفات المحادثة", { sessionId: s.id, err });
        return reply({ type: "session-files", sessionId: s.id, error: "تعذّرت قراءة ملفات هذا المجلد." });
      }
    case "git-overview":
    case "git-files":
    case "git-pulls": {
      const { scope, dir } = boardOf(s);
      const base = cmd.type === "git-overview" ? { type: cmd.type, sessionId: s.id, skip: Number(cmd.skip) || 0 } : cmd.type === "git-files" ? { type: cmd.type, sessionId: s.id, ...(cmd.commit !== undefined ? { commit: String(cmd.commit) } : {}) } : { type: cmd.type, sessionId: s.id, all: cmd.all === true };
      try {
        if (isGeneral({ scope })) throw new GitViewError("هذه المحادثة ليس لها مشروع.");
        if (base.type === "git-files") return reply({ ...base, files: await gitFiles(dir, cmd.type === "git-files" ? cmd.commit : undefined) });
        if (base.type === "git-pulls") return reply({ ...base, ...(await gitPulls(dir, base.all, gh)) });
        const { fetchError, ...overview } = await gitOverview(dir, cmd.type === "git-overview" ? { skip: cmd.skip, fetch: cmd.fetch === true } : {});
        return reply({ ...base, overview, ...(fetchError ? { fetchError } : {}) });
      } catch (err) {
        log.warn("تعذّرت قراءة Git للمشروع", { sessionId: s.id, data: { action: cmd.type }, err });
        return reply({ ...base, error: (err as Error).message });
      }
    }
    case "arch-map": {
      const { scope, dir } = boardOf(s);
      try {
        if (isGeneral({ scope })) throw new GitViewError("هذه المحادثة ليس لها مشروع.");
        return reply({ type: "arch-map", sessionId: s.id, scope, map: await archMap(scope, dir) });
      } catch (err) {
        log.warn("تعذّر بناء خريطة المشروع", { sessionId: s.id, err });
        return reply({ type: "arch-map", sessionId: s.id, scope, error: err instanceof GitViewError ? err.message : "تعذّرت قراءة كود المشروع." });
      }
    }
    case "safety":
    case "scan-safety":
    case "ignore-safety":
    case "safety-osv":
    case "fix-safety": {
      const { scope, dir } = boardOf(s);
      const event = () => ({ type: "safety" as const, sessionId: s.id, scope, dir, state: safetyState(scope, dir) });
      try {
        if (isGeneral({ scope })) throw new TasksError("هذه المحادثة ليس لها مشروع.");
        if (cmd.type === "safety") return reply(event());
        if (cmd.type === "fix-safety") {
          const engine = ENGINES.find((e) => e.id === cmd.engine && e.available)?.id;
          if (!engine) throw new TasksError("المحرّك غير متاح.");
          await ctx.automations.fixSafety(scope, dir, cmd.ids, { engine, model: normalizeModel(cmd.model), lang: cmd.lang === "en" ? "en" : "ar", failedLater: (error) => reply({ ...event(), error }) });
          return reply({ ...event(), started: true });
        }
        if (cmd.type === "scan-safety") await runSafetyScan(scope, dir, () => broadcast(event()));
        else if (cmd.type === "ignore-safety") ignoreFinding(scope, dir, cmd.id, cmd.reason);
        else setOsv(cmd.on === true);
        broadcast(event());
        return;
      } catch (err) {
        log.warn("تعذّر أمر صفحة الأمان", { sessionId: s.id, data: { action: cmd.type }, err });
        const error = cmd.type === "scan-safety" && !(err instanceof TasksError) ? "تعذّر فحص المشروع." : clip((err as Error).message, 300);
        // الفحص الفاشل انتهى: النوافذ الثانية تعرف إنه وقف
        if (cmd.type === "scan-safety") broadcast(event());
        return reply({ ...(isGeneral({ scope }) ? { type: "safety" as const, sessionId: s.id, scope, dir, state: { running: false, osv: true } } : event()), error });
      }
    }
    case "git-deploys":
    case "deploy-decide": {
      const { scope, dir } = boardOf(s);
      try {
        if (isGeneral({ scope })) throw new GitViewError("هذه المحادثة ليس لها مشروع.");
        const decided = cmd.type === "deploy-decide" ? { run: cmd.run, environment: cmd.environment, approve: cmd.approve } : undefined;
        if (cmd.type === "deploy-decide") await ctx.automations.decideDeploy(scope, dir, cmd);
        try {
          return reply({ type: "git-deploys", sessionId: s.id, view: await ctx.automations.deploys(scope, dir), ...(decided ? { decided } : {}) });
        } catch (err) {
          // القرار وصل GitHub، والقائمة بعده هي اللي ما انقرت: ما يبان كأنه فشل
          if (!decided) throw err;
          return reply({ type: "git-deploys", sessionId: s.id, decided, error: clip((err as Error).message, 300) });
        }
      } catch (err) {
        log.warn("تعذّر أمر النشر", { sessionId: s.id, data: { action: cmd.type }, err });
        return reply({ type: "git-deploys", sessionId: s.id, error: clip((err as Error).message, 300) });
      }
    }
    case "git-runs":
    case "fix-run": {
      const { scope, dir } = boardOf(s);
      const run = cmd.type === "fix-run" ? Number(cmd.run) : 0;
      try {
        if (isGeneral({ scope })) throw new GitViewError("هذه المحادثة ليس لها مشروع.");
        if (cmd.type === "git-runs") return reply({ type: "git-runs", sessionId: s.id, runs: await ctx.automations.runs(scope, dir) });
        const engine = ENGINES.find((e) => e.id === cmd.engine && e.available)?.id;
        if (!engine) throw new TasksError("المحرّك غير متاح.");
        await ctx.automations.fixRun(scope, dir, run, { engine, model: normalizeModel(cmd.model), lang: cmd.lang === "en" ? "en" : "ar", failedLater: (error) => reply({ type: "fix-run", sessionId: s.id, run, error }) });
        return reply({ type: "fix-run", sessionId: s.id, run });
      } catch (err) {
        log.warn("تعذّر أمر GitHub Actions", { sessionId: s.id, data: { action: cmd.type }, err });
        const error = clip((err as Error).message, 300);
        return reply(cmd.type === "git-runs" ? { type: "git-runs", sessionId: s.id, error } : { type: "fix-run", sessionId: s.id, run, error });
      }
    }
    case "read-media":
      return reply({ type: "media-chunk", sessionId: s.id, path: cmd.path, chunk: readMediaChunk(s, cmd.path, cmd.offset) });
    case "merge-workspace":
      try {
        const r = await s.merge(String(cmd.message ?? ""), reviewReply(cmd.review));
        // المهام اللي تنتظر مهمة هذي الجلسة تبدأ بدون ما تأخر رد الدمج
        const { scope, dir } = s.memory;
        if (r.ok && dir) void sessionMerged(ctx, scope, dir, s.id).catch((err) => log.error("تعذّر بدء المهام المربوطة", { sessionId: s.id, err }));
        // نفس الشي لاقتراحات الذاكرة (لو المستخدم مفعّلها لهذا المشروع)
        if (r.ok && dir) void suggestMergeNotes(s, async () => (s.delegationDeps?.prepare ?? (async (e: typeof s.engine) => createAdapter(e)))(s.engine, dir));
        return reply({ type: "workspace-result", sessionId: s.id, action: "merge", ...r });
      } catch (err) {
        // الملفات اللي منعت الدمج تنعرض للمستخدم بأسمائها؛ المراجعة تنعرض كبطاقة
        const files = err instanceof MergeRefused && err.files.length ? err.files : undefined;
        const lineEndings = err instanceof MergeRefused ? err.lineEndings : undefined;
        const review = err instanceof MergeNeedsReview ? err.review : undefined;
        return reply({ type: "workspace-result", sessionId: s.id, action: "merge", ok: false, message: (err as Error).message, ...(err instanceof MergeConflict ? { conflict: err.files } : {}), ...(files ? { files } : {}), ...(lineEndings ? { lineEndings } : {}), ...(review ? { review } : {}) });
      }
    case "update-workspace":
      try {
        const r = await (cmd.action === "resolved" ? s.markResolved() : cmd.action === "cancel" ? s.cancelUpdate() : s.updateFromBase({ review: reviewReply(cmd.review), en: cmd.lang === "en" }));
        return reply({ type: "workspace-result", sessionId: s.id, action: "update", ...r });
      } catch (err) {
        const review = err instanceof MergeNeedsReview ? err.review : undefined;
        return reply({ type: "workspace-result", sessionId: s.id, action: "update", ok: false, message: (err as Error).message, ...(review ? { review } : {}) });
      }
    case "undo-shell": {
      const id = String(cmd.id ?? "");
      // بدون acknowledged: نجهّز التأكيد فقط (فيه الملفات اللي تغيّرت بعد الأمر)؛ معها: نتراجع، أو نرجّع تأكيداً جديداً لو تغيّر شي ثاني
      const ack = Array.isArray(cmd.acknowledged) ? cmd.acknowledged.filter((x): x is string => typeof x === "string") : undefined;
      const preview = ack === undefined ? await s.undoPreview(id) : await s.undoShell(id, ack);
      if (preview) reply({ type: "shell-undo-confirm", sessionId: s.id, id, ...preview });
      return;
    }
    case "rewind-files": {
      const id = String(cmd.checkpoint ?? "");
      // بدون files: تأكيد فقط (الملفات اللي بتتغير)؛ معها: نرجّع، أو نرجّع تأكيداً جديداً لو تغيّر شي ثاني
      const ack = Array.isArray(cmd.files) ? cmd.files.filter((x): x is string => typeof x === "string") : undefined;
      const files = ack === undefined ? await s.rewindPreview(id) : await s.rewindFiles(id, ack);
      if (files) reply({ type: "rewind-confirm", sessionId: s.id, checkpoint: id, files });
      return;
    }
    case "get-tasks":
    case "plan-to-tasks":
    case "add-tasks":
    case "update-task":
    case "link-task":
    case "limit-task":
    case "delete-task": {
      const { scope, dir } = cmd.type !== "plan-to-tasks" && cmd.general === true ? generalBoard() : boardOf(s);
      const send = (tasks: ProjectTask[]) => ({ type: "tasks" as const, sessionId: s.id, scope, dir, tasks });
      try {
        if (cmd.type === "get-tasks") {
          reply(send(readTasks(scope)));
          if (!isGeneral({ scope })) {
            reply(teamPlanEvent(s));
            reply({ type: "automations", sessionId: s.id, scope, dir, rules: publicRules(scope) });
            reply({ type: "links", sessionId: s.id, scope, dir, links: linksOf(dir) });
          }
          return reply({ type: "schedules", sessionId: s.id, scope, dir, schedules: publicSchedules(scope) });
        }
        let tasks: ProjectTask[];
        if (cmd.type === "plan-to-tasks") {
          const plan = s.info().pendingPlan;
          if (!plan || plan.id !== cmd.planId) throw new TasksError("الخطة لم تعد موجودة.");
          const items = splitPlan(plan.text);
          if (!items.length) throw new TasksError("لم أجد خطوات في الخطة.");
          tasks = addTasks(scope, dir, items, plan.text);
        } else if (cmd.type === "add-tasks") tasks = addTasks(scope, dir, cmd.tasks);
        else if (cmd.type === "update-task") tasks = updateTask(scope, dir, cmd.id, { title: cmd.title, detail: cmd.detail, criteria: cmd.criteria, done: cmd.done });
        else if (cmd.type === "link-task")
          tasks = linkTask(scope, dir, cmd.id, cmd.after, { live: (id) => sessions.has(id), merged: (id) => isMerged(sessions.get(id)?.workspace) });
        else if (cmd.type === "limit-task") tasks = setTaskLimits(scope, dir, cmd.id, cmd.limits);
        else tasks = deleteTask(scope, dir, cmd.id, (b) => {
          const anchor = boardAnchor(sessions.values(), b.scope);
          if (anchor) broadcast({ type: "tasks", sessionId: anchor.id, ...b });
        });
        log.info("تغيّرت لوحة مهام المشروع", { sessionId: s.id, data: { action: cmd.type, tasks: tasks.length } });
        broadcast(send(tasks));
        if (cmd.type === "link-task") ctx.taskLinked(scope, cmd.id);
        if (cmd.type === "update-task" && cmd.done === true) void taskFinished(ctx, scope, dir, cmd.id).catch((err) => log.error("تعذّر بدء المهام المربوطة", { sessionId: s.id, err }));
        return;
      } catch (err) {
        if (!(err instanceof TasksError || err instanceof ProjectConfigError)) throw err;
        return reply({ ...send(readTasks(scope)), error: err.message });
      }
    }
    case "list-issues":
    case "add-issues": {
      const { scope, dir } = boardOf(s);
      try {
        if (isGeneral({ scope })) throw new TasksError("هذه المحادثة ليس لها مشروع.");
        if (cmd.type === "list-issues") return reply({ type: "issues", sessionId: s.id, ...(await listIssues(dir, cmd.search, gh)) });
        const { tasks, added } = await addIssues(scope, dir, cmd.numbers, gh);
        log.info("أُضيفت مهام من GitHub Issues", { sessionId: s.id, data: { added } });
        if (added) broadcast({ type: "tasks", sessionId: s.id, scope, dir, tasks });
        return reply({ type: "issues", sessionId: s.id, added });
      } catch (err) {
        if (!(err instanceof PrError || err instanceof TasksError)) throw err;
        return reply({ type: "issues", sessionId: s.id, error: err.message });
      }
    }
    case "team-plan":
    case "team-plan-cancel":
    case "team-start":
      try {
        if (cmd.type === "team-plan") return await planTeam(ctx, s, cmd);
        if (cmd.type === "team-plan-cancel") return cancelTeamPlan(ctx, s);
        return await startTeam(ctx, s, cmd);
      } catch (err) {
        if (!(err instanceof TasksError)) throw err;
        return reply(teamPlanEvent(s, { error: err.message }));
      }
    case "judge-task":
      return judgeAttempts(ctx, s, cmd.id, cmd.lang === "en" ? "en" : "ar");
    case "save-link":
    case "delete-link": {
      const { scope, dir } = boardOf(s);
      try {
        if (isGeneral({ scope })) throw new TasksError("هذه المحادثة ليس لها مشروع.");
        const before = linksOf(dir).map((l) => l.dir);
        if (cmd.type === "save-link") saveLink(dir, cmd, projectRows([...sessions.values()], s).map((r) => r.dir));
        else deleteLink(dir, cmd.id);
        log.info("تغيّر ربط المشاريع", { sessionId: s.id, data: { action: cmd.type } });
        // الربط من الجهتين: صفحة المشروع الثاني تتحدّث معها
        for (const d of new Map([dir, ...before, ...linksOf(dir).map((l) => l.dir)].map((x) => [memoryScope(x), x])).values()) {
          const anchor = memoryScope(d) === scope ? s : boardAnchor(sessions.values(), memoryScope(d));
          if (anchor) broadcast({ type: "links", sessionId: anchor.id, scope: memoryScope(d), dir: d, links: linksOf(d) });
        }
        return;
      } catch (err) {
        if (!(err instanceof TasksError)) throw err;
        return reply({ type: "links", sessionId: s.id, scope, dir, links: linksOf(dir), error: err.message });
      }
    }
    case "save-automation":
    case "delete-automation":
    case "run-automation": {
      const { scope, dir } = boardOf(s);
      const event = () => ({ type: "automations" as const, sessionId: s.id, scope, dir, rules: publicRules(scope) });
      try {
        if (isGeneral({ scope })) throw new TasksError("هذه المحادثة ليس لها مشروع.");
        if (cmd.type === "run-automation") return await ctx.automations.runNow(scope, dir, cmd.id);
        if (cmd.type === "save-automation") saveRule(scope, dir, cmd.rule);
        else deleteRule(scope, dir, cmd.id);
        ctx.automations.wake(scope);
        log.info("تغيّرت قواعد الأحداث", { sessionId: s.id, data: { action: cmd.type } });
        broadcast(event());
        return;
      } catch (err) {
        if (!(err instanceof TasksError || err instanceof PrError)) throw err;
        return reply({ ...event(), error: err.message });
      }
    }
    case "save-schedule":
    case "delete-schedule":
    case "run-schedule": {
      const { scope, dir } = cmd.general === true ? generalBoard() : boardOf(s);
      const event = () => ({ type: "schedules" as const, sessionId: s.id, scope, dir, schedules: publicSchedules(scope) });
      try {
        if (cmd.type === "save-schedule") saveSchedule(scope, dir, cmd.schedule);
        else if (cmd.type === "delete-schedule") deleteSchedule(scope, dir, cmd.id);
        else return await ctx.runSchedule(scope, dir, cmd.id);
        log.info("تغيّرت المهام المجدولة", { sessionId: s.id, data: { action: cmd.type } });
        broadcast(event());
        return;
      } catch (err) {
        if (!(err instanceof TasksError)) throw err;
        return reply({ ...event(), error: err.message });
      }
    }
    case "review-changes":
    case "delegate": {
      const engine = cmd.engine;
      if (!ENGINES.some((e) => e.id === engine && e.available)) throw new Error("المحرّك غير متاح.");
      // مراجعة طلب دمج برابطه: مو شغل الجلسة، فمحرّكها نفسه ينفع
      const prUrl = cmd.type === "delegate" && cmd.pr !== undefined ? parsePrUrl(cmd.pr) : undefined;
      if (prUrl === null || (prUrl && cmd.type === "delegate" && cmd.mode !== "review")) throw new Error("الصق رابط طلب دمج من GitHub، مثل https://github.com/owner/repo/pull/12");
      if (engine === s.engine && !prUrl) throw new Error(cmd.type === "review-changes" ? "تكون المراجعة بمحرّك غير محرّك الجلسة." : "يكون التفويض لمحرّك غير محرّك الجلسة.");
      const prepare = s.delegationDeps?.prepare ?? (async (e: typeof engine) => createAdapter(e));
      const adapter = await prepare(engine, s.cwd);
      // ينتظر نهاية التفويض؛ النتيجة تُبث كحدث delegation-result وتنحفظ في السجل، والرفض المبكر يرجع كخطأ
      if (cmd.type === "review-changes") return s.review(engine, adapter, cmd.scope, cmd.lang);
      return s.delegate(engine, adapter, { mode: cmd.mode, task: cmd.task, planId: cmd.planId, scope: cmd.scope, model: cmd.model, lang: cmd.lang, ...(prUrl ? { pr: { url: prUrl, gh } } : {}) });
    }
    case "comment-pr":
      try {
        return reply({ type: "pr-comment-result", sessionId: s.id, id: String(cmd.id), ok: true, url: await commentPr(s, cmd.id, cmd.text, gh) });
      } catch (err) {
        if (!(err instanceof PrError)) log.warn("تعذّر التعليق على طلب الدمج", { sessionId: s.id, err });
        return reply({ type: "pr-comment-result", sessionId: s.id, id: String(cmd.id), ok: false, error: (err as Error).message });
      }
    case "cancel-review":
      return s.cancelReview();
    case "cancel-delegation":
      return s.cancelDelegation();
    case "queue-add":
      return s.queueAdd(cmd.text, cmd.model);
    case "queue-update":
      return s.queueUpdate(cmd.id, { text: cmd.text, model: cmd.model });
    case "queue-remove":
      return s.queueRemove(cmd.id);
    case "queue-clear":
      return s.queueClear();
    case "queue-resume":
      return s.queueResume();
    case "prepare-pr":
    case "create-pr":
      // أي رفض (gh مو مثبّت، الجلسة شغّالة، فشل الرفع…) يرجع للنافذة نفسها كنتيجة، مو كخطأ عام
      try {
        if (cmd.type === "prepare-pr") {
          const draft = await s.preparePr(gh);
          // الجلسة بدأت من Issue: دمج الطلب يقفله، والمستخدم يشوف السطر ويقدر يشيله
          const closes = closesLine(boardOf(s).scope, s.id, draft.repo);
          return reply({ type: "pr-draft", sessionId: s.id, ...draft, ...(closes ? { body: `${draft.body}\n\n${closes}`.trim() } : {}) });
        }
        const r = await s.createPr(cmd.draftId, cmd.title, cmd.body, gh, cmd.allow);
        return reply({ type: "pr-result", sessionId: s.id, ok: true, url: r.url, ...(r.existed ? { existed: true } : {}) });
      } catch (err) {
        if (!(err instanceof PrError)) log.warn("تعذّر طلب الدمج", { sessionId: s.id, err });
        const found = err instanceof PrNeedsReview ? { secrets: err.scans.secrets.findings, packages: err.scans.packages.findings, code: err.scans.code.findings, fingerprint: err.fingerprint } : {};
        return reply({ type: "pr-result", sessionId: s.id, ok: false, error: (err as Error).message, ...found });
      }
    case "get-checks":
      return reply({ type: "checks-config", sessionId: s.id, ...s.checksConfig() });
    case "set-checks":
      try {
        writeChecks(s.memory.scope, s.memory.dir ?? "", cmd.commands, cmd.auto, { fix: cmd.fix, lang: cmd.lang });
        await acceptCheckFiles(s);
        log.info("حُفظ إعداد الفحوص", { sessionId: s.id, data: { commands: Array.isArray(cmd.commands) ? cmd.commands.length : 0, auto: cmd.auto } });
        return reply({ type: "checks-config", sessionId: s.id, ...s.checksConfig() });
      } catch (err) {
        if (!(err instanceof ChecksError)) throw err;
        return reply({ type: "checks-config", sessionId: s.id, ...s.checksConfig(), error: err.message });
      }
    case "run-checks":
      // ينتظر نهاية الفحوص؛ النتيجة تُبث كحدث checks-result وتنحفظ في السجل، والرفض المبكر يرجع كخطأ
      return s.runChecks();
    case "stop-checks":
      return s.stopChecks();
    case "refresh-pr":
      return ctx.prWatch.refresh(s);
    case "set-pr-autofix":
      return setPrAutoFix(s, cmd.on === true, cmd.lang === "en");
    case "get-pr-failures":
    case "fix-pr": {
      const pr = s.workspace.pr;
      const failures = pr?.status?.failures.length && s.hasActiveWorktree ? await prFailures(pr.url, pr.status.failures, gh, s.workspace.worktreePath!) : [];
      reply({ type: "pr-failures", sessionId: s.id, failures });
      if (cmd.type === "get-pr-failures") return;
      if (!failures.length) throw new Error("لا يوجد فحص فاشل في طلب الدمج.");
      // بعد الجلب مو قبله: الجلب ياخذ ثواني، والمستخدم ممكن أرسل رسالة خلاله (أو ضغط الزر من جهاز ثاني)
      const block = fixPrBlock(s);
      if (block) throw new Error(block);
      await s.send(fixPrPrompt(failures, cmd.lang === "en"));
      return;
    }
    case "get-memory":
    case "add-memory":
    case "update-memory":
    case "delete-memory":
    case "save-summary": {
      const { scope, dir } = cmd.type !== "save-summary" && cmd.general === true ? generalMemory() : s.memory;
      const send = (entries: MemoryEntry[]) => ({ type: "memory" as const, sessionId: s.id, scope, dir, entries });
      try {
        if (cmd.type === "get-memory") return reply(send(readMemory(scope)));
        if (cmd.type === "save-summary") {
          s.saveSummary(true);
          return reply(send(readMemory(scope)));
        }
        const entries =
          cmd.type === "add-memory" ? addMemory(scope, dir ?? "", cmd.kind, cmd.text, s.id)
          : cmd.type === "update-memory" ? updateMemory(scope, dir ?? "", cmd.id, { text: cmd.text, kind: cmd.kind })
          : deleteMemory(scope, dir ?? "", cmd.id);
        log.info("تغيّرت ذاكرة المشروع", { sessionId: s.id, data: { action: cmd.type, entries: entries.length } });
        // كل النوافذ اللي فاتحة نفس المشروع تتحدّث
        return broadcast(send(entries));
      } catch (err) {
        if (!(err instanceof MemoryError)) throw err;
        return reply({ ...send(readMemory(scope)), error: err.message });
      }
    }
    case "write-summary":
      return writeSummary(ctx, s);
    case "resolve-memory-proposal": {
      try {
        const changed = resolveMemoryProposal(s, cmd.id, cmd.accept);
        // انحفظ: كل النوافذ اللي فاتحة نفس الذاكرة تتحدّث
        if (changed) broadcast({ type: "memory", sessionId: s.id, ...changed });
        return;
      } catch (err) {
        if (!(err instanceof MemoryError)) throw err;
        return reply({ type: "error", sessionId: s.id, message: err.message });
      }
    }
    case "link-packages":
      return linkPackages(s);
    case "dismiss-packages":
      return dismissPackages(s);
    case "fix-problem":
      return fixProblem(s, cmd.id, cmd.pid);
    case "dismiss-problem":
      return dismissProblem(s, cmd.id);
    case "install-packages":
      // ينتظر نهاية التثبيت؛ النتيجة تُبث كحدث install-result وتنحفظ في السجل، والفشل المبكر يرجع كخطأ
      if (cmd.main === true) {
        const { plan, shared } = await planShared(s);
        return s.installShared(plan, shared);
      }
      return s.installPackages();
    case "stop-install":
      return s.stopInstall();
    case "keep-session": {
      if (!s.schedule || !!s.schedule.kept === (cmd.keep === true)) return;
      const { kept: _kept, ...rest } = s.schedule;
      s.schedule = { ...rest, ...(cmd.keep === true ? { kept: true } : {}) };
      s.saveMeta();
      broadcast({ type: "session", session: s.info() });
      return;
    }
    case "move-session":
      try {
        await moveSession(ctx, s, cmd.dir);
        return reply({ type: "move-result", sessionId: s.id, ok: true });
      } catch (err) {
        log.warn("لم تنتقل المحادثة إلى المشروع الآخر", { sessionId: s.id, err });
        return reply({ type: "move-result", sessionId: s.id, ok: false, message: (err as Error).message });
      }
    case "delete-session": {
      // يوقف الوكيل ويحذف النسخة وفرعها وملفات الجلسة؛ لو فيه ملفات ما اندمجت يطلب تأكيداً بعددها أولاً
      const files = await removeSession(ctx, s, cmd.confirmFiles);
      if (files) reply({ type: "workspace-confirm", sessionId: s.id, action: "delete", files });
      return;
    }
  }
}
