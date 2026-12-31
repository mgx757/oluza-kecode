import { useState } from "react";
import type { ClientCommand, LineEndingsOnly, PrFailure, SessionInfo } from "@seework/shared";
import { plural } from "./chatModel";
import { composerText as tx, isEnglish } from "./composerLocale";
import { nextStep, type CheckState, type DeliveryStep } from "./delivery";
import { isRemoteMode } from "./deviceAuth";
import { CopyButton } from "./EngineUi";
import { IconCheck, IconMerge, IconSettings } from "./icons";
import { PrChecks } from "./PrChecks";
import { EXTERNAL_REL, externalHref } from "./safeUrl";
import { isBusy } from "./sessionUi";

/** فيه تعديلات في نسخة الجلسة ما انضمت للمشروع (علامة القائمة وشريط المحادثة) */
export const hasUnmerged = (s: SessionInfo) => (s.unmerged ?? 0) > 0;

export const unmergedHint = (): string => tx("فيها تعديلات لم تُضمّ إلى مشروعك", "Has changes not in your project yet");

/** علامة صغيرة عند اسم المحادثة في القوائم */
export const UnmergedMark = () => (
  <span className="unmerged-mark" role="img" aria-label={unmergedHint()} title={unmergedHint()}>
    <IconMerge size={12} />
  </span>
);

/**
 * شريط فوق مربع الكتابة: شغل الجلسة في نسختها، ومشروعك ما تغيّر لين تدمج.
 * فيه خطوات التسليم بالترتيب (راجع ← افحص ← ادمج أو طلب دمج)، والخطوة الجاية زرها بارز.
 */
export function UnmergedBar(props: {
  session: SessionInfo;
  mergeBlock: string | null;
  disabled: string | null;
  onMerge?: () => void;
  onOpenPr?: () => void;
  /** يفتح نافذة المراجعة الكاملة */
  onReview?: () => void;
  /** التغييرات الحالية انفتحت مراجعتها بعد آخر دور */
  reviewed?: boolean;
  checks?: CheckState;
  onOpenChecks?: () => void;
  /** إعداد الفحوص في لوحة «البيئة»، فما نكرره هنا */
  setupInPanel?: boolean;
  prFailures?: PrFailure[];
  send: (cmd: ClientCommand) => void;
}) {
  const [open, setOpen] = useState(false);
  const { session: s } = props;
  const n = s.unmerged ?? 0;
  if (s.workspaceOp) return null;
  if (s.workspace.conflicts?.length) return <ConflictBar session={s} files={s.workspace.conflicts} disabled={props.disabled} send={props.send} />;
  if (!hasUnmerged(s)) return null;
  const files = tx(plural(n, "تعديل ملف واحد", "تعديلات ملفين", "ملفات معدّلة", "ملف معدّل"), n === 1 ? "Changes to 1 file" : `Changes to ${n} files`);
  const where = `unmerged-${s.id}`;
  const checks = props.checks ?? "none";
  const next = nextStep(!props.onReview || !!props.reviewed, checks);
  const cls = (step: DeliveryStep) => (step === next ? "btn small primary" : "btn small");
  const busy = isBusy(s.status) || !!s.planMode;
  const checksWhy = props.disabled ?? (busy ? tx("انتظر نهاية الدور.", "Wait for the turn to end.") : null);
  const checksLabel = { none: tx("افحص", "Run checks"), passed: tx("نجح الفحص", "Checks passed"), failed: tx("فشل الفحص، أعده", "Checks failed, run again"), stale: tx("أعد الفحص", "Run checks again") }[checks];
  const prHref = externalHref(s.workspace.pr?.url);
  return (
    <section className="unmerged-bar" aria-label={tx("تعديلات لم تُضمّ إلى مشروعك", "Changes not in your project yet")}>
      <div className="unmerged-line">
        <IconMerge size={16} />
        <span className="unmerged-text">
          <strong>{files}</strong>{" "}
          {s.workspace.pr
            ? tx("في طلب الدمج، ولم تُضمّ إلى مشروعك بعد.", "are in the pull request, not in your project yet.")
            : tx("لم تُضمّ إلى مشروعك بعد.", "are not in your project yet.")}
        </span>
        <button type="button" className="unmerged-where-btn" aria-expanded={open} aria-controls={where} onClick={() => setOpen((v) => !v)}>
          {tx("أين النسخة؟", "Where is it?")}
        </button>
      </div>
      <div className="unmerged-buttons" role="group" aria-label={tx("خطوات التسليم", "Delivery steps")}>
        {props.onReview && (
          <button type="button" className={cls("review")} data-step="review" {...(next === "review" ? { "aria-current": "step" as const } : {})} disabled={!!props.disabled} title={props.disabled ?? undefined} onClick={props.onReview}>
            {props.reviewed && <IconCheck size={14} />}
            {props.reviewed ? tx("راجعتها", "Reviewed") : tx("راجع", "Review")}
          </button>
        )}
        {props.onOpenChecks && (s.checks ? (
          <span className="unmerged-checking" role="status">
            {tx("جارٍ الفحص", "Running checks")} <bdi dir="ltr">{s.checks.index + 1}/{s.checks.total}</bdi>
            <button type="button" className="btn small" onClick={() => props.send({ type: "stop-checks", sessionId: s.id })}>{tx("إيقاف", "Stop")}</button>
          </span>
        ) : (
          <span className="unmerged-checks">
            <button type="button" className={`${cls("checks")} checks-${checks}`} data-step="checks" {...(next === "checks" ? { "aria-current": "step" as const } : {})} disabled={!!checksWhy} title={checksWhy ?? tx("يشغّل أوامر فحص المشروع (مثل الاختبارات) في نسخة الجلسة", "Runs the project's check commands (such as tests) in the session copy")} onClick={() => props.send({ type: "run-checks", sessionId: s.id })}>
              {checks === "passed" && <IconCheck size={14} />}
              {checksLabel}
            </button>
            {!props.setupInPanel && <button type="button" className="icon-btn small" aria-label={tx("إعداد الفحوص", "Set up checks")} title={tx("إعداد الفحوص", "Set up checks")} onClick={props.onOpenChecks}>
              <IconSettings size={14} />
            </button>}
          </span>
        ))}
        {props.onMerge && (
          <button type="button" className={s.workspace.pr ? "btn small" : cls("deliver")} data-step="merge" {...(next === "deliver" && !s.workspace.pr ? { "aria-current": "step" as const } : {})} disabled={!!props.mergeBlock} title={props.mergeBlock ?? undefined} onClick={props.onMerge}>
            {tx("حفظ ودمج", "Save and merge")}
          </button>
        )}
        {props.onOpenPr && (
          <button type="button" className="btn small" data-step="pr" disabled={!!props.mergeBlock} title={props.mergeBlock ?? tx("يفتح طلب دمج (PR) بأداة gh", "Opens a pull request with gh")} onClick={props.onOpenPr}>
            {s.workspace.pr ? tx("حدّث طلب الدمج", "Update pull request") : tx("طلب دمج (PR)", "Pull request")}
          </button>
        )}
        {prHref && (
          <a className={cls("deliver")} data-step="pr-link" href={externalHref(s.workspace.pr!.url)} target="_blank" rel={EXTERNAL_REL} title={s.workspace.pr!.url}>
            {tx("اعرض الطلب", "View pull request")}
          </a>
        )}
      </div>
      {prHref && <PrChecks sessionId={s.id} status={s.workspace.pr!.status} failures={props.prFailures} auto={s.workspace.pr!.auto} disabled={props.disabled} busy={busy} send={props.send} />}
      {open && (
        <div id={where} className="unmerged-where">
          <span className="muted">{tx("الفرع:", "Branch:")}</span>
          <code dir="ltr" className="mono">{s.workspace.branch}</code>
          <span className="muted">{tx("المجلد:", "Folder:")}</span>
          <code dir="ltr" className="mono">{s.workspace.worktreePath}</code>
          <span className="unmerged-actions">
            {s.workspace.baseBranch && (
              <button
                type="button"
                className="btn small"
                data-step="update"
                disabled={!!props.mergeBlock}
                title={props.mergeBlock ?? tx("يجلب الجديد من الفرع الأصلي إلى نسخة الجلسة. إذا حدث تعارض فسيحله الوكيل فيها، ولن يتغيّر مشروعك.", "Brings what's new on the original branch into the session copy. If there are conflicts, the agent resolves them there; your project doesn't change.")}
                onClick={() => props.send({ type: "update-workspace", sessionId: s.id, lang: isEnglish() ? "en" : "ar" })}
              >
                {tx("حدّث النسخة من", "Update copy from")} <bdi dir="ltr">{s.workspace.baseBranch}</bdi>
              </button>
            )}
            <CopyButton text={s.workspace.worktreePath ?? ""} label={tx("انسخ المسار", "Copy path")} />
            {!isRemoteMode() && (
              <button type="button" className="btn small" disabled={!!props.disabled} title={props.disabled ?? undefined} onClick={() => props.send({ type: "open-folder", sessionId: s.id })}>
                {tx("افتح المجلد", "Open folder")}
              </button>
            )}
          </span>
        </div>
      )}
    </section>
  );
}

const CONFLICT_FILES_SHOWN = 4;

/** تحديث النسخة وقف على تعارض: الدمج مقفول لين ينحل، والوكيل أو المستخدم يحله داخل النسخة */
function ConflictBar(props: { session: SessionInfo; files: string[]; disabled: string | null; send: (cmd: ClientCommand) => void }) {
  const [confirm, setConfirm] = useState(false);
  const { session: s, files } = props;
  const n = files.length;
  const busy = isBusy(s.status);
  const why = props.disabled ?? (busy ? tx("انتظر نهاية الدور.", "Wait for the turn to end.") : null);
  const update = (action?: "resolved" | "cancel") => props.send({ type: "update-workspace", sessionId: s.id, lang: isEnglish() ? "en" : "ar", ...(action ? { action } : {}) });
  return (
    <section className="unmerged-bar conflict" data-step="conflict" aria-label={tx("تعارض في نسخة الجلسة", "Conflicts in the session copy")}>
      <div className="unmerged-line">
        <IconMerge size={16} />
        <span className="unmerged-text">
          <strong>{tx(plural(n, "تعارض في ملف واحد", "تعارض في ملفين", "ملفات فيها تعارض", "ملف فيها تعارض"), n === 1 ? "Conflict in 1 file" : `Conflicts in ${n} files`)}</strong>{" "}
          {busy ? tx("والوكيل يحله داخل نسخة الجلسة.", "and the agent is resolving them in the session copy.") : tx("بين عمل الجلسة وفرعك. لم يتغيّر مشروعك.", "between this session and your branch. Your project hasn't changed.")}
        </span>
      </div>
      <ul className="conflict-files">
        {files.slice(0, CONFLICT_FILES_SHOWN).map((f) => <li key={f}><bdi dir="ltr" className="mono">{f}</bdi></li>)}
        {n > CONFLICT_FILES_SHOWN && <li className="muted">{tx(`و${n - CONFLICT_FILES_SHOWN} غيرها`, `and ${n - CONFLICT_FILES_SHOWN} more`)}</li>}
      </ul>
      {confirm ? (
        <div className="unmerged-buttons" role="group" aria-label={tx("تأكيد إلغاء التحديث", "Confirm cancelling the update")}>
          <span className="unmerged-text">{tx("يضيع حل التعارض وكل تعديل بعد التحديث. عمل الجلسة قبله محفوظ.", "This discards the resolution and every change made since the update. Work from before it is kept.")}</span>
          <button type="button" className="btn small danger" disabled={!!why} title={why ?? undefined} onClick={() => (setConfirm(false), update("cancel"))}>{tx("ألغِ التحديث", "Cancel update")}</button>
          <button type="button" className="btn small" onClick={() => setConfirm(false)}>{tx("رجوع", "Back")}</button>
        </div>
      ) : (
        <div className="unmerged-buttons" role="group" aria-label={tx("حل التعارض", "Resolve conflicts")}>
          <button type="button" className="btn small primary" disabled={!!why || !!s.planMode} title={why ?? (s.planMode ? tx("اخرج من وضع التخطيط أولاً.", "Leave plan mode first.") : undefined)} onClick={() => update()}>{tx("دع الوكيل يحلّه", "Let the agent resolve")}</button>
          <button type="button" className="btn small" disabled={!!why} title={why ?? tx("يتأكد من زوال علامات التعارض، ويفتح المراجعة والدمج", "Checks that the conflict markers are gone, then unlocks review and merge")} onClick={() => update("resolved")}>{tx("حللته بنفسي", "I resolved it")}</button>
          <button type="button" className="btn small" disabled={!!why} title={why ?? undefined} onClick={() => setConfirm(true)}>{tx("ألغِ التحديث…", "Cancel update…")}</button>
        </div>
      )}
    </section>
  );
}

/** تحت رسالة رفض الدمج: كل الملفات أو بعضها ما تغيّر فيها إلا نهايات الأسطر */
export function LineEndingsHint({ info, total }: { info: LineEndingsOnly; total: number }) {
  const all = info.count >= total;
  return (
    <div className="line-endings">
      <p>
        {all
          ? tx("محتوى هذه الملفات لم يتغيّر: الفرق في نهايات الأسطر فقط (CRLF وLF)، وغالباً غيّرها محرر أو أداة.", "The content of these files hasn't changed: only the line endings differ (CRLF and LF), usually because of an editor or tool.")
          : tx(`${plural(info.count, "ملف واحد منها", "ملفان منها", "ملفات منها", "ملف منها")} الفرق فيها في نهايات الأسطر فقط (CRLF وLF)، والبقية تعديلات فعلية.`, `${info.count} of these ${info.count === 1 ? "files differs" : "files differ"} only in line endings (CRLF and LF); the rest are real changes.`)}
      </p>
      {info.command && (
        <>
          <p>{tx("هذا الأمر يعيد نهايات الأسطر كما في آخر commit، ثم جرّب الدمج:", "This command restores the line endings from the last commit; then try merging again:")}</p>
          <div className="line-endings-cmd">
            <code dir="ltr" className="mono">{info.command}</code>
            <CopyButton text={info.command} />
          </div>
        </>
      )}
      <p className="muted">
        {info.attributes
          ? <>{tx("إذا عادت المشكلة، فراجع قواعد هذا الملف في مشروعك:", "If it happens again, check the rules in this file in your project:")} <code dir="ltr" className="mono">.gitattributes</code></>
          : <>{tx("لكي لا تتكرر، أضف إلى مشروعك ملف", "To stop it happening again, add the file")} <code dir="ltr" className="mono">.gitattributes</code> {tx("وفيه السطر", "with the line")} <code dir="ltr" className="mono">* text=auto</code></>}
      </p>
    </div>
  );
}
