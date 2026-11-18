import { useEffect, useMemo, useState } from "react";
import { ENGINES, modelLabel, type BrainApplied, type BrainBudget, type ChangedFile, type ClientCommand, type CopyInfo, type Engine, type FolderInfo, type GitStatus, type Isolation, type ModelChoice, type SessionInfo } from "@kecode/shared";
import { AppliedRules } from "./Brain";
import { DiffStats, DiffView, diffCounts } from "./DiffView";
import { STATE_LABEL } from "./EngineUi";
import { IconChevron, IconChevronStart, IconClose, IconRetry, IconTerminal, IconWarn } from "./icons";
import { Modal } from "./Modal";
import { activeWorktree, num } from "./sessionUi";
import type { ChangesInfo, EnginesInfo, FeedItem, PrResult, UndoConfirm } from "./useServer";

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const filesWord = (n: number) => (n === 1 ? "ملف" : "ملفات");

const STATUS_LETTER: Record<ChangedFile["status"], string> = { added: "ج", modified: "ع", deleted: "ح" };
const STATUS_NAME: Record<ChangedFile["status"], string> = { added: "جديد", modified: "معدّل", deleted: "محذوف" };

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
        الأنماط (نمط في كل سطر، نسبةً لجذر المشروع)
      </label>
      <textarea id="copy-patterns" className="textarea mono" dir="ltr" rows={4} value={draft} placeholder={".env\n.env.local\n**/.env"} onChange={(e) => setDraft(e.target.value)} />
      <small className="muted">
        * أي حروف داخل المجلد، ** أي عمق، ? حرف واحد. ممنوع .. والمسارات المطلقة ومجلد .git، والروابط الرمزية اللي تطلع برا المشروع ما تنتسخ. الإعداد ينحفظ في مجلد بيانات Kecode، مو داخل مشروعك.
      </small>
      {copy.error && <p className="form-error">{copy.error}</p>}
      <div className="modal-actions">
        <button
          type="button"
          className="btn small"
          onClick={() => {
            setEditing(false);
            setDraft(copy.patterns.join("\n"));
          }}
        >
          إلغاء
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
          {saving ? "جاري الحفظ…" : "حفظ"}
        </button>
      </div>
    </div>
  ) : null;

  if (copy.configured) {
    return (
      <div className="box">
        <strong>ملفات تنسخ للنسخة</strong>
        {copy.files.length ? (
          <ul className="copy-list" dir="ltr">
            {copy.files.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        ) : (
          <small className="muted">{copy.patterns.length ? "ما لقيت ملفات تطابق الأنماط الحين." : "ما فيه ملفات مضبوطة للنسخ."}</small>
        )}
        {!editing && (
          <button type="button" className="link-btn" onClick={() => setEditing(true)}>
            تعديل الإعداد
          </button>
        )}
        {editor}
        {copy.error && !editing && <p className="form-error">{copy.error}</p>}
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
              <strong>انسخ هالملفات للنسخة؟</strong>
              <small className="muted block">نسخة الجلسة تبدأ من آخر commit، فملفات مثل .env ما تنتقل معها وما يقدر الوكيل يشغّل المشروع بدونها.</small>
            </span>
          </label>
          <ul className="copy-list" dir="ltr">
            {copy.suggested.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
          <small className="muted">هذا يكرر أسرارك (مفاتيح وكلمات مرور) في مجلد ثاني على جهازك، داخل مجلد بيانات Kecode، وتبقى فيه حتى تنحذف النسخة. وإذا اخترت «نعم» ننسخها دائماً في هذا المشروع إلى أن تغيّر الإعداد.</small>
        </>
      ) : (
        <small className="muted">ما لقيت ملفات .env* غير محفوظة في git لنسخها.</small>
      )}
      {!editing && (
        <button type="button" className="link-btn" onClick={() => setEditing(true)}>
          ضبط ملفات تنسخ للنسخة…
        </button>
      )}
      {editor}
    </div>
  );
}

/** حالة بطاقة المحرّك في نافذة الجلسة الجديدة: هل يُختار، ونصها الفرعي */
function engineChoice(e: (typeof ENGINES)[number], engines: EnginesInfo | null) {
  const st = engines?.statuses.find((x) => x.engine === e.id);
  if (!e.available) return { selectable: false, sub: "قريباً" };
  const blocked = st?.state === "not-installed" || st?.state === "needs-login" || st?.state === "needs-api-key" || st?.state === "unsupported";
  // محرّك بروتوكوله تجريبي (Codex) ما يُختار إلا لما الفحص يقول جاهز
  const selectable = !blocked && (!e.requiresReady || st?.state === "ready");
  if (!st) return { selectable, sub: "جاري الفحص…" };
  return { selectable, sub: st.state === "ready" ? `جاهز · ${e.reportsCost ? "بالدولار" : "ضمن اشتراكك"}` : STATE_LABEL[st.state] };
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
  /** «القواعد المطبّقة»: وثائق العقل اللي تنضاف لهذي الجلسة (null = لسا ما وصل الرد) */
  applied: BrainApplied[] | null;
  budget?: BrainBudget | null;
  onPickFolder: () => void;
  onPickEngine: (e: Engine) => void;
  /** نموذج الجلسة (للمحرّكات اللي تدعم اختياره) */
  model: string;
  models: ModelChoice[];
  onPickModel: (m: string) => void;
  onClose: () => void;
}) {
  const { info } = props;
  const engineModels = !!ENGINES.find((e) => e.id === props.engine)?.models;
  const modelOptions = props.models.some((m) => m.value === props.model) ? props.models : [{ value: props.model, label: modelLabel(props.model, props.models) }, ...props.models];
  const [isolation, setIsolation] = useState<Isolation>("worktree");
  /** وافق على نسخ الملفات المقترحة (افتراضياً لا: هذا نسخ أسرار) */
  const [copyNow, setCopyNow] = useState(false);
  // المجلد مو git: العمل المباشر هو الخيار الوحيد
  useEffect(() => {
    if (info) setIsolation(info.git ? "worktree" : "direct");
  }, [info?.git]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal title="جلسة جديدة" onClose={props.onClose} className="ns">
      <div className="modal-body">
        <div className="field">
          <label className="field-label" htmlFor="ns-dir">
            مجلد المشروع
          </label>
          <div className="row">
            <input id="ns-dir" type="text" dir="ltr" readOnly className="input mono grow" value={props.dir} />
            <button type="button" className="btn" onClick={props.onPickFolder}>
              اختيار…
            </button>
          </div>
          <span className="muted small-text">
            {!info ? (
              "جاري فحص المجلد…"
            ) : info.git ? (
              <>
                مستودع git · الفرع الحالي <bdi dir="ltr" className="mono">{info.branch ?? "HEAD منفصل"}</bdi>
              </>
            ) : (
              "مجلد عادي (مو مستودع git)"
            )}
          </span>
        </div>

        <fieldset className="field">
          <legend className="field-label">المحرّك</legend>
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
              النموذج
            </label>
            <select id="ns-model" className="input" value={props.model} onChange={(e) => props.onPickModel(e.target.value)}>
              {modelOptions.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.description ? `${m.label} — ${m.description}` : m.label}
                </option>
              ))}
            </select>
            <span className="muted small-text">تقدر تغيّره بعدين من مربع الكتابة أو بكتابة /model</span>
          </div>
        )}

        {info && (
          <>
            <fieldset className="field">
              <legend className="field-label">طريقة العمل</legend>
              <label className={`choice ${isolation === "worktree" ? "on" : ""} ${info.git ? "" : "disabled"}`}>
                <input type="radio" name="isolation" checked={isolation === "worktree"} disabled={!info.git} onChange={() => setIsolation("worktree")} />
                <span className="choice-text">
                  <strong>
                    نسخة مستقلة {info.git && <span className="accent small-text">· الموصى به</span>}
                  </strong>
                  <small className="muted">
                    الوكيل يشتغل في مسودة بفرع <bdi dir="ltr" className="mono">kecode/…</bdi> جديد من <bdi dir="ltr" className="mono">{info.branch ?? "HEAD"}</bdi>، فما تتصادم مع جلسات ثانية ولا مع شغلك. بالنهاية تختار «حفظ ودمج» أو «حذف النسخة».
                  </small>
                </span>
              </label>
              <label className={`choice ${isolation === "direct" ? "on" : ""}`}>
                <input type="radio" name="isolation" checked={isolation === "direct"} onChange={() => setIsolation("direct")} />
                <span className="choice-text">
                  <strong>العمل مباشرة في المجلد</strong>
                  <small className="muted">التعديلات تصير على ملفاتك نفسها، وجلستين على نفس المجلد ممكن يتصادمون.</small>
                </span>
              </label>
            </fieldset>

            {!info.git && (
              <p className="note info" role="note">
                {info.reason ?? "المجلد مو مستودع git."} الجلسة بتشتغل مباشرة في المجلد، والعزل والتراجع عن أوامر shell غير متوفرين.
              </p>
            )}
            {info.git && isolation === "worktree" && !!info.dirtyFiles && (
              <div className="note" role="note">
                <IconWarn size={16} />
                <span>
                  في المجلد الأصلي {num(info.dirtyFiles)} {filesWord(info.dirtyFiles)} معدّلة أو غير محفوظة (بدون commit). نسخة الجلسة تبدأ من آخر commit، فهذي التعديلات <strong>ما بتكون موجودة</strong> فيها. لو تبيها، احفظها (commit) أولاً أو اختر العمل مباشرة.
                </span>
              </div>
            )}
            {info.git && !info.branch && isolation === "worktree" && (
              <p className="note" role="note">
                المجلد على HEAD منفصل (بدون فرع)، فما راح يكون فيه «دمج» تلقائي؛ الفرع يبقى لك تدمجه بنفسك.
              </p>
            )}
            {info.git && isolation === "worktree" && info.copy && <CopySection copy={info.copy} copyNow={copyNow} onCopyNow={setCopyNow} onSave={props.onSaveCopy} />}
          </>
        )}
        <AppliedRules applied={props.applied} budget={props.budget} />
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn" onClick={props.onClose}>
          إلغاء
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={!info}
          onClick={() => props.onStart(isolation, isolation === "worktree" && copyNow && info?.copy && !info.copy.configured ? info.copy.suggested : undefined)}
        >
          بدء الجلسة
        </button>
      </footer>
    </Modal>
  );
}

/** نص تعذّر عرض الملف، أو null لو نعرض الـ diff */
function fileNote(file: ChangedFile): string | null {
  if (file.binary) return "ملف ثنائي؛ ما نعرض محتواه.";
  if (file.truncated) return "الملف كبير، فما نعرض محتواه هنا.";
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
          <span className={`file-letter ${file.status}`} title={STATUS_NAME[file.status]} aria-label={STATUS_NAME[file.status]}>
            {STATUS_LETTER[file.status]}
          </span>
        )}
        <span className="path-end mono" dir="rtl" title={file.path}>
          <bdi dir="ltr">{file.path}</bdi>
        </span>
        {stats && <DiffStats {...stats} />}
        <span className="muted">{open ? <IconChevron size={13} /> : <IconChevronStart size={13} />}</span>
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
  /** بدون onClose = اللوحة صفحة كاملة (المراجعة وGit)، فما فيه زر إخفاء */
  onClose?: () => void;
}) {
  const files = props.changes?.files ?? [];
  const { session, busy } = props;
  const install = session.install;
  const count = props.changes && !props.changes.error ? ` · ${num(files.length)}` : "";
  return (
    <aside aria-label="لوحة الجلسة" className="panel">
      <div className="panel-head">
        <h2 className="panel-title">التغييرات{count}</h2>
        <button type="button" className="icon-btn small" aria-label="تحديث التغييرات" title={props.loading ? "جاري التحديث…" : "تحديث"} disabled={props.loading} onClick={props.onRefresh}>
          <IconRetry size={14} />
        </button>
        {props.onClose && (
          <button type="button" className="icon-btn small" aria-label="إخفاء لوحة التغييرات" onClick={props.onClose}>
            <IconClose size={14} />
          </button>
        )}
      </div>
      <p className="muted small-text">مقارنة بنقطة بداية الجلسة، وتشمل غير المحفوظ{props.loading ? " · جاري التحديث…" : ""}</p>

      {props.changes?.error && <p className="form-error">{props.changes.error}</p>}
      {props.changes && !props.changes.error && !files.length && <p className="muted">ما فيه تغييرات بعد.</p>}
      {files.length > 0 && (
        <>
          <ul className="file-list">
            {files.map((f) => (
              <ChangedFileRow key={f.path} file={f} badge />
            ))}
          </ul>
          <span className="muted small-text">ع = معدّل، ج = جديد، ح = محذوف</span>
        </>
      )}

      {install && (
        <div className="install-card-box">
          <strong>تثبيت الحزم في النسخة</strong>
          <code dir="ltr" className="mono muted" title="الأمر اللي بينشغّل داخل النسخة">
            {install.command}
          </code>
          <span className="muted small-text">يشغّل سكربتات الحزم. ما يبدأ إلا لما تضغط.</span>
          {install.running ? (
            <div className="row">
              <span className="muted">جاري التثبيت…</span>
              <button type="button" className="btn small push" onClick={() => props.send({ type: "stop-install", sessionId: session.id })}>
                إيقاف
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="btn outline-accent"
              disabled={busy}
              title={busy ? "أوقف الجلسة أولاً" : "يشغّل الأمر داخل نسخة الجلسة (يشغّل سكربتات الحزم مثل postinstall)"}
              onClick={() => props.send({ type: "install-packages", sessionId: session.id })}
            >
              تثبيت الحزم
            </button>
          )}
        </div>
      )}
    </aside>
  );
}

/** رسالة commit مقترحة من أسماء الملفات */
export function suggestMessage(files: ChangedFile[]): string {
  if (!files.length) return "تعديلات جلسة Kecode";
  const names = files.slice(0, 3).map((f) => baseName(f.path));
  return `تعديل ${names.join("، ")}${files.length > 3 ? ` و${files.length - 3} ملفات أخرى` : ""}`;
}
/**
 * «Pull request»: commit لتغييرات النسخة ودفع فرع الجلسة إلى origin وفتح PR بـ gh. النسخة والجلسة تبقى (بدون دمج).
 * الدفع يطلع من جهازك لمستودعك البعيد، فنقول هذا صراحة قبل التأكيد.
 */
export function PullRequestDialog(props: { session: SessionInfo; defaultTitle: string; result: PrResult | null; onCreate: (title: string) => void; onClose: () => void }) {
  const ws = props.session.workspace;
  const [title, setTitle] = useState(props.defaultTitle);
  const [sent, setSent] = useState(false);
  const pending = sent && !props.result;
  const done = !!props.result;
  return (
    <Modal title="Pull request" onClose={props.onClose}>
      <div className="modal-body">
        <p>
          بنسوي commit لتغييرات النسخة في الفرع <bdi dir="ltr" className="mono">{ws.branch}</bdi>، وندفعه إلى <bdi dir="ltr" className="mono">origin</bdi>، وبعدها نفتح pull request على <bdi dir="ltr" className="mono">{ws.baseBranch}</bdi> بأداة <bdi dir="ltr" className="mono">gh</bdi>.
        </p>
        <p className="muted">الدفع يرسل الفرع إلى مستودعك البعيد. ما ندمج شي في مجلدك الأصلي، والجلسة والنسخة تبقى شغّالة.</p>
        {!done && (
          <div className="field">
            <label className="field-label" htmlFor="pr-title">
              عنوان الـ pull request
            </label>
            <input id="pr-title" className="input" dir="auto" value={title} disabled={sent} maxLength={250} onChange={(e) => setTitle(e.target.value)} />
          </div>
        )}
        {pending && <p className="muted">جاري الدفع وإنشاء الـ pull request…</p>}
        {props.result && (
          <div className={`ws-result ${props.result.ok ? "ok" : "bad"}`} role="status">
            <span>{props.result.message}</span>
          </div>
        )}
        {props.result?.url && (
          <p>
            <a href={props.result.url} target="_blank" rel="noreferrer noopener" dir="ltr" className="mono">
              {props.result.url}
            </a>
          </p>
        )}
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn" onClick={props.onClose}>
          {done ? "إغلاق" : "إلغاء"}
        </button>
        {!done && (
          <button
            type="button"
            className="btn primary"
            disabled={!title.trim() || sent}
            onClick={() => {
              setSent(true);
              props.onCreate(title.trim());
            }}
          >
            ادفع وافتح PR
          </button>
        )}
      </footer>
    </Modal>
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
    <Modal title="حفظ ودمج" onClose={props.onClose}>
      <div className="modal-body">
        <p>
          بنسوي commit لكل تغييرات النسخة في الفرع <bdi dir="ltr" className="mono">{ws.branch}</bdi>، ثم ندمجه في <bdi dir="ltr" className="mono">{ws.baseBranch}</bdi> داخل المجلد الأصلي.
        </p>
        <p className="muted">
          الدمج ما يصير إلا والمجلد الأصلي على نفس الفرع وبدون تعديلات على ملفاتك المتتبَّعة (الملفات الجديدة غير المتتبَّعة ما تمنعه، إلا لو الدمج بيكتب فوق واحد منها: نرفض ونوريك أسماءها). لو صار تعارض نلغي الدمج والمجلد الأصلي يرجع زي ما كان. بعد الدمج تنحذف النسخة وتنتهي الجلسة.
        </p>
        {files ? <p>{files.length ? `${num(files.length)} ${filesWord(files.length)} تغيّرت.` : "ما فيه تغييرات غير محفوظة في النسخة."}</p> : <p className="muted">جاري حساب التغييرات…</p>}
        <div className="field">
          <label className="field-label" htmlFor="commit-msg">
            رسالة الـ commit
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
          إلغاء
        </button>
        <button type="button" className="btn primary" disabled={!message.trim()} onClick={() => props.onMerge(message.trim())}>
          حفظ ودمج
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
    <Modal title="حذف الجلسة" onClose={props.onClose}>
      <div className="modal-body">
        {pending ? (
          <>
            <p>
              <strong>
                فيه {num(count)} {count === 1 ? "ملف ما اندمج" : "ملفات ما اندمجت"}، بتضيع لو حذفت.
              </strong>
            </p>
            {files.length > 0 && (
              <ul className="delete-files" aria-label="الملفات اللي ما اندمجت">
                {files.map((f) => (
                  <li key={f.path}>
                    <span className={`file-letter ${f.status}`} title={STATUS_NAME[f.status]}>
                      {STATUS_LETTER[f.status]}
                    </span>
                    <bdi dir="ltr" className="mono">
                      {f.path}
                    </bdi>
                  </li>
                ))}
              </ul>
            )}
            <p className="muted">«حفظ ودمج أولًا» يدمجها في فرعك الأصلي، وبعدها تقدر تحذف الجلسة.</p>
          </>
        ) : (
          <>
            <p>تحذف هذي الجلسة «{props.title}»؟</p>
            <p className="muted">{checking ? "جاري فحص التعديلات اللي ما اندمجت…" : worktree ? "بنوقف الوكيل، وتنحذف نسختها وفرعها وسجلها ومرفقاتها. المجلد الأصلي ما يتأثر." : "بنوقف الوكيل، وينحذف سجل الجلسة ومرفقاتها. ملفات المشروع ما تتأثر."}</p>
          </>
        )}
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn" onClick={props.onClose}>
          إلغاء
        </button>
        {pending && (
          <button type="button" className="btn" onClick={props.onMerge}>
            حفظ ودمج أولًا
          </button>
        )}
        <button type="button" className="btn danger-solid" disabled={checking} onClick={() => props.onDelete(pending ? count : undefined)}>
          {pending ? "احذف نهائيًا" : "حذف"}
        </button>
      </footer>
    </Modal>
  );
}

const SHELL_NOTE: Record<Exclude<Extract<FeedItem, { kind: "shell" }>["note"], "changed">, string> = {
  slow: "أخذ تصوير الملفات أكثر من 5 ثواني (المستودع كبير)، فتخطّينا المقارنة لهذا الأمر: ما نعرف وش غيّر.",
  "not-git": "المجلد مو مستودع git، فما نقدر نعرف وش غيّر هذا الأمر في الملفات ولا نتراجع عنه.",
  failed: "تعذّرت مقارنة الملفات لهذا الأمر",
};

/** أمر الطرفية سطر خفيف: «شغّل <الأمر> وغيّر N ملفات» مع زر تراجع، وتحته الملفات */
export function ShellCard({ item, onUndo, disabled, compact }: { item: Extract<FeedItem, { kind: "shell" }>; onUndo: () => void; disabled?: boolean; compact?: boolean }) {
  // نفس الشرح انعرض قبل في الجلسة (المجلد مو git): سطر صغير بس
  if (item.note !== "changed" && compact) {
    return (
      <div className="shell-compact muted small-text">
        <IconTerminal size={13} />
        <code dir="ltr" className="shell-cmd" title={item.command}>
          {item.command}
        </code>
        <span>· تغييراته غير معروفة</span>
      </div>
    );
  }
  if (item.note !== "changed") {
    return (
      <div className="shell">
        <div className="shell-line">
          <IconTerminal size={14} />
          <span>تغييرات الأمر غير معروفة</span>
          <code dir="ltr" className="shell-cmd" title={item.command}>
            {item.command}
          </code>
        </div>
        <p className="shell-note muted">
          {SHELL_NOTE[item.note]}
          {item.message ? `: ${item.message}` : ""}
        </p>
      </div>
    );
  }
  const undone = item.undo?.ok;
  return (
    <div className={`shell ${undone ? "undone" : ""}`}>
      <div className="shell-line">
        <IconTerminal size={14} />
        <span>شغّل</span>
        <code dir="ltr" className="shell-cmd" title={item.command}>
          {item.command}
        </code>
        <span>
          وغيّر {num(item.files.length)} {filesWord(item.files.length)}
        </span>
        {undone && <span className="edit-state cancelled">تم التراجع</span>}
        {!undone && (
          <button type="button" className="btn small push" disabled={disabled} title="يفتح تأكيداً فيه الملفات اللي بترجع" onClick={onUndo}>
            تراجع
          </button>
        )}
      </div>
      <ul className="shell-files">
        {item.files.map((f) => (
          <ChangedFileRow key={f.path} file={f} />
        ))}
      </ul>
      {item.undo && !item.undo.ok && <p className="shell-note error-text">{item.undo.message}</p>}
      {undone && item.undo?.message && <p className="shell-note muted">{item.undo.message}</p>}
      <p className="shell-note muted">الملفات المتجاهلة في .gitignore ما تظهر هنا ولا يشملها التراجع.</p>
    </div>
  );
}

/** تأكيد التراجع عن أمر: كل الملفات، وتحذير على اللي تغيّرت بعد الأمر (التراجع بيمسح تغييراتها الجديدة) */
export function UndoDialog(props: { confirm: UndoConfirm; onConfirm: () => void; onClose: () => void }) {
  const { files, changed } = props.confirm;
  const changedSet = new Set(changed);
  return (
    <Modal title="التراجع عن الأمر" onClose={props.onClose}>
      <div className="modal-body">
        <p>
          ترجيع {num(files.length)} {filesWord(files.length)} لحالتها قبل هذا الأمر: المعدّل والمحذوف يرجع، والجديد ينحذف.
        </p>
        {changed.length > 0 && (
          <p className="note">
            انتبه: {num(changed.length)} {filesWord(changed.length)} من هذي <strong>تغيّرت بعد الأمر</strong> (الوكيل أو أنت عدّلتها)، والتراجع بيمسح التغييرات الجديدة.
          </p>
        )}
        <ul className="undo-list">
          {files.map((f) => (
            <li key={f} className={changedSet.has(f) ? "changed" : ""}>
              <bdi dir="ltr" className="mono">{f}</bdi>
              {changedSet.has(f) && <small> هذا الملف تغيّر بعد الأمر، والتراجع بيمسح التغييرات الجديدة</small>}
            </li>
          ))}
        </ul>
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn" onClick={props.onClose}>
          إلغاء
        </button>
        <button type="button" className="btn danger" onClick={props.onConfirm}>
          {changed.length ? "تراجع وامسح التغييرات الجديدة" : "تراجع"}
        </button>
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
          <IconTerminal size={14} />
        </span>
        <strong className="edit-path">{item.ok ? "تم تثبيت الحزم" : "فشل تثبيت الحزم"}</strong>
        <bdi dir="ltr" className="mono muted small-text">
          {item.command}
        </bdi>
        <span className={`edit-state ${item.ok ? "approved" : "rejected"}`}>{item.ok ? "نجاح" : "فشل"}</span>
      </header>
      {item.message && <div className="card-note">{item.message}</div>}
      {item.output && (
        <details open={!item.ok}>
          <summary className="muted">المخرجات (آخر جزء)</summary>
          <pre className="tool-input install-output" dir="ltr">
            {item.output}
          </pre>
        </details>
      )}
    </article>
  );
}
