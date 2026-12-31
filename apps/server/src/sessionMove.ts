import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import type { WorkspaceInfo } from "@seework/shared";
import { isScratchPath } from "./datadir.js";
import { folderKey } from "./delegationLock.js";
import { scope } from "./log.js";
import { applyPackagesChoice } from "./packages.js";
import { memoryScope } from "./projectMemory.js";
import { describeCopy } from "./projects.js";
import type { ServerCtx } from "./serverContext.js";
import { requireSafeEndpoint } from "./serverEngineChecks.js";
import { Session } from "./session.js";
import { locateRepo } from "./snapshot.js";
import { meta as savedMeta } from "./sessionState.js";
import type { SessionMeta } from "./store.js";
import { readTasks, taskSessions } from "./tasks.js";
import { createWorktree, discardWorktree, inspectFolder, unmergedCount } from "./workspace.js";

const log = scope("session");

/** سبب إن المحادثة ما تنتقل الحين (null = تنتقل) */
function moveBlock(s: Session): string | null {
  if (s.workspace.missing) return s.unusable;
  if (s.workspaceOp) return "توجد عملية قيد التشغيل على النسخة؛ انتظر حتى تنتهي.";
  if (s.workspaceOpBlock) return s.workspaceOpBlock;
  if (s.closed || s.busy || s.restarting || s.inFlight || s.waiters.size || s.installProc || s.delegationRun || s.checksRun || s.fix) return "المحادثة تعمل الآن. انتظر حتى تنتهي أو أوقفها، ثم انقلها.";
  if (s.pendingPlan) return "توجد خطة تنتظر ردك في المحادثة. ردّ عليها أولاً، ثم انقلها.";
  const { scope: tasks, dir } = s.memory;
  if (dir && readTasks(tasks).some((t) => taskSessions(t).includes(s.id))) return "المحادثة تابعة لمهمة في مشروعها، فلا يمكن نقلها إلى مشروع آخر.";
  return null;
}

/** مكان المحادثة في المشروع الجديد: نسخة مستقلة لو هو مستودع git، وإلا المجلد نفسه (نفس الجلسة الجديدة) */
async function openIn(ctx: ServerCtx, dir: string): Promise<{ cwd: string; workspace: WorkspaceInfo; notice?: string }> {
  const problem = await ctx.engines.currentGitProblem();
  const folder = await inspectFolder(dir, problem);
  if (!folder.git) return { cwd: dir, workspace: { mode: "direct", originalDir: dir, git: !problem && !!(await locateRepo(dir).catch(() => null)) } };
  // معرّف جديد مو معرّف الجلسة: نسختها القديمة وفرعها ممكن يكونون لسا موجودين بنفس الاسم
  const created = await createWorktree(dir, randomUUID().slice(0, 8));
  return { cwd: created.cwd, workspace: created.workspace, notice: describeCopy(created.copy) ?? undefined };
}

/** يحذف مكان المحادثة القديم. يرجّع مسار اللي بقى (فيه ملفات أو تعذّر حذفه) عشان يعرف المستخدم وين هو */
async function leave(s: Session, ws: WorkspaceInfo, shared: boolean): Promise<string | null> {
  if (ws.mode === "worktree" && ws.state === "active" && !shared) {
    try {
      await discardWorktree(ws);
    } catch (err) {
      s.log.warn("تعذّر حذف نسخة المحادثة القديمة بعد نقلها", { err, data: { worktree: ws.worktreePath } });
      return ws.worktreePath ?? null;
    }
  }
  if (!ws.scratch || !isScratchPath(ws.originalDir) || !existsSync(ws.originalDir)) return null;
  // ملفات كتبها الوكيل في المحادثة السريعة: ما نحذفها ولا ندخّلها في المشروع من نفسنا
  if (readdirSync(ws.originalDir).length) return ws.originalDir;
  const used = s.siblings(s).some((o) => !o.closed && folderKey(o.workspace.originalDir) === folderKey(ws.originalDir));
  if (!used) rmSync(ws.originalDir, { recursive: true, force: true });
  return null;
}

/**
 * ينقل المحادثة إلى مشروع ثاني: نفس المعرّف والسجل والاسم، وتنفتح من جديد في مجلد المشروع.
 * المحرّك ما يقدر يستأنف جلسته من مجلد ثاني، فيبدأ جلسة جديدة وينتقل له السياق مع أول رسالة.
 * ما تنتقل ونسختها فيها تعديلات ما انضمت: التعديلات تخص مشروعها، ونقلها كان يضيّعها.
 */
export async function moveSession(ctx: ServerCtx, s: Session, target: unknown): Promise<void> {
  if (typeof target !== "string" || !target.trim()) throw new Error("اختر المشروع أولاً.");
  const key = folderKey(path.resolve(target));
  // مشروع معروف بس: نقل المحادثة ما يفتح مجلد جديد على الجهاز
  const known = [...ctx.sessions.values()].find((o) => !o.closed && !o.workspace.scratch && folderKey(o.workspace.originalDir) === key);
  if (!known) throw new Error("المشروع لم يعد موجوداً في مشاريعك.");
  const dir = known.workspace.originalDir;
  if (!s.workspace.scratch && folderKey(s.workspace.originalDir) === key) throw new Error("المحادثة في هذا المشروع أصلاً.");
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`المجلد غير موجود: ${dir}`);
  const blocked = moveBlock(s);
  if (blocked) throw new Error(blocked);

  const old = { ...s.workspace };
  // نسخة تشاركنا فيها جلسة ثانية (بعد /clear) تبقى لها بتعديلاتها
  const shared = s.hasActiveWorktree && s.sharers().length > 0;
  s.setWorkspaceOp("moving");
  let place: Awaited<ReturnType<typeof openIn>> | null = null;
  let before: SessionMeta | null = null;
  try {
    if (s.hasActiveWorktree && !shared) {
      const files = await unmergedCount(old);
      if (files > 0) throw new Error(`في المحادثة تعديلات لم تُضمّ إلى مشروعها (${files}). ادمجها أو تراجع عنها أولاً، ثم انقلها.`);
    }
    await requireSafeEndpoint(ctx.auth, s.engine, dir);
    const adapter = ctx.createAdapter(s.engine);
    place = await openIn(ctx, dir);
    const events = s.allEvents().length;
    before = { ...savedMeta(s), status: "idle" };
    await s.close();
    // «وصول كامل» انعطى للمجلد القديم؛ في المشروع الجديد يختاره المستخدم من جديد
    const full = before.approvalMode === "full";
    const { engineSessionId: _e, handoffPending: _h, lastChecks: _c, unmerged: _u, schedule: _s, approvalMode, approvalModeSelected, ...keep } = before;
    const others = Object.fromEntries(Object.entries(before.otherEngines ?? {}).map(([e, x]) => [e, { model: x?.model, effort: x?.effort }]));
    const meta: SessionMeta = {
      ...keep,
      cwd: place.cwd,
      workspace: place.workspace,
      otherEngines: others,
      ...(full || !approvalMode ? {} : { approvalMode, approvalModeSelected }),
      ...(events ? { handoffPending: { from: s.engine, to: s.engine, until: events, ...(_h?.required ? { required: true as const } : {}) }, movedAt: events } : {}),
    };
    const moved = new Session(place.cwd, ctx.sessionEmit, s.engine, adapter, { store: ctx.store, restore: meta, siblings: ctx.siblings, ...ctx.projectOpts(s.engine) });
    ctx.addSession(moved);
    const left = await leave(s, old, shared).catch((err) => {
      moved.log.warn("تعذّر تنظيف مجلد المحادثة القديم بعد نقلها", { err });
      return null;
    });
    const say = (text: string) => moved.publish({ type: "notice", sessionId: moved.id, text });
    const name = path.basename(dir);
    if (!events) say(`انتقلت المحادثة إلى مشروع ${name}.`);
    else if (moved.handoffEnabledFn()) say(`انتقلت المحادثة إلى مشروع ${name}. ينتقل سياقها إلى الوكيل مع أول رسالة.`);
    else say(`انتقلت المحادثة إلى مشروع ${name}. نقل السياق معطّل في الإعدادات، فيبدأ الوكيل بدون الكلام السابق.`);
    if (left) say(`ملفات المحادثة السابقة باقية في: ${left}`);
    if (full) say("عاد وضع الموافقات إلى «جزئي»، لأن الوصول الكامل كان لمجلد المحادثة السابق.");
    if (place.notice) say(place.notice);
    moved.saveMeta();
    ctx.broadcast({ type: "session", session: moved.info() });
    ctx.refreshSharers(old.worktreePath);
    log.info("انتقلت المحادثة إلى مشروع آخر", { sessionId: moved.id, data: { mode: place.workspace.mode, scratch: !!old.scratch, events } });
    if (place.workspace.mode === "worktree") await applyPackagesChoice(moved).catch((err) => moved.log.warn("تعذّر تطبيق اختيار الحزم بعد النقل", { err }));
  } catch (err) {
    if (ctx.sessions.get(s.id) !== s) throw err;
    if (place?.workspace.mode === "worktree") await discardWorktree(place.workspace).catch((e) => s.log.warn("تعذّر حذف النسخة الجديدة بعد فشل النقل", { err: e }));
    if (!s.closed) s.setWorkspaceOp(null);
    else if (before) {
      // انقفلت وما اكتمل النقل: ترجع مكانها كما كانت
      const back = new Session(s.cwd, ctx.sessionEmit, s.engine, ctx.createAdapter(s.engine), { store: ctx.store, restore: before, siblings: ctx.siblings, ...ctx.projectOpts(s.engine) });
      ctx.addSession(back);
      back.saveMeta();
      ctx.broadcast({ type: "session", session: back.info() });
    }
    throw err;
  }
}
