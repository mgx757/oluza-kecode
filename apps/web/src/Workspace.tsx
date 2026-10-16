import { useEffect, useState } from "react";
import { ENGINES, type ChangedFile, type CopyInfo, type Engine, type FolderInfo, type GitStatus, type Isolation, type SessionInfo } from "@kecode/shared";
import { DiffView } from "./DiffView";
import { IconClose } from "./icons";
import type { ChangesInfo, FeedItem, UndoConfirm } from "./useServer";

const num = (n: number) => n.toLocaleString("en-US");
const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const filesWord = (n: number) => (n === 1 ? "ملف" : "ملفات");

const STATUS_LABEL: Record<ChangedFile["status"], string> = { added: "جديد", modified: "معدّل", deleted: "محذوف" };

/** نافذة صغيرة عامة بنفس شكل متصفح المجلدات */
function Modal(props: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={props.onClose}>
      <div className={`modal ws-modal ${props.wide ? "wide" : ""}`} role="dialog" aria-label={props.title} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong>{props.title}</strong>
          <button className="icon-btn ghost-icon" aria-label="إغلاق" onClick={props.onClose}>
            <IconClose />
          </button>
        </div>
        {props.children}
      </div>
    </div>
  );
}

/** «ملفات تنسخ للنسخة»: اقتراح لمشروع بدون إعداد، أو الملفات المضبوطة مع رابط تعديل */
function CopySection(props: { copy: CopyInfo; copyNow: boolean; onCopyNow: (v: boolean) => void; onSave: (patterns: string[]) => void }) {
  const { copy } = props;
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState(copy.patterns.join("\n"));
  // رد الخادم بعد الحفظ: نقفل المحرّر لو انقبلت الأنماط، ونخليه مفتوح مع السبب لو انرفضت
  useEffect(() => {
    if (!saving) {
      if (!editing) setDraft(copy.patterns.join("\n"));
      return;
    }
    setSaving(false);
    setEditing(!!copy.error);
  }, [copy]); // eslint-disable-line react-hooks/exhaustive-deps

  const editor = editing ? (
    <div className="copy-editor">
      <label className="ws-label" htmlFor="copy-patterns">
        الأنماط (نمط في كل سطر، نسبةً لجذر المشروع)
      </label>
      <textarea id="copy-patterns" className="ws-textarea" dir="ltr" rows={4} value={draft} placeholder={".env\n.env.local\n**/.env"} onChange={(e) => setDraft(e.target.value)} />
      <small className="ws-muted">
        * أي حروف داخل المجلد، ** أي عمق، ? حرف واحد. ممنوع .. والمسارات المطلقة ومجلد .git، والروابط الرمزية اللي تطلع برا المشروع ما تنتسخ. الإعداد ينحفظ في مجلد بيانات Kecode، مو داخل مشروعك.
      </small>
      {copy.error && <p className="form-error">{copy.error}</p>}
      <div className="modal-actions">
        <button className="ghost small" onClick={() => { setEditing(false); setDraft(copy.patterns.join("\n")); }}>
          إلغاء
        </button>
        <button
          className="primary small"
          disabled={saving}
          onClick={() => {
            setSaving(true);
            props.onSave(draft.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
          }}
        >
          {saving ? "جاري الحفظ…" : "حفظ"}
        </button>
      </div>
    </div>
  ) : null;

  if (copy.configured) {
    return (
      <div className="copy-box">
        <strong>ملفات تنسخ للنسخة</strong>
        {copy.files.length ? (
          <ul className="copy-list" dir="ltr">
            {copy.files.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        ) : (
          <small className="ws-muted">{copy.patterns.length ? "ما لقيت ملفات تطابق الأنماط الحين." : "ما فيه ملفات مضبوطة للنسخ."}</small>
        )}
        {!editing && (
          <button className="link-btn" onClick={() => setEditing(true)}>
            تعديل الإعداد
          </button>
        )}
        {editor}
        {copy.error && !editing && <p className="form-error">{copy.error}</p>}
      </div>
    );
  }
  return (
    <div className="copy-box">
      {copy.suggested.length > 0 ? (
        <>
          <label className="copy-check">
            <input type="checkbox" checked={props.copyNow} onChange={(e) => props.onCopyNow(e.target.checked)} />
            <span>
              <strong>انسخ هالملفات للنسخة؟</strong>
              <small className="ws-muted">نسخة الجلسة تبدأ من آخر commit، فملفات مثل .env ما تنتقل معها وما يقدر الوكيل يشغّل المشروع بدونها.</small>
            </span>
          </label>
          <ul className="copy-list" dir="ltr">
            {copy.suggested.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
          <p className="ws-warn">هذا يكرر أسرارك (مفاتيح وكلمات مرور) في مجلد ثاني على جهازك، داخل مجلد بيانات Kecode، وتبقى فيه حتى تنحذف النسخة. وإذا اخترت «نعم» ننسخها دائماً في هذا المشروع إلى أن تغيّر الإعداد.</p>
        </>
      ) : (
        <small className="ws-muted">ما لقيت ملفات .env* غير محفوظة في git لنسخها.</small>
      )}
      {!editing && (
        <button className="link-btn" onClick={() => setEditing(true)}>
          ضبط ملفات تنسخ للنسخة…
        </button>
      )}
      {editor}
    </div>
  );
}

/** نافذة بدء الجلسة: المجلد والمحرّك، ونسخة مستقلة (الافتراضي) أو العمل مباشرة في المجلد */
export function StartDialog(props: {
  dir: string;
  engine: Engine;
  info: FolderInfo | null;
  git?: GitStatus;
  onStart: (isolation: Isolation, copyFiles?: string[]) => void;
  onSaveCopy: (patterns: string[]) => void;
  onClose: () => void;
}) {
  const { info } = props;
  const [isolation, setIsolation] = useState<Isolation>("worktree");
  /** وافق على نسخ الملفات المقترحة (افتراضياً لا: هذا نسخ أسرار) */
  const [copyNow, setCopyNow] = useState(false);
  // المجلد مو git: العمل المباشر هو الخيار الوحيد
  useEffect(() => {
    if (info) setIsolation(info.git ? "worktree" : "direct");
  }, [info?.git]); // eslint-disable-line react-hooks/exhaustive-deps
  const label = ENGINES.find((e) => e.id === props.engine)?.label ?? props.engine;
  return (
    <Modal title="جلسة جديدة" onClose={props.onClose}>
      <div className="ws-body">
        <div className="ws-row">
          <span className="ws-label">المجلد</span>
          <bdi dir="ltr" className="ws-path">{props.dir}</bdi>
        </div>
        <div className="ws-row">
          <span className="ws-label">المحرّك</span>
          <span>{label}</span>
        </div>
        {!info ? (
          <p className="ws-muted">جاري فحص المجلد…</p>
        ) : (
          <>
            <label className={`ws-choice ${info.git ? "" : "disabled"}`}>
              <input type="radio" name="isolation" checked={isolation === "worktree"} disabled={!info.git} onChange={() => setIsolation("worktree")} />
              <span>
                <strong>نسخة مستقلة (worktree)</strong>
                <small>
                  الجلسة تشتغل في نسخة خاصة بفرع جديد من <bdi dir="ltr">{info.branch ?? "HEAD"}</bdi>، فما تتصادم مع جلسات ثانية ولا مع شغلك. بالنهاية تختار «حفظ ودمج» أو «حذف النسخة».
                </small>
              </span>
            </label>
            <label className="ws-choice">
              <input type="radio" name="isolation" checked={isolation === "direct"} onChange={() => setIsolation("direct")} />
              <span>
                <strong>العمل مباشرة في المجلد</strong>
                <small>التعديلات تصير على ملفاتك نفسها، وجلستين على نفس المجلد ممكن يتصادمون.</small>
              </span>
            </label>
            {!info.git && (
              <p className="ws-note">
                {info.reason ?? "المجلد مو مستودع git."} الجلسة بتشتغل مباشرة في المجلد، والعزل والتراجع عن أوامر shell غير متوفرين.
              </p>
            )}
            {info.git && isolation === "worktree" && !!info.dirtyFiles && (
              <p className="ws-warn">
                تنبيه: المجلد الأصلي فيه {num(info.dirtyFiles)} {filesWord(info.dirtyFiles)} معدّلة أو غير محفوظة (بدون commit). نسخة الجلسة تبدأ من آخر commit، فهذي التعديلات <strong>ما بتكون موجودة</strong> فيها. لو تبيها، احفظها (commit) أولاً أو اختر العمل مباشرة.
              </p>
            )}
            {info.git && !info.branch && isolation === "worktree" && <p className="ws-warn">المجلد على HEAD منفصل (بدون فرع)، فما راح يكون فيه «دمج» تلقائي؛ الفرع يبقى لك تدمجه بنفسك.</p>}
            {info.git && isolation === "worktree" && info.copy && <CopySection copy={info.copy} copyNow={copyNow} onCopyNow={setCopyNow} onSave={props.onSaveCopy} />}
          </>
        )}
      </div>
      <div className="modal-foot">
        <span />
        <div className="modal-actions">
          <button className="ghost" onClick={props.onClose}>
            إلغاء
          </button>
          <button
            className="primary"
            disabled={!info}
            onClick={() => props.onStart(isolation, isolation === "worktree" && copyNow && info?.copy && !info.copy.configured ? info.copy.suggested : undefined)}
          >
            ابدأ الجلسة
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** ملف واحد متغيّر: حالته ومساره ثم الـ diff (أو سبب عدم عرضه) */
export function ChangedFileView({ file }: { file: ChangedFile }) {
  return (
    <div className="edit-file">
      <div className="edit-file-head">
        <span className={`chg-badge ${file.status}`}>{STATUS_LABEL[file.status]}</span>
        <span className="card-sub" dir="ltr">{file.path}</span>
      </div>
      {file.binary ? (
        <div className="edit-truncated">ملف ثنائي؛ ما نعرض محتواه.</div>
      ) : file.truncated ? (
        <div className="edit-truncated">الملف كبير، فما نعرض محتواه هنا.</div>
      ) : (
        <DiffView before={file.before} after={file.after} />
      )}
    </div>
  );
}

/** لوحة التغييرات: كل ما تغيّر في النسخة مقارنة بنقطة البداية */
export function ChangesPanel(props: { changes?: ChangesInfo; loading: boolean; onRefresh: () => void; onClose: () => void }) {
  const files = props.changes?.files ?? [];
  return (
    <section className="changes-panel">
      <div className="changes-head">
        <strong>التغييرات {props.changes && !props.changes.error ? `(${num(files.length)})` : ""}</strong>
        <span className="ws-muted">مقارنة بنقطة بداية الجلسة، وتشمل غير المحفوظ</span>
        <div className="changes-actions">
          <button className="ghost small" disabled={props.loading} onClick={props.onRefresh}>
            {props.loading ? "جاري التحديث…" : "تحديث"}
          </button>
          <button className="icon-btn ghost-icon" aria-label="إغلاق" onClick={props.onClose}>
            <IconClose />
          </button>
        </div>
      </div>
      {props.changes?.error && <p className="form-error">{props.changes.error}</p>}
      {props.changes && !props.changes.error && !files.length && <p className="ws-muted pad">ما فيه تغييرات بعد.</p>}
      <div className="changes-list">
        {files.map((f) => (
          <ChangedFileView key={f.path} file={f} />
        ))}
      </div>
    </section>
  );
}

/** رسالة commit مقترحة من أسماء الملفات */
export function suggestMessage(files: ChangedFile[]): string {
  if (!files.length) return "تعديلات جلسة Kecode";
  const names = files.slice(0, 3).map((f) => baseName(f.path));
  return `تعديل ${names.join("، ")}${files.length > 3 ? ` و${files.length - 3} ملفات أخرى` : ""}`;
}

/** «حفظ ودمج»: رسالة الـ commit (مع اقتراح) وتأكيد */
export function MergeDialog(props: { session: SessionInfo; changes?: ChangesInfo; onMerge: (message: string) => void; onClose: () => void }) {
  const ws = props.session.workspace;
  const files = props.changes?.files;
  const [message, setMessage] = useState("");
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (files && !touched) setMessage(suggestMessage(files));
  }, [files, touched]);
  return (
    <Modal title="حفظ ودمج" onClose={props.onClose}>
      <div className="ws-body">
        <p>
          بنسوي commit لكل تغييرات النسخة في الفرع <bdi dir="ltr">{ws.branch}</bdi>، ثم ندمجه في <bdi dir="ltr">{ws.baseBranch}</bdi> داخل المجلد الأصلي.
        </p>
        <p className="ws-muted">
          الدمج ما يصير إلا والمجلد الأصلي على نفس الفرع وبدون تعديلات على ملفاتك المتتبَّعة (الملفات الجديدة غير المتتبَّعة ما تمنعه، إلا لو الدمج بيكتب فوق واحد منها: نرفض ونوريك أسماءها). لو صار تعارض نلغي الدمج والمجلد الأصلي يرجع زي ما كان. بعد الدمج تنحذف النسخة وتنتهي الجلسة.
        </p>
        {files ? <p>{files.length ? `${num(files.length)} ${filesWord(files.length)} تغيّرت.` : "ما فيه تغييرات غير محفوظة في النسخة."}</p> : <p className="ws-muted">جاري حساب التغييرات…</p>}
        <label className="ws-label" htmlFor="commit-msg">
          رسالة الـ commit
        </label>
        <textarea
          id="commit-msg"
          className="ws-textarea"
          dir="auto"
          rows={3}
          value={message}
          onChange={(e) => {
            setTouched(true);
            setMessage(e.target.value);
          }}
        />
      </div>
      <div className="modal-foot">
        <span />
        <div className="modal-actions">
          <button className="ghost" onClick={props.onClose}>
            إلغاء
          </button>
          <button className="primary" disabled={!message.trim()} onClick={() => props.onMerge(message.trim())}>
            حفظ ودمج
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** حذف جلسة نسختها لسا موجودة: نبقي النسخة أو نحذفها معها */
export function DeleteDialog(props: { session: SessionInfo; onKeep: () => void; onDiscard: () => void; onClose: () => void }) {
  const ws = props.session.workspace;
  return (
    <Modal title="حذف الجلسة" onClose={props.onClose}>
      <div className="ws-body">
        <p>
          سجل الجلسة بينحذف. نسختها (worktree) لسا موجودة على الفرع <bdi dir="ltr">{ws.branch}</bdi>: وش نسوي فيها؟
        </p>
        <p className="ws-muted">
          «إبقاء النسخة» يخلي المجلد والفرع زي ما هم (تقدر تدمجه بنفسك لاحقاً). «حذف النسخة» يحذفهم، ولو فيه تغييرات ما اندمجت بنسألك مرة ثانية.
        </p>
        <bdi dir="ltr" className="ws-path">{ws.worktreePath}</bdi>
      </div>
      <div className="modal-foot">
        <button className="ghost" onClick={props.onClose}>
          إلغاء
        </button>
        <div className="modal-actions">
          <button className="ghost" onClick={props.onKeep}>
            حذف الجلسة وإبقاء النسخة
          </button>
          <button className="reject" onClick={props.onDiscard}>
            حذف الجلسة والنسخة
          </button>
        </div>
      </div>
    </Modal>
  );
}

const SHELL_NOTE: Record<Exclude<Extract<FeedItem, { kind: "shell" }>["note"], "changed">, string> = {
  slow: "أخذ تصوير الملفات أكثر من 5 ثواني (المستودع كبير)، فتخطّينا المقارنة لهذا الأمر: ما نعرف وش غيّر.",
  "not-git": "المجلد مو مستودع git، فما نقدر نعرف وش غيّر هذا الأمر في الملفات ولا نتراجع عنه.",
  failed: "تعذّرت مقارنة الملفات لهذا الأمر",
};

/** بطاقة «هذا الأمر غيّر هالملفات» مع diff لكل ملف وزر تراجع */
export function ShellCard({ item, onUndo, disabled }: { item: Extract<FeedItem, { kind: "shell" }>; onUndo: () => void; disabled?: boolean }) {
  if (item.note !== "changed") {
    return (
      <div className="card shell-card muted">
        <div className="card-head">
          <div>
            <strong>تغييرات الأمر غير معروفة</strong>
            <span className="card-sub" dir="ltr">{item.command}</span>
          </div>
        </div>
        <div className="edit-truncated">
          {SHELL_NOTE[item.note]}
          {item.message ? `: ${item.message}` : ""}
        </div>
      </div>
    );
  }
  const undone = item.undo?.ok;
  return (
    <div className={`card shell-card ${undone ? "undone" : ""}`}>
      <div className="card-head">
        <div>
          <strong>
            هذا الأمر غيّر {num(item.files.length)} {filesWord(item.files.length)}
          </strong>
          <span className="card-sub" dir="ltr">{item.command}</span>
        </div>
        {undone && <span className="badge cancelled">تم التراجع</span>}
      </div>
      {item.files.map((f) => (
        <ChangedFileView key={f.path} file={f} />
      ))}
      <div className="shell-foot">
        <small className="ws-muted">الملفات المتجاهلة في .gitignore ما تظهر هنا ولا يشملها التراجع.</small>
        {item.undo && !item.undo.ok && <small className="error-text">{item.undo.message}</small>}
        {undone && item.undo?.message && <small className="ws-muted">{item.undo.message}</small>}
        {!undone && (
          <button className="reject small" disabled={disabled} title="يفتح تأكيداً فيه الملفات اللي بترجع" onClick={onUndo}>
            تراجع
          </button>
        )}
      </div>
    </div>
  );
}

/** تأكيد التراجع عن أمر: كل الملفات، وتحذير على اللي تغيّرت بعد الأمر (التراجع بيمسح تغييراتها الجديدة) */
export function UndoDialog(props: { confirm: UndoConfirm; onConfirm: () => void; onClose: () => void }) {
  const { files, changed } = props.confirm;
  const changedSet = new Set(changed);
  return (
    <Modal title="التراجع عن الأمر" onClose={props.onClose}>
      <div className="ws-body">
        <p>
          ترجيع {num(files.length)} {filesWord(files.length)} لحالتها قبل هذا الأمر: المعدّل والمحذوف يرجع، والجديد ينحذف.
        </p>
        {changed.length > 0 && (
          <p className="ws-warn">
            انتبه: {num(changed.length)} {filesWord(changed.length)} من هذي <strong>تغيّرت بعد الأمر</strong> (الوكيل أو أنت عدّلتها)، والتراجع بيمسح التغييرات الجديدة.
          </p>
        )}
        <ul className="undo-list">
          {files.map((f) => (
            <li key={f} className={changedSet.has(f) ? "changed" : ""}>
              <bdi dir="ltr">{f}</bdi>
              {changedSet.has(f) && <small className="ws-warn-text"> هذا الملف تغيّر بعد الأمر، والتراجع بيمسح التغييرات الجديدة</small>}
            </li>
          ))}
        </ul>
      </div>
      <div className="modal-foot">
        <span />
        <div className="modal-actions">
          <button className="ghost" onClick={props.onClose}>
            إلغاء
          </button>
          <button className="reject" onClick={props.onConfirm}>
            {changed.length ? "تراجع وامسح التغييرات الجديدة" : "تراجع"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** نتيجة «تثبيت الحزم»: النجاح أو الفشل، والمخرجات مقطوعة (آخر جزء) */
export function InstallCard({ item }: { item: Extract<FeedItem, { kind: "install" }> }) {
  return (
    <div className={`card install-card ${item.ok ? "ok" : "bad"}`}>
      <div className="card-head">
        <div>
          <strong>{item.ok ? "تم تثبيت الحزم" : "فشل تثبيت الحزم"}</strong>
          <span className="card-sub" dir="ltr">{item.command}</span>
        </div>
        <span className={`badge ${item.ok ? "approved" : "rejected"}`}>{item.ok ? "نجاح" : "فشل"}</span>
      </div>
      {item.message && <div className="edit-truncated">{item.message}</div>}
      {item.output && (
        <details open={!item.ok}>
          <summary className="ws-muted">المخرجات (آخر جزء)</summary>
          <pre className="tool-input install-output" dir="ltr">{item.output}</pre>
        </details>
      )}
    </div>
  );
}
