import { useEffect, useMemo, useRef, useState } from "react";
import { ENGINES, modelLabel, type ChangedFile, type ClientCommand, type CopyInfo, type Engine, type FolderInfo, type GitStatus, type Isolation, type ModelChoice, type SessionInfo } from "@seework/shared";
import { DiffStats, DiffView, diffCounts } from "./DiffView";
import { stateLabel } from "./EngineUi";
import { IconChevron, IconChevronStart, IconClose, IconRetry, IconTerminal, IconWarn } from "./icons";
import { Modal } from "./Modal";
import { activeWorktree, num } from "./sessionUi";
import { localModel } from "./models";
import type { ChangesInfo, EnginesInfo, FeedItem, RewindConfirm, UndoConfirm } from "./useServer";
import { composerText as tx, pick, serverText } from "./composerLocale";

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const filesWord = (n: number) => (n === 1 ? tx("ملف", "file") : tx("ملفات", "files"));

const STATUS_LETTERS: Record<ChangedFile["status"], [string, string]> = { added: ["ج", "A"], modified: ["ع", "M"], deleted: ["ح", "D"] };
export const statusLetter = (s: ChangedFile["status"]) => tx(...STATUS_LETTERS[s]);
const STATUS_NAMES: Record<ChangedFile["status"], [string, string]> = { added: ["جديد", "Added"], modified: ["معدّل", "Modified"], deleted: ["محذوف", "Deleted"] };
export const statusName = (s: ChangedFile["status"]) => tx(...STATUS_NAMES[s]);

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
      <label className="field-label" htmlFor="copy-patterns">
        {tx("الأنماط (نمط في كل سطر، نسبةً لجذر المشروع)", "Patterns (one per line, relative to the project root)")}
      </label>
      <textarea id="copy-patterns" className="textarea mono" dir="ltr" rows={4} value={draft} placeholder={".env\n.env.local\n**/.env"} onChange={(e) => setDraft(e.target.value)} />
      <small className="muted">
        {tx("* أي حروف داخل المجلد، ** أي عمق، ? حرف واحد. يُمنع .. والمسارات المطلقة ومجلد .git، والروابط الرمزية التي تشير إلى خارج المشروع لا تُنسخ. يُحفظ الإعداد في مجلد بيانات SeeWork، وليس داخل مشروعك.", "* any characters within a folder, ** any depth, ? one character. .., absolute paths and the .git folder are not allowed, and symlinks that point outside the project are not copied. The setting is saved in SeeWork's data folder, not inside your project.")}
      </small>
      {copy.error && <p className="form-error">{serverText(copy.error)}</p>}
      <div className="modal-actions">
        <button
          type="button"
          className="btn small"
          onClick={() => {
            setEditing(false);
            setDraft(copy.patterns.join("\n"));
          }}
        >
          {tx("إلغاء", "Cancel")}
        </button>
        <button
          type="button"
          className="btn primary small"
          disabled={saving}
          onClick={() => {
            setSaving(true);
            props.onSave(draft.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
          }}
        >
          {saving ? tx("جارٍ الحفظ…", "Saving…") : tx("حفظ", "Save")}
        </button>
      </div>
    </div>
  ) : null;

  if (copy.configured) {
    return (
      <div className="box">
        <strong>{tx("ملفات تُنسخ إلى النسخة", "Files copied into the copy")}</strong>
        {copy.files.length ? (
          <ul className="copy-list" dir="ltr">
            {copy.files.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        ) : (
          <small className="muted">{copy.patterns.length ? tx("لم أجد ملفات تطابق الأنماط الآن.", "No files match the patterns right now.") : tx("لا توجد ملفات مضبوطة للنسخ.", "No files are set to be copied.")}</small>
        )}
        {!editing && (
          <button type="button" className="link-btn" onClick={() => setEditing(true)}>
            {tx("تعديل الإعداد", "Edit setting")}
          </button>
        )}
        {editor}
        {copy.error && !editing && <p className="form-error">{serverText(copy.error)}</p>}
      </div>
    );
  }
  return (
    <div className="box">
      {copy.suggested.length > 0 ? (
        <>
          <label className="check">
            <input type="checkbox" checked={props.copyNow} onChange={(e) => props.onCopyNow(e.target.checked)} />
            <span>
              <strong>{tx("هل تريد نسخ هذه الملفات إلى النسخة؟", "Copy these files into the copy?")}</strong>
              <small className="muted block">{tx("تبدأ نسخة الجلسة من آخر commit، فملفات مثل .env لا تنتقل معها ولا يستطيع الوكيل تشغيل المشروع بدونها.", "The session copy starts from the last commit, so files like .env don't come along and the agent can't run the project without them.")}</small>
            </span>
          </label>
          <ul className="copy-list" dir="ltr">
            {copy.suggested.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
          <small className="muted">{tx("هذا يكرر أسرارك (مفاتيح وكلمات مرور) في مجلد آخر على جهازك، داخل مجلد بيانات SeeWork، وتبقى فيه حتى تُحذف النسخة. وإذا اخترت «نعم» فسننسخها دائماً في هذا المشروع إلى أن تغيّر الإعداد.", "This duplicates your secrets (keys and passwords) into another folder on your device, inside SeeWork's data folder, until the copy is deleted. If you choose yes, they are always copied for this project until you change the setting.")}</small>
        </>
      ) : (
        <small className="muted">{tx("لم أجد ملفات .env* غير محفوظة في git لنسخها.", "No untracked .env* files found to copy.")}</small>
      )}
      {!editing && (
        <button type="button" className="link-btn" onClick={() => setEditing(true)}>
          {tx("ضبط الملفات التي تُنسخ إلى النسخة…", "Set files to copy…")}
        </button>
      )}
      {editor}
    </div>
  );
}

/** حالة بطاقة المحرّك في نافذة الجلسة الجديدة: هل يُختار، ونصها الفرعي */
function engineChoice(e: (typeof ENGINES)[number], engines: EnginesInfo | null) {
  const st = engines?.statuses.find((x) => x.engine === e.id);
  if (!e.available) return { selectable: false, sub: tx("قريباً", "Coming soon") };
  const blocked = st?.state === "not-installed" || st?.state === "needs-login" || st?.state === "needs-api-key" || st?.state === "unsupported";
  // محرّك بروتوكوله تجريبي (Codex) ما يُختار إلا لما الفحص يقول جاهز
  const selectable = !blocked && (!e.requiresReady || st?.state === "ready");
  if (!st) return { selectable, sub: tx("جارٍ الفحص…", "Checking…") };
  return { selectable, sub: st.state === "ready" ? tx(`متصل · ${e.reportsCost ? "بالدولار" : "ضمن اشتراكك"}`, `Connected · ${e.reportsCost ? "billed in USD" : "included in your plan"}`) : stateLabel(st.state) };
}

/** نافذة بدء الجلسة: المجلد والمحرّك، ونسخة مستقلة (الافتراضي) أو العمل مباشرة في المجلد */
export function StartDialog(props: {
  dir: string;
  engine: Engine;
  info: FolderInfo | null;
  git?: GitStatus;
  engines: EnginesInfo | null;
  onStart: (isolation: Isolation, copyFiles?: string[]) => void;
  onSaveCopy: (patterns: string[]) => void;
  onPickFolder: () => void;
  onPickEngine: (e: Engine) => void;
  /** نموذج الجلسة (للمحرّكات اللي تدعم اختياره) */
  model: string;
  models: ModelChoice[];
  onPickModel: (m: string) => void;
  onClose: () => void;
  /** يركّز زر «بدء الجلسة» لما تجهز المعلومات (للفتح من ?cwd=) */
  focusStart?: boolean;
}) {
  const { info } = props;
  const startBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (props.focusStart && info) startBtn.current?.focus();
  }, [props.focusStart, info]);
  const engineModels = !!ENGINES.find((e) => e.id === props.engine)?.models;
  const modelOptions = (props.models.some((m) => m.value === props.model) ? props.models : [{ value: props.model, label: modelLabel(props.model, props.models) }, ...props.models]).map(localModel);
  const [isolation, setIsolation] = useState<Isolation>("worktree");
  /** وافق على نسخ الملفات المقترحة (افتراضياً لا: هذا نسخ أسرار) */
  const [copyNow, setCopyNow] = useState(false);
  // المجلد مو git: العمل المباشر هو الخيار الوحيد
  useEffect(() => {
    if (info) setIsolation(info.git ? "worktree" : "direct");
  }, [info?.git]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal title={tx("جلسة جديدة", "New session")} onClose={props.onClose} className="ns">
      <div className="modal-body">
        <div className="field">
          <label className="field-label" htmlFor="ns-dir">
            {tx("مجلد المشروع", "Project folder")}
          </label>
          <div className="row">
            <input id="ns-dir" type="text" dir="ltr" readOnly className="input mono grow" value={props.dir} />
            <button type="button" className="btn" onClick={props.onPickFolder}>
              {tx("اختيار…", "Choose…")}
            </button>
          </div>
          <span className="muted small-text">
            {!info ? (
              tx("جارٍ فحص المجلد…", "Checking folder…")
            ) : info.git ? (
              <>
                {tx("مستودع git · الفرع الحالي", "git repository · current branch")} <bdi dir="ltr" className="mono">{info.branch ?? tx("HEAD منفصل", "detached HEAD")}</bdi>
              </>
            ) : (
              tx("مجلد عادي (ليس مستودع git)", "Plain folder (not a git repository)")
            )}
          </span>
        </div>

        <fieldset className="field">
          <legend className="field-label">{tx("المحرّك", "Engine")}</legend>
          <div className="choice-grid">
            {ENGINES.map((e) => {
              const c = engineChoice(e, props.engines);
              const on = e.id === props.engine;
              return (
                <label key={e.id} className={`choice sm ${on ? "on" : ""} ${c.selectable ? "" : "disabled"}`}>
                  <span className="choice-title">
                    <input type="radio" name="engine" checked={on} disabled={!c.selectable} onChange={() => !on && props.onPickEngine(e.id)} />
                    {e.label}
                  </span>
                  <span className={`small-text ${on ? "accent" : "muted"}`}>{c.sub}</span>
                </label>
              );
            })}
          </div>
        </fieldset>

        {engineModels && (
          <div className="field">
            <label className="field-label" htmlFor="ns-model">
              {tx("النموذج", "Model")}
            </label>
            <select id="ns-model" className="input" value={props.model} onChange={(e) => props.onPickModel(e.target.value)}>
              {modelOptions.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.description ? `${m.label} — ${m.description}` : m.label}
                </option>
              ))}
            </select>
            <span className="muted small-text">{tx("يمكنك تغييره لاحقاً من مربع الكتابة أو بكتابة /model", "You can change it later from the composer or by typing /model")}</span>
          </div>
        )}

        {info && (
          <>
            <fieldset className="field">
              <legend className="field-label">{tx("طريقة العمل", "How to work")}</legend>
              <label className={`choice ${isolation === "worktree" ? "on" : ""} ${info.git ? "" : "disabled"}`}>
                <input type="radio" name="isolation" checked={isolation === "worktree"} disabled={!info.git} onChange={() => setIsolation("worktree")} />
                <span className="choice-text">
                  <strong>
                    {tx("نسخة مستقلة", "Separate copy")} {info.git && <span className="accent small-text">· {tx("الموصى به", "recommended")}</span>}
                  </strong>
                  <small className="muted">
                    {pick(
                      <>
                        يعمل الوكيل في مسودة بفرع <bdi dir="ltr" className="mono">seework/…</bdi> جديد من <bdi dir="ltr" className="mono">{info.branch ?? "HEAD"}</bdi>، فلا تتعارض مع جلسات أخرى ولا مع عملك. في النهاية تختار «حفظ ودمج» أو «حذف النسخة».
                      </>,
                      <>
                        The agent works in a draft on a new <bdi dir="ltr" className="mono">seework/…</bdi> branch from <bdi dir="ltr" className="mono">{info.branch ?? "HEAD"}</bdi>, so it won't clash with other sessions or your own work. At the end you choose “Save and merge” or “Delete copy”.
                      </>,
                    )}
                  </small>
                </span>
              </label>
              <label className={`choice ${isolation === "direct" ? "on" : ""}`}>
                <input type="radio" name="isolation" checked={isolation === "direct"} onChange={() => setIsolation("direct")} />
                <span className="choice-text">
                  <strong>{tx("العمل مباشرة في المجلد", "Work directly in the folder")}</strong>
                  <small className="muted">{tx("تُطبَّق التعديلات على ملفاتك نفسها، وقد تتعارض جلستان على المجلد نفسه.", "Edits go straight to your files, and two sessions on the same folder can clash.")}</small>
                </span>
              </label>
            </fieldset>

            {!info.git && (
              <p className="note info" role="note">
                {info.reason ?? tx("المجلد ليس مستودع git.", "The folder isn't a git repository.")} {tx("ستعمل الجلسة مباشرة في المجلد، والعزل والتراجع عن أوامر shell غير متوفرين.", "The session will work directly in the folder; isolation and undoing shell commands aren't available.")}
              </p>
            )}
            {info.git && isolation === "worktree" && !!info.dirtyFiles && (
              <div className="note" role="note">
                <IconWarn size={18} />
                <span>
                  {pick(
                    <>
                      في المجلد الأصلي {num(info.dirtyFiles)} {filesWord(info.dirtyFiles)} معدّلة أو غير محفوظة (بدون commit). تبدأ نسخة الجلسة من آخر commit، فهذه التعديلات <strong>لن تكون موجودة</strong> فيها. إذا أردتها، فاحفظها (commit) أولاً أو اختر العمل مباشرة.
                    </>,
                    <>
                      The original folder has {info.dirtyFiles} modified or uncommitted {filesWord(info.dirtyFiles)}. The session copy starts from the last commit, so these changes <strong>won't be in it</strong>. If you need them, commit first or choose to work directly.
                    </>,
                  )}
                </span>
              </div>
            )}
            {info.git && !info.branch && isolation === "worktree" && (
              <p className="note" role="note">
                {tx("المجلد على HEAD منفصل (بدون فرع)، فلن يكون فيه «دمج» تلقائي؛ يبقى الفرع لك لتدمجه بنفسك.", "The folder is on a detached HEAD (no branch), so there's no automatic merge; the branch is left for you to merge yourself.")}
              </p>
            )}
            {info.git && isolation === "worktree" && info.copy && <CopySection copy={info.copy} copyNow={copyNow} onCopyNow={setCopyNow} onSave={props.onSaveCopy} />}
          </>
        )}
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn" onClick={props.onClose}>
          {tx("إلغاء", "Cancel")}
        </button>
        <button
          ref={startBtn}
          type="button"
          className="btn primary"
          disabled={!info}
          onClick={() => props.onStart(isolation, isolation === "worktree" && copyNow && info?.copy && !info.copy.configured ? info.copy.suggested : undefined)}
        >
          {tx("بدء الجلسة", "Start session")}
        </button>
      </footer>
    </Modal>
  );
}

/** نص تعذّر عرض الملف، أو null لو نعرض الـ diff */
function fileNote(file: ChangedFile): string | null {
  if (file.binary) return tx("ملف ثنائي؛ لا يُعرض محتواه.", "Binary file; contents not shown.");
  if (file.truncated) return tx("الملف كبير، فلا يُعرض محتواه هنا.", "The file is too large to show here.");
  return null;
}

function useFileStats(file: ChangedFile) {
  return useMemo(() => (fileNote(file) ? null : diffCounts(file.before, file.after)), [file]);
}

/** ملف واحد متغيّر: سطر (مسار و+/−) يفتح الـ diff عند الضغط عليه */
export function ChangedFileRow({ file, badge }: { file: ChangedFile; badge?: boolean }) {
  const [open, setOpen] = useState(false);
  const stats = useFileStats(file);
  const note = fileNote(file);
  return (
    <li className={`file-row ${open ? "open" : ""}`}>
      <button type="button" className="file-row-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {badge && (
          <span className={`file-letter ${file.status}`} title={statusName(file.status)} aria-label={statusName(file.status)}>
            {statusLetter(file.status)}
          </span>
        )}
        <span className="path-end mono" dir="rtl" title={file.path}>
          <bdi dir="ltr">{file.path}</bdi>
        </span>
        {stats && <DiffStats {...stats} />}
        <span className="muted">{open ? <IconChevron size={14} /> : <IconChevronStart size={14} />}</span>
      </button>
      {open && <div className="file-diff">{note ? <div className="card-note">{note}</div> : <DiffView before={file.before} after={file.after} />}</div>}
    </li>
  );
}

/** لوحة الجلسة (من جهة النهاية): التغييرات في النسخة مقارنة بنقطة البداية، وتثبيت الحزم */
export function ChangesPanel(props: {
  session: SessionInfo;
  changes?: ChangesInfo;
  loading: boolean;
  busy: boolean;
  send: (cmd: ClientCommand) => void;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const files = props.changes?.files ?? [];
  const { session, busy } = props;
  const install = session.install;
  const count = props.changes && !props.changes.error ? ` · ${num(files.length)}` : "";
  return (
    <aside aria-label={tx("لوحة الجلسة", "Session panel")} className="panel">
      <div className="panel-head">
        <h2 className="panel-title">{tx("التغييرات", "Changes")}{count}</h2>
        <button type="button" className="icon-btn small" aria-label={tx("تحديث التغييرات", "Refresh changes")} title={props.loading ? tx("جارٍ التحديث…", "Refreshing…") : tx("تحديث", "Refresh")} disabled={props.loading} onClick={props.onRefresh}>
          <IconRetry size={16} />
        </button>
        <button type="button" className="icon-btn small" aria-label={tx("إخفاء لوحة التغييرات", "Hide changes panel")} onClick={props.onClose}>
          <IconClose size={16} />
        </button>
      </div>
      <p className="muted small-text">{tx("مقارنة بنقطة بداية الجلسة، وتشمل غير المحفوظ", "Compared with the session's starting point, including uncommitted work")}{props.loading ? tx(" · جارٍ التحديث…", " · refreshing…") : ""}</p>

      {props.changes?.error && <p className="form-error">{serverText(props.changes.error)}</p>}
      {props.changes && !props.changes.error && !files.length && <p className="muted">{tx("لا توجد تغييرات بعد.", "No changes yet.")}</p>}
      {files.length > 0 && (
        <>
          <ul className="file-list">
            {files.map((f) => (
              <ChangedFileRow key={f.path} file={f} badge />
            ))}
          </ul>
          <span className="muted small-text">{tx("ع = معدّل، ج = جديد، ح = محذوف", "M = modified, A = added, D = deleted")}</span>
        </>
      )}

      {install && (
        <div className="install-card-box">
          <strong>{tx("تثبيت الحزم في النسخة", "Install packages in the copy")}</strong>
          <code dir="ltr" className="mono muted" title={tx("الأمر الذي سيُشغَّل داخل النسخة", "The command that runs inside the copy")}>
            {install.command}
          </code>
          <span className="muted small-text">{tx("يشغّل سكربتات الحزم. لا يبدأ إلا عندما تضغط.", "Runs package scripts. Only starts when you click.")}</span>
          {install.running ? (
            <div className="row">
              <span className="muted">{tx("جارٍ التثبيت…", "Installing…")}</span>
              <button type="button" className="btn small push" onClick={() => props.send({ type: "stop-install", sessionId: session.id })}>
                {tx("إيقاف", "Stop")}
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="btn outline-accent"
              disabled={busy}
              title={busy ? tx("أوقف الجلسة أولاً", "Stop the session first") : tx("يشغّل الأمر داخل نسخة الجلسة (يشغّل سكربتات الحزم مثل postinstall)", "Runs the command in the session copy (runs package scripts such as postinstall)")}
              onClick={() => props.send({ type: "install-packages", sessionId: session.id })}
            >
              {tx("تثبيت الحزم", "Install packages")}
            </button>
          )}
        </div>
      )}
    </aside>
  );
}

/** رسالة commit مقترحة من أسماء الملفات */
export function suggestMessage(files: ChangedFile[]): string {
  if (!files.length) return tx("تعديلات جلسة SeeWork", "SeeWork session changes");
  const names = files.slice(0, 3).map((f) => baseName(f.path));
  return tx(
    `تعديل ${names.join("، ")}${files.length > 3 ? ` و${files.length - 3} ملفات أخرى` : ""}`,
    `Update ${names.join(", ")}${files.length > 3 ? ` and ${files.length - 3} more files` : ""}`,
  );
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
    <Modal title={tx("حفظ ودمج", "Save and merge")} onClose={props.onClose}>
      <div className="modal-body">
        <p>
          {pick(
            <>
              سننشئ commit لكل تغييرات النسخة في الفرع <bdi dir="ltr" className="mono">{ws.branch}</bdi>، ثم ندمجه في <bdi dir="ltr" className="mono">{ws.baseBranch}</bdi> داخل المجلد الأصلي.
            </>,
            <>
              All changes in the copy are committed on <bdi dir="ltr" className="mono">{ws.branch}</bdi>, then merged into <bdi dir="ltr" className="mono">{ws.baseBranch}</bdi> in the original folder.
            </>,
          )}
        </p>
        <p className="muted">
          {tx("لا يتم الدمج إلا والمجلد الأصلي على الفرع نفسه وبدون تعديلات على ملفاتك المتتبَّعة (الملفات الجديدة غير المتتبَّعة لا تمنعه، إلا إذا كان الدمج سيكتب فوق أحدها: نرفض ونعرض لك أسماءها). إذا حدث تعارض نلغي الدمج ويعود المجلد الأصلي كما كان. بعد الدمج تكمل في المحادثة نفسها، وتبدأ النسخة من آخر مشروعك.", "The merge only happens when the original folder is on the same branch with no changes to your tracked files (new untracked files don't block it, unless the merge would overwrite one: then it's refused and their names are shown). On a conflict the merge is aborted and the original folder goes back to how it was. After merging you can continue in the same chat, and the copy starts from the latest state of your project.")}
        </p>
        {files ? <p>{files.length ? tx(`${num(files.length)} ${filesWord(files.length)} تغيّرت.`, `${files.length} ${filesWord(files.length)} changed.`) : tx("لا توجد تغييرات غير محفوظة في النسخة.", "No uncommitted changes in the copy.")}</p> : <p className="muted">{tx("جارٍ حساب التغييرات…", "Counting changes…")}</p>}
        <div className="field">
          <label className="field-label" htmlFor="commit-msg">
            {tx("رسالة الـ commit", "Commit message")}
          </label>
          <textarea
            id="commit-msg"
            className="textarea"
            dir="auto"
            rows={3}
            value={message}
            onChange={(e) => {
              setTouched(true);
              setMessage(e.target.value);
            }}
          />
        </div>
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn" onClick={props.onClose}>
          {tx("إلغاء", "Cancel")}
        </button>
        <button type="button" className="btn primary" disabled={!message.trim()} onClick={() => props.onMerge(message.trim())}>
          {tx("حفظ ودمج", "Save and merge")}
        </button>
      </footer>
    </Modal>
  );
}

/**
 * حذف الجلسة (من الشريط العلوي أو القائمة الجانبية): تأكيد واحد. جلسة نسخة مستقلة فيها ملفات ما اندمجت:
 * نعرضها بأسمائها وتأكيد الحذف صريح (يرجع للخادم بالعدد نفسه)، مع خيار «حفظ ودمج أولًا».
 * count = العدد اللي أكّده الخادم لو سبق وطلب تأكيداً (هو المرجع، وقائمة الملفات قد تكون أقصر لجلسة داخل مجلد فرعي)
 */
export function DeleteSessionDialog(props: { session: SessionInfo; title: string; files?: ChangedFile[]; loading: boolean; count?: number; onDelete: (confirmFiles?: number) => void; onMerge: () => void; onClose: () => void }) {
  const worktree = activeWorktree(props.session);
  const count = props.count ?? (props.loading ? 0 : props.files?.length ?? 0);
  const files = props.files ?? [];
  const pending = count > 0;
  // نسخة مستقلة ولسا نحسب التعديلات: ما نسمح بحذف قبل ما نعرف وش بيضيع
  const checking = worktree && props.loading && props.count === undefined;
  return (
    <Modal title={props.session.workspace?.scratch ? tx("حذف المحادثة", "Delete chat") : tx("حذف الجلسة", "Delete session")} onClose={props.onClose}>
      <div className="modal-body">
        {pending ? (
          <>
            <p>
              <strong>
                {tx(`يوجد ${num(count)} ${count === 1 ? "ملف لم يُدمج" : "ملفات لم تُدمج"}، ستضيع إذا حذفت.`, `${count} unmerged ${count === 1 ? "file" : "files"} will be lost if you delete.`)}
              </strong>
            </p>
            {files.length > 0 && (
              <ul className="delete-files" aria-label={tx("الملفات التي لم تُدمج", "Unmerged files")}>
                {files.map((f) => (
                  <li key={f.path}>
                    <span className={`file-letter ${f.status}`} title={statusName(f.status)}>
                      {statusLetter(f.status)}
                    </span>
                    <bdi dir="ltr" className="mono">
                      {f.path}
                    </bdi>
                  </li>
                ))}
              </ul>
            )}
            <p className="muted">{tx("«حفظ ودمج أولًا» يدمجها في فرعك الأصلي، ثم يمكنك حذف الجلسة.", "“Save and merge first” merges them into your original branch; then you can delete the session.")}</p>
          </>
        ) : (
          <>
            <p>{tx(`هل تريد حذف هذه الجلسة «${props.title}»؟`, `Delete the session “${props.title}”?`)}</p>
            <p className="muted">{checking
              ? tx("جارٍ فحص التعديلات التي لم تُدمج…", "Checking for unmerged changes…")
              : worktree
                ? tx("سنوقف الوكيل، وتُحذف نسختها وفرعها وسجلها ومرفقاتها. لا يتأثر المجلد الأصلي.", "The agent stops, and its copy, branch, history and attachments are deleted. The original folder isn't affected.")
                : props.session.workspace?.scratch
                  ? tx("سنوقف الوكيل، ويُحذف سجل المحادثة ومرفقاتها ومجلدها المؤقت وأي ملف أنشأه الوكيل فيه.", "The agent stops, and the chat history, attachments, temporary folder and any file the agent created in it are deleted.")
                  : tx("سنوقف الوكيل، ويُحذف سجل الجلسة ومرفقاتها. لا تتأثر ملفات المشروع.", "The agent stops, and the session history and attachments are deleted. Project files aren't affected.")}</p>
          </>
        )}
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn" onClick={props.onClose}>
          {tx("إلغاء", "Cancel")}
        </button>
        {pending && (
          <button type="button" className="btn" onClick={props.onMerge}>
            {tx("حفظ ودمج أولًا", "Save and merge first")}
          </button>
        )}
        <button type="button" className="btn danger-solid" disabled={checking} onClick={() => props.onDelete(pending ? count : undefined)}>
          {pending ? tx("احذف نهائيًا", "Delete permanently") : tx("حذف", "Delete")}
        </button>
      </footer>
    </Modal>
  );
}

const SHELL_NOTE: Record<Exclude<Extract<FeedItem, { kind: "shell" }>["note"], "changed">, [string, string]> = {
  slow: ["استغرق تصوير الملفات أكثر من 5 ثوانٍ (المستودع كبير)، فتم تخطي المقارنة لهذا الأمر: لا نعرف ما الذي غيّره.", "Snapshotting files took over 5 seconds (large repository), so the comparison was skipped for this command: what it changed is unknown."],
  "not-git": ["المجلد ليس مستودع git، فلا يمكن معرفة ما غيّره هذا الأمر في الملفات ولا التراجع عنه.", "The folder isn't a git repository, so what this command changed can't be known or undone."],
  failed: ["تعذّرت مقارنة الملفات لهذا الأمر", "Couldn't compare files for this command"],
};

/** أمر الطرفية سطر خفيف: «شغّل <الأمر> وغيّر N ملفات» مع زر تراجع، وتحته الملفات */
export function ShellCard({ item, onUndo, disabled, compact }: { item: Extract<FeedItem, { kind: "shell" }>; onUndo: () => void; disabled?: boolean; compact?: boolean }) {
  // نفس الشرح انعرض قبل في الجلسة (المجلد مو git): سطر صغير بس
  if (item.note !== "changed" && compact) {
    return (
      <div className="shell-compact muted small-text">
        <IconTerminal size={14} />
        <code dir="ltr" className="shell-cmd" title={item.command}>
          {item.command}
        </code>
        <span>· {tx("تغييراته غير معروفة", "changes unknown")}</span>
      </div>
    );
  }
  if (item.note !== "changed") {
    return (
      <div className="shell">
        <div className="shell-line">
          <IconTerminal size={16} />
          <span>{tx("تغييرات الأمر غير معروفة", "Command changes unknown")}</span>
          <code dir="ltr" className="shell-cmd" title={item.command}>
            {item.command}
          </code>
        </div>
        <p className="shell-note muted">
          {tx(...SHELL_NOTE[item.note])}
          {item.message ? `: ${serverText(item.message)}` : ""}
        </p>
      </div>
    );
  }
  const undone = item.undo?.ok;
  return (
    <div className={`shell ${undone ? "undone" : ""}`}>
      <div className="shell-line">
        <IconTerminal size={16} />
        <span>{tx("شغّل", "Ran")}</span>
        <code dir="ltr" className="shell-cmd" title={item.command}>
          {item.command}
        </code>
        <span>
          {tx(`وغيّر ${num(item.files.length)} ${filesWord(item.files.length)}`, `and changed ${item.files.length} ${filesWord(item.files.length)}`)}
        </span>
        {undone && <span className="edit-state cancelled">{tx("تم التراجع", "Undone")}</span>}
        {!undone && (
          <button type="button" className="btn small push" disabled={disabled} title={tx("يفتح تأكيداً فيه الملفات التي ستعود", "Opens a confirmation listing the files that will be restored")} onClick={onUndo}>
            {tx("تراجع", "Undo")}
          </button>
        )}
      </div>
      <ul className="shell-files">
        {item.files.map((f) => (
          <ChangedFileRow key={f.path} file={f} />
        ))}
      </ul>
      {item.undo && !item.undo.ok && <p className="shell-note error-text">{serverText(item.undo.message)}</p>}
      {undone && item.undo?.message && <p className="shell-note muted">{serverText(item.undo.message)}</p>}
      <p className="shell-note muted">{tx("الملفات المتجاهلة في .gitignore لا تظهر هنا ولا يشملها التراجع.", "Files ignored by .gitignore aren't shown here and aren't undone.")}</p>
    </div>
  );
}

/** تأكيد التراجع عن أمر: كل الملفات، وتحذير على اللي تغيّرت بعد الأمر (التراجع بيمسح تغييراتها الجديدة) */
export function UndoDialog(props: { confirm: UndoConfirm; onConfirm: () => void; onClose: () => void }) {
  const { files, changed } = props.confirm;
  const changedSet = new Set(changed);
  return (
    <Modal title={tx("التراجع عن الأمر", "Undo command")} onClose={props.onClose}>
      <div className="modal-body">
        <p>
          {tx(
            `إعادة ${num(files.length)} ${filesWord(files.length)} إلى حالتها قبل هذا الأمر: يعود المعدّل والمحذوف، ويُحذف الجديد.`,
            `Restore ${files.length} ${filesWord(files.length)} to how they were before this command: modified and deleted files come back, new files are removed.`,
          )}
        </p>
        {changed.length > 0 && (
          <p className="note">
            {pick(
              <>
                انتبه: {num(changed.length)} {filesWord(changed.length)} من هذه <strong>تغيّرت بعد الأمر</strong> (عدّلها الوكيل أو أنت)، وسيمسح التراجع التغييرات الجديدة.
              </>,
              <>
                Careful: {changed.length} of these {filesWord(changed.length)} <strong>changed after the command</strong> (you or the agent edited them), and undoing erases those newer changes.
              </>,
            )}
          </p>
        )}
        <ul className="undo-list">
          {files.map((f) => (
            <li key={f} className={changedSet.has(f) ? "changed" : ""}>
              <bdi dir="ltr" className="mono">{f}</bdi>
              {changedSet.has(f) && <small> {tx("تغيّر هذا الملف بعد الأمر، وسيمسح التراجع التغييرات الجديدة", "This file changed after the command; undoing erases the newer changes")}</small>}
            </li>
          ))}
        </ul>
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn" onClick={props.onClose}>
          {tx("إلغاء", "Cancel")}
        </button>
        <button type="button" className="btn danger" onClick={props.onConfirm}>
          {changed.length ? tx("تراجع وامسح التغييرات الجديدة", "Undo and erase newer changes") : tx("تراجع", "Undo")}
        </button>
      </footer>
    </Modal>
  );
}

/** تأكيد «رجّع الملفات لما قبل الرسالة»: الملفات اللي بتتغير، وتنبيه إن المحادثة نفسها ما ترجع */
export function RewindDialog(props: { confirm: RewindConfirm; onConfirm: () => void; onClose: () => void }) {
  const { files } = props.confirm;
  return (
    <Modal title={tx("استعادة الملفات إلى ما قبل الرسالة", "Restore files to before this message")} onClose={props.onClose}>
      <div className="modal-body">
        {files.length ? (
          <p>
            {tx(
              `إعادة ${num(files.length)} ${filesWord(files.length)} في مجلد الجلسة إلى حالتها لحظة إرسال الرسالة: يعود المعدّل والمحذوف، ويُحذف الجديد. أي تعديل حدث بعدها على هذه الملفات (منك أو من الوكيل) سيضيع.`,
              `Restore ${files.length} ${files.length === 1 ? "file" : "files"} in the session folder to how they were when the message was sent: modified and deleted files come back, new files are removed. Any later change to these files, yours or the agent’s, is lost.`,
            )}
          </p>
        ) : (
          <p>{tx("لم يتغيّر أي ملف بعد هذه الرسالة.", "No files have changed since this message.")}</p>
        )}
        <p className="note">
          {tx(
            "المحادثة لا تعود: الوكيل يتذكر ما فعله. الملفات المتجاهلة في .gitignore وأي شيء خارج مجلد الجلسة (والأوامر التي أثرها خارج الملفات) لا يعود.",
            "The conversation is not rewound: the agent still remembers what it did. Files ignored by .gitignore, anything outside the session folder, and effects of commands beyond files are not restored.",
          )}
        </p>
        {files.length > 0 && (
          <ul className="undo-list">
            {files.map((f) => (
              <li key={f}>
                <bdi dir="ltr" className="mono">{f}</bdi>
              </li>
            ))}
          </ul>
        )}
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn" onClick={props.onClose}>
          {tx("إلغاء", "Cancel")}
        </button>
        {files.length > 0 && (
          <button type="button" className="btn danger" onClick={props.onConfirm}>
            {tx("استعد الملفات", "Restore files")}
          </button>
        )}
      </footer>
    </Modal>
  );
}

/** نتيجة «تثبيت الحزم»: النجاح أو الفشل، والمخرجات مقطوعة (آخر جزء) */
export function InstallCard({ item }: { item: Extract<FeedItem, { kind: "install" }> }) {
  return (
    <article className={`edit-card install ${item.ok ? "approved" : "rejected"}`}>
      <header className="edit-head">
        <span className="muted">
          <IconTerminal size={16} />
        </span>
        <strong className="edit-path">{item.ok ? tx("تم تثبيت الحزم", "Packages installed") : tx("فشل تثبيت الحزم", "Package install failed")}</strong>
        <bdi dir="ltr" className="mono muted small-text">
          {item.command}
        </bdi>
        <span className={`edit-state ${item.ok ? "approved" : "rejected"}`}>{item.ok ? tx("نجاح", "Succeeded") : tx("فشل", "Failed")}</span>
      </header>
      {item.message && <div className="card-note">{serverText(item.message)}</div>}
      {item.output && (
        <details open={!item.ok}>
          <summary className="muted">{tx("المخرجات (آخر جزء)", "Output (last part)")}</summary>
          <pre className="tool-input install-output" dir="ltr">
            {item.output}
          </pre>
        </details>
      )}
    </article>
  );
}
