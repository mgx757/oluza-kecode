import { acceptCheckFiles, autoChecksBlocked } from "./checkGuard.js";
import { suggestTitle } from "./pr.js";
import type { Session } from "./session.js";
import { countUnmerged } from "./sessionUnmerged.js";
import { abortUpdate, cancelledBase, conflictsLeft, updateWorktree, type MergeReviewReply } from "./workspace.js";

/**
 * «حدّث النسخة»: يدمج جديد الفرع الأصلي داخل نسخة الجلسة. لو صار تعارض الوكيل يحله داخل النسخة، والمستخدم يراجع
 * النتيجة ثم يدمج بنفسه. مجلد المستخدم ما ينلمس في كل هذا.
 */

const LISTED = 40;

/** طلب حل التعارض للوكيل. marked = الملفات اللي فيها علامات؛ الباقي انحذف في جهة أو ثنائي */
export function conflictPrompt(branch: string, files: readonly string[], marked: readonly string[], en: boolean): string {
  const list = (names: readonly string[]) => [...names.slice(0, LISTED).map((f) => `- ${f}`), ...(names.length > LISTED ? [en ? `- and ${names.length - LISTED} more (search for <<<<<<<)` : `- و${names.length - LISTED} غيرها (ابحث عن <<<<<<<)`] : [])].join("\n");
  const plain = files.filter((f) => !marked.includes(f));
  if (en) {
    return [
      `I merged the latest ${branch} into this session's copy, and git stopped on conflicts.`,
      ...(marked.length ? [`Files with conflict markers (HEAD is this session's work, the other side is ${branch}):\n${list(marked)}`] : []),
      ...(plain.length ? [`Files without markers, because one side deleted them or they are binary. Decide which version stays:\n${list(plain)}`] : []),
      `Resolve them so that both this session's intent and the change from ${branch} still work, and remove every marker. Read the code around each conflict first. If the two sides contradict each other and you can't tell which is right, ask me.`,
      "Don't run git commit, git merge, git reset or git checkout: I review the result and save it myself.",
      "When you finish, tell me briefly what you chose in each file.",
    ].join("\n\n");
  }
  return [
    `دُمج آخر ${branch} داخل نسخة هذه الجلسة، وتوقف git عند تعارض.`,
    ...(marked.length ? [`ملفات فيها علامات تعارض (HEAD هو عمل هذه الجلسة، والجهة الأخرى ${branch}):\n${list(marked)}`] : []),
    ...(plain.length ? [`ملفات بدون علامات، لأنها حُذفت في إحدى الجهتين أو لأنها ثنائية. قرر أي نسخة تبقى:\n${list(plain)}`] : []),
    `احلّها بحيث يبقى هدف عمل الجلسة وهدف تغيير ${branch} يعملان معاً، وأزل كل العلامات. اقرأ الكود حول كل تعارض أولاً. إذا كانت الجهتان متناقضتين ولا تعرف الصحيح، فاسألني.`,
    "لا تشغّل git commit ولا git merge ولا git reset ولا git checkout: أنا أراجع النتيجة وأحفظها.",
    "عندما تنتهي، أخبرني باختصار بما اخترته في كل ملف.",
  ].join("\n\n");
}

export interface UpdateReply {
  ok: boolean;
  message: string;
  /** ملفات باقي فيها تعارض */
  conflict?: string[];
}

function guard(s: Session) {
  s.guardWorkspaceOp();
  const others = s.sharers().length;
  if (others) throw new Error(`هذه النسخة تعمل عليها ${others === 1 ? "جلسة أخرى" : `${others} جلسات أخرى`} (بعد /clear). احذف الجلسات الأخرى أولاً، ثم حدّث النسخة.`);
}

/** النسخة صارت على بداية ثانية: الرجوع لنقطة قبلها كان بيشيل شغل الفرع الأصلي، فتنتهي النقاط القديمة */
export function moveBase(s: Session, base: string) {
  s.workspace.baseCommit = base;
  s.prDraft = null;
  s.movedAt = s.store?.readEvents(s.id).length ?? 0;
  s.files.forgetPoints();
}

/** الوكيل يحل التعارض الباقي */
async function askAgent(s: Session, en: boolean) {
  const ws = s.workspace;
  const text = conflictPrompt(ws.baseBranch ?? "", ws.conflicts ?? [], conflictsLeft(ws), en);
  // رسالة كانت تنتظر ممكن بدأت دورها مع نهاية التحديث: طلب التعارض يصير التالي
  if (s.busy || s.inFlight || s.draining) s.requeue(text, [], false);
  else await s.send(text);
}

/** يحدّث النسخة، ولو فيه تعارض (من الحين أو من قبل) يرسله للوكيل */
export async function updateFromBase(s: Session, opts: { review?: MergeReviewReply | undefined; en?: boolean } = {}): Promise<UpdateReply> {
  guard(s);
  const ws = s.workspace;
  if (!ws.conflicts?.length) {
    s.setWorkspaceOp("updating");
    try {
      // تعريف الفحوص اللي جاء من مشروع المستخدم ما يحتاج موافقة ثانية، إلا لو الوكيل كان مغيّره قبل
      const checksOk = !!s.checksSeen && !(await autoChecksBlocked(s));
      const first = s.store?.readEvents(s.id).find((e) => e.type === "user-text");
      const r = await updateWorktree(ws, suggestTitle(first?.type === "user-text" ? first.text : undefined, ws.branch ?? ""), opts.review);
      if (r.state === "current") return { ok: true, message: `نسخة الجلسة فيها آخر ${ws.baseBranch}، ولا يوجد جديد.` };
      moveBase(s, r.base);
      delete ws.resolved;
      if (r.files.length) ws.conflicts = r.files;
      if (checksOk) await acceptCheckFiles(s);
      s.saveMeta();
      s.log.info("تحدّثت نسخة الجلسة من الفرع الأصلي", { data: { from: ws.baseBranch, conflicts: r.files.length } });
      const text = r.files.length ? `تحدّثت نسخة الجلسة من ${ws.baseBranch}، ويوجد تعارض في ${r.files.length === 1 ? "ملف واحد" : `${r.files.length} ملفات`}. لم يتغيّر مشروعك.` : `تحدّثت نسخة الجلسة من ${ws.baseBranch} بدون تعارض. لم يتغيّر مشروعك.`;
      s.publish({ type: "notice", sessionId: s.id, text });
      if (!r.files.length) return { ok: true, message: text };
    } catch (err) {
      s.log.warn("تعذّر تحديث نسخة الجلسة", { err });
      throw err;
    } finally {
      s.setWorkspaceOp(null);
      void countUnmerged(s);
    }
  }
  await askAgent(s, !!opts.en);
  return { ok: true, message: "الوكيل يحل التعارض داخل نسخة الجلسة. راجع النتيجة عندما ينتهي.", conflict: ws.conflicts ?? [] };
}

/** ما بقت علامات: الملفات تنعرض أول المراجعة، والدمج ينفتح. يرجع اللي باقي */
async function settle(s: Session): Promise<string[]> {
  const ws = s.workspace;
  if (!ws.conflicts?.length) return [];
  const base = await cancelledBase(ws);
  if (base) {
    moveBase(s, base);
    delete ws.conflicts;
    s.publish({ type: "notice", sessionId: s.id, text: `أُلغي تحديث النسخة من ${ws.baseBranch}، فسيعود التعارض مع الدمج.` });
  } else {
    const left = conflictsLeft(ws);
    if (left.length) return left;
    ws.resolved = ws.conflicts;
    delete ws.conflicts;
    s.publish({ type: "notice", sessionId: s.id, text: "حُلّ التعارض في نسخة الجلسة. راجع الملفات التي كان فيها قبل أن تدمج." });
  }
  s.saveMeta();
  s.emitLive({ type: "session", session: s.info() });
  return [];
}

/** نهاية دور ناجح والتعارض كان مفتوح: الفحوص التلقائية ما تشتغل إلا وهو محلول */
export async function settleAfterTurn(s: Session): Promise<void> {
  try {
    const left = await settle(s);
    if (left.length) s.publish({ type: "notice", sessionId: s.id, text: `ما زال هناك تعارض لم يُحل في نسخة الجلسة: ${left.slice(0, 10).join("، ")}` });
    else if (!s.closed) s.autoChecks();
  } catch (err) {
    s.log.warn("تعذّر فحص حالة التعارض", { err });
  }
}

/** المستخدم حل التعارض بيده */
export async function markResolved(s: Session): Promise<UpdateReply> {
  guard(s);
  const left = await settle(s);
  if (left.length) return { ok: false, message: `ما زال هناك تعارض لم يُحل في نسخة الجلسة: ${left.slice(0, 10).join("، ")}`, conflict: left };
  return { ok: true, message: "لم يبقَ تعارض في نسخة الجلسة." };
}

export async function cancelUpdate(s: Session): Promise<UpdateReply> {
  guard(s);
  s.setWorkspaceOp("updating");
  try {
    const base = await abortUpdate(s.workspace);
    moveBase(s, base);
    delete s.workspace.conflicts;
    delete s.workspace.resolved;
    s.saveMeta();
    const text = "أُلغي تحديث النسخة، وعادت كما كانت قبله.";
    s.publish({ type: "notice", sessionId: s.id, text });
    return { ok: true, message: text };
  } finally {
    s.setWorkspaceOp(null);
    void countUnmerged(s);
  }
}
