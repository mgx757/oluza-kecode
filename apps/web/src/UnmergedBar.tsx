import { useState } from "react";
import type { ClientCommand, LineEndingsOnly, SessionInfo } from "@kecode/shared";
import { plural } from "./chatModel";
import { composerText as tx } from "./composerLocale";
import { isRemoteMode } from "./deviceAuth";
import { CopyButton } from "./EngineUi";
import { IconMerge } from "./icons";

/** فيه تعديلات في نسخة الجلسة ما انضمت للمشروع (علامة القائمة وشريط المحادثة) */
export const hasUnmerged = (s: SessionInfo) => (s.unmerged ?? 0) > 0;

export const unmergedHint = (): string => tx("فيها تعديلات ما انضمت لمشروعك", "Has changes not in your project yet");

/** علامة صغيرة عند اسم المحادثة في القوائم */
export const UnmergedMark = () => (
  <span className="unmerged-mark" role="img" aria-label={unmergedHint()} title={unmergedHint()}>
    <IconMerge size={12} />
  </span>
);

/** شريط فوق مربع الكتابة: شغل الجلسة في نسختها، ومشروعك ما تغيّر لين تحفظ وتدمج */
export function UnmergedBar(props: { session: SessionInfo; mergeBlock: string | null; disabled: string | null; onMerge?: () => void; send: (cmd: ClientCommand) => void }) {
  const [open, setOpen] = useState(false);
  const { session: s } = props;
  const n = s.unmerged ?? 0;
  if (!hasUnmerged(s) || s.workspaceOp) return null;
  const files = tx(plural(n, "تعديل ملف واحد", "تعديلات ملفين", "ملفات متعدّلة", "ملف متعدّل"), n === 1 ? "Changes to 1 file" : `Changes to ${n} files`);
  const where = `unmerged-${s.id}`;
  return (
    <section className="unmerged-bar" aria-label={tx("تعديلات ما انضمت لمشروعك", "Changes not in your project yet")}>
      <div className="unmerged-line">
        <IconMerge size={16} />
        <span className="unmerged-text">
          <strong>{files}</strong>{" "}
          {s.workspace.pr
            ? tx("في طلب الدمج، وما انضمت لمشروعك بعد.", "are in the pull request, not in your project yet.")
            : tx("ما انضمت لمشروعك بعد.", "are not in your project yet.")}
        </span>
        <span className="unmerged-buttons">
          <button type="button" className="btn small" aria-expanded={open} aria-controls={where} onClick={() => setOpen((v) => !v)}>
            {tx("وين النسخة؟", "Where is it?")}
          </button>
          {props.onMerge && (
            <button type="button" className="btn small primary" disabled={!!props.mergeBlock} title={props.mergeBlock ?? undefined} onClick={props.onMerge}>
              {tx("حفظ ودمج", "Save and merge")}
            </button>
          )}
        </span>
      </div>
      {open && (
        <div id={where} className="unmerged-where">
          <span className="muted">{tx("الفرع:", "Branch:")}</span>
          <code dir="ltr" className="mono">{s.workspace.branch}</code>
          <span className="muted">{tx("المجلد:", "Folder:")}</span>
          <code dir="ltr" className="mono">{s.workspace.worktreePath}</code>
          <span className="unmerged-actions">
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

/** تحت رسالة رفض الدمج: كل الملفات أو بعضها ما تغيّر فيها إلا نهايات الأسطر */
export function LineEndingsHint({ info, total }: { info: LineEndingsOnly; total: number }) {
  const all = info.count >= total;
  return (
    <div className="line-endings">
      <p>
        {all
          ? tx("محتوى هالملفات ما تغيّر: الفرق نهايات الأسطر بس (CRLF وLF)، وغالباً غيّرها محرر أو أداة.", "The content of these files hasn't changed: only the line endings differ (CRLF and LF), usually because of an editor or tool.")
          : tx(`${plural(info.count, "ملف واحد منها", "ملفين منها", "ملفات منها", "ملف منها")} الفرق فيها نهايات الأسطر بس (CRLF وLF)، والباقي تعديلات فعلية.`, `${info.count} of these ${info.count === 1 ? "files differs" : "files differ"} only in line endings (CRLF and LF); the rest are real changes.`)}
      </p>
      {info.command && (
        <>
          <p>{tx("هذا الأمر يرجّع نهايات الأسطر مثل آخر commit، وبعده جرّب الدمج:", "This command restores the line endings from the last commit; then try merging again:")}</p>
          <div className="line-endings-cmd">
            <code dir="ltr" className="mono">{info.command}</code>
            <CopyButton text={info.command} />
          </div>
        </>
      )}
      <p className="muted">
        {info.attributes
          ? <>{tx("لو رجعت المشكلة، راجع قواعد هذا الملف في مشروعك:", "If it happens again, check the rules in this file in your project:")} <code dir="ltr" className="mono">.gitattributes</code></>
          : <>{tx("عشان ما تتكرر، أضف لمشروعك ملف", "To stop it happening again, add the file")} <code dir="ltr" className="mono">.gitattributes</code> {tx("فيه السطر", "with the line")} <code dir="ltr" className="mono">* text=auto</code></>}
      </p>
    </div>
  );
}
