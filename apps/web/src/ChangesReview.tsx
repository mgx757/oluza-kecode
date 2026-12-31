/**
 * نافذة «مراجعة التغييرات»: كل ملفات نسخة الجلسة كاملة في مكان واحد، بنفس الشكل في كل التصاميم.
 * الملاحظات على الأسطر تنجمع وتروح للوكيل رسالة وحدة، وتبقى محفوظة لو انقفلت النافذة قبل الإرسال.
 */
import { useMemo, useState } from "react";
import type { ChangedFile, SessionInfo } from "@seework/shared";
import { DiffStats, DiffView, NoteCard } from "./DiffView";
import { Modal } from "./Modal";
import { plural } from "./chatModel";
import { composerText as tx, serverText } from "./composerLocale";
import { diffCounts, notesMessage, putNote, type LineNote } from "./diffModel";
import { IconRetry } from "./icons";
import { lsGet, lsSet } from "./sessionUi";
import type { ChangesInfo } from "./useServer";
import { statusLetter, statusName } from "./Workspace";

const SPLIT_KEY = "seework.diffSplit";

export const fileCount = (n: number) => tx(plural(n, "ملف واحد", "ملفان", "ملفات", "ملف"), n === 1 ? "1 file" : `${n} files`);
const noteCount = (n: number) => tx(plural(n, "ملاحظة واحدة", "ملاحظتان", "ملاحظات", "ملاحظة"), n === 1 ? "1 comment" : `${n} comments`);

/** الملفات المتعارضة أول القائمة: هي اللي تحتاج عين المستخدم قبل غيرها */
export function orderFiles(files: readonly ChangedFile[], first: readonly string[] = []): ChangedFile[] {
  if (!first.length) return [...files];
  const wanted = new Set(first);
  return [...files.filter((f) => wanted.has(f.path)), ...files.filter((f) => !wanted.has(f.path))];
}

export function ChangesReviewDialog(props: {
  session: SessionInfo;
  changes?: ChangesInfo;
  loading: boolean;
  notes: readonly LineNote[];
  onNotes: (notes: LineNote[]) => void;
  /** يرسل الملاحظات كرسالة؛ false = ما انرسلت (النافذة والملاحظات تبقى) */
  onSend: (text: string) => boolean;
  /** سبب تعطيل الإرسال؛ null = متاح */
  sendBlock: string | null;
  /** الوكيل شغّال: الرسالة تدخل قائمة الانتظار */
  queued: boolean;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const conflicts = props.session.workspace.resolved;
  const files = useMemo(() => orderFiles(props.changes?.files ?? [], conflicts), [props.changes?.files, conflicts]);
  const stats = useMemo(() => new Map(files.map((f) => [f.path, f.binary || f.truncated ? null : diffCounts(f.before, f.after)])), [files]);
  const [picked, setPicked] = useState<string | null>(null);
  const [split, setSplitState] = useState(() => lsGet(SPLIT_KEY) === "1");
  const setSplit = (v: boolean) => {
    setSplitState(v);
    lsSet(SPLIT_KEY, v ? "1" : "0");
  };
  // العرض الضيق ما يكفي عمودين (وزر التبديل مخفي فيه)
  const narrow = typeof window !== "undefined" && !!window.matchMedia?.("(max-width: 767px)").matches;
  const at = Math.max(0, files.findIndex((f) => f.path === picked));
  const file = files[at];
  const { notes } = props;
  const countIn = (path: string) => notes.filter((n) => n.path === path).length;
  /** ملاحظات سطرها ما عاد موجوداً (الوكيل عدّل الملف بعدها): تبقى ظاهرة فوق، وما تضيع بصمت */
  const orphans = useMemo(() => {
    const own = notes.filter((n) => n.path === file?.path);
    if (!own.length || !file) return [];
    const after = file.after.split("\n");
    const before = file.before.split("\n");
    return own.filter((n) => (n.side === "new" ? after : before)[n.line - 1]?.replace(/\r$/, "") !== n.code.replace(/\r$/, ""));
  }, [notes, file]);
  /** ملاحظات على ملفات ما عادت في القائمة أصلاً */
  const lost = notes.filter((n) => props.changes && !files.some((f) => f.path === n.path));
  const go = (step: number) => files[at + step] && setPicked(files[at + step]!.path);

  return (
    <Modal title={tx("مراجعة التغييرات", "Review changes")} onClose={props.onClose} className="changes-review">
      <div className="modal-body changes-review-body">
        {props.changes?.error ? (
          <p className="form-error" role="alert">{serverText(props.changes.error)}</p>
        ) : !props.changes ? (
          <p className="muted" role="status">{tx("جارٍ حساب التغييرات…", "Counting changes…")}</p>
        ) : !files.length ? (
          <p className="muted">{tx("لا توجد تغييرات بعد.", "No changes yet.")}</p>
        ) : (
          <>
            <nav className="changes-review-files" aria-label={tx("الملفات المتغيّرة", "Changed files")}>
              <ul>
                {files.map((f) => {
                  const s = stats.get(f.path);
                  const n = countIn(f.path);
                  return (
                    <li key={f.path}>
                      <button type="button" aria-current={f === file ? "true" : undefined} title={f.path} onClick={() => setPicked(f.path)}>
                        <span className={`file-letter ${f.status}`} title={statusName(f.status)} aria-label={statusName(f.status)}>{statusLetter(f.status)}</span>
                        <span className="path-end mono" dir="rtl"><bdi dir="ltr">{f.path}</bdi></span>
                        {conflicts?.includes(f.path) && <span className="changes-review-tag">{tx("كان هناك تعارض", "Had a conflict")}</span>}
                        {n > 0 && <span className="changes-review-tag" aria-label={noteCount(n)}>{n}</span>}
                        {s && <DiffStats {...s} />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </nav>
            {file && (
              <section className="changes-review-file" aria-label={file.path}>
                <header>
                  <bdi dir="ltr" className="mono">{file.path}</bdi>
                  <span className="changes-review-tools">
                    <button type="button" className="btn small" disabled={at === 0} onClick={() => go(-1)}>{tx("السابق", "Previous")}</button>
                    <button type="button" className="btn small" disabled={at >= files.length - 1} onClick={() => go(1)}>{tx("التالي", "Next")}</button>
                    <button type="button" className="btn small changes-review-split" aria-pressed={split} onClick={() => setSplit(!split)}>{tx("جنباً إلى جنب", "Side by side")}</button>
                    <button type="button" className="icon-btn small" aria-label={tx("تحديث التغييرات", "Refresh changes")} title={tx("تحديث", "Refresh")} disabled={props.loading} onClick={props.onRefresh}>
                      <IconRetry size={16} />
                    </button>
                  </span>
                </header>
                {orphans.map((n) => (
                  <div key={`${n.side}:${n.line}`} className="changes-review-orphan">
                    <span className="muted small-text">{tx(`تغيّر السطر ${n.line} بعد ملاحظتك عليه:`, `Line ${n.line} changed after your comment:`)}</span>
                    <NoteCard note={n} onDelete={() => props.onNotes(putNote(notes, { ...n, text: "" }))} />
                  </div>
                ))}
                {file.binary ? (
                  <p className="card-note">{tx("ملف ثنائي: لا يُعرض محتواه.", "Binary file: its content can't be shown.")}</p>
                ) : file.truncated ? (
                  <p className="card-note">{tx("الملف أكبر من حد العرض. افتحه من مجلد النسخة لمراجعته.", "This file is too large to show. Open it from the copy's folder to review it.")}</p>
                ) : (
                  <DiffView
                    key={file.path}
                    before={file.before}
                    after={file.after}
                    split={split && !narrow}
                    notes={{ notes: notes.filter((n) => n.path === file.path), onNote: (spot, text) => props.onNotes(putNote(notes, { path: file.path, ...spot, text })) }}
                  />
                )}
              </section>
            )}
          </>
        )}
      </div>
      <footer className="modal-foot changes-review-foot">
        <span className="muted small-text" role="status">
          {notes.length
            ? tx(`${noteCount(notes.length)} جاهزة للإرسال${lost.length ? ` (${lost.length} على ملفات عادت إلى أصلها)` : ""}`, `${noteCount(notes.length)} ready to send${lost.length ? ` (${lost.length} on files that are no longer changed)` : ""}`)
            : tx("اضغط رقم أي سطر للتعليق عليه.", "Click a line number to comment on it.")}
        </span>
        <button type="button" className="btn" onClick={props.onClose}>{tx("إغلاق", "Close")}</button>
        <button
          type="button"
          className="btn primary"
          disabled={!notes.length || !!props.sendBlock}
          title={props.sendBlock ?? undefined}
          onClick={() => {
            if (!props.onSend(notesMessage(notes))) return;
            props.onNotes([]);
            props.onClose();
          }}
        >
          {props.queued ? tx("أضفها إلى الانتظار", "Add to queue") : tx("أرسلها إلى الوكيل", "Send to the agent")}
        </button>
      </footer>
    </Modal>
  );
}
