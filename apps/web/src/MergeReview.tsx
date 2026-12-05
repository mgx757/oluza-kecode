import { useEffect, useRef, useState } from "react";
import { DEFAULT_MERGE_GUARD, type ClientCommand, type FolderInfo, type MergeGuardSettings, type MergeReview, type MergeReviewReason } from "@kecode/shared";
import { IconClose, IconWarn } from "./icons";
import { Modal } from "./Modal";
import { num } from "./sessionUi";
import { composerText as tx, serverText } from "./composerLocale";

export type MergeReviewAction = "exclude" | "asis";

/** حجم مقروء بأرقام لاتينية */
export function formatBytes(n: number): string {
  if (n < 1024) return `${num(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const filesWord = (n: number) => (n === 1 ? tx("ملف", "file") : tx("ملفات", "files"));

/** سطر لكل سبب أوقف الدمج */
export function reasonText(reason: MergeReviewReason, r: MergeReview): string {
  const { counts: c, settings: s } = r;
  switch (reason) {
    case "count":
      return tx(`${num(c.untracked)} ${filesWord(c.untracked)} جديدة غير متتبَّعة (الحد ${num(s.maxUntracked)}).`, `${num(c.untracked)} new untracked ${filesWord(c.untracked)} (limit ${num(s.maxUntracked)}).`);
    case "generated":
      return tx(`${num(c.generated)} ${filesWord(c.generated)} داخل مجلدات مولّدة (مثل node_modules أو dist).`, `${num(c.generated)} ${filesWord(c.generated)} inside generated folders (such as node_modules or dist).`);
    case "sensitive":
      return tx(`${num(c.sensitive)} ${filesWord(c.sensitive)} حساسة (مفاتيح أو .env).`, `${num(c.sensitive)} sensitive ${filesWord(c.sensitive)} (keys or .env).`);
    case "file-size":
      return tx(`${num(c.large)} ${filesWord(c.large)} أكبر من ${num(s.maxFileMB)}MB.`, `${num(c.large)} ${filesWord(c.large)} larger than ${num(s.maxFileMB)}MB.`);
    case "total-size":
      return tx(`الحجم الكلي ${formatBytes(c.bytes)} (الحد ${num(s.maxTotalMB)}MB).`, `Total size ${formatBytes(c.bytes)} (limit ${num(s.maxTotalMB)}MB).`);
  }
}

const WHY: Record<MergeReview["suspicious"][number]["why"], [string, string]> = { generated: ["مجلد مولّد", "generated folder"], sensitive: ["حساس", "sensitive"], large: ["كبير", "large"] };

/**
 * بطاقة «الدمج يحتاج مراجعة»: الأعداد والأسباب، المشبوهة اللي بتنستبعد، الحساسة المتتبَّعة (الاستبعاد ما يشملها)،
 * وأكبر 20 مسار مجمّعة حسب المجلد. الأزرار ترجع البصمة اللي انعرضت للخادم.
 */
export function MergeReviewCard(props: { message: string; review: MergeReview; disabled?: string | null; onAction: (action: MergeReviewAction, fingerprint: string) => void; onCancel: () => void; onOpenSettings?: () => void }) {
  const { review: r } = props;
  const canExclude = r.suspicious.length > 0;
  return (
    <section className="merge-review" role="alertdialog" aria-labelledby="merge-review-title">
      <header className="merge-review-head">
        <IconWarn size={18} />
        <strong id="merge-review-title">{tx("الدمج يحتاج مراجعة", "The merge needs review")}</strong>
        <button type="button" className="icon-btn small" aria-label={tx("إلغاء", "Cancel")} onClick={props.onCancel}>
          <IconClose size={16} />
        </button>
      </header>
      <p>{serverText(props.message)}</p>
      <p className="muted">
        {tx(
          `بيدخل الـ commit ${num(r.counts.files)} ${filesWord(r.counts.files)} (${num(r.counts.untracked)} جديد) بحجم ${formatBytes(r.counts.bytes)}.`,
          `The commit would include ${num(r.counts.files)} ${filesWord(r.counts.files)} (${num(r.counts.untracked)} new), ${formatBytes(r.counts.bytes)} in total.`,
        )}
      </p>
      <ul className="merge-review-reasons">
        {r.reasons.map((reason) => (
          <li key={reason}>{reasonText(reason, r)}</li>
        ))}
      </ul>

      {canExclude && (
        <div className="merge-review-block">
          <strong>{tx("«استبعد المشبوهة» يستبعد هذي من الـ commit", "“Exclude suspicious” leaves these out of the commit")}</strong>
          <ul className="copy-list" dir="ltr">
            {r.suspicious.map((s) => (
              <li key={s.path}>
                <bdi>{s.path}</bdi> <span className="muted">· {tx(...WHY[s.why])}</span>
              </li>
            ))}
          </ul>
          <small className="muted">{tx("تبقى في النسخة غير محفوظة، وما نلمس .gitignore المشروع.", "They stay in the copy, uncommitted; the project's .gitignore isn't touched.")}</small>
        </div>
      )}

      {r.trackedSensitive.length > 0 && (
        <div className="merge-review-block tracked" role="note">
          <strong>{tx("ملفات حساسة متتبَّعة أصلاً وفيها تعديل", "Sensitive files that are already tracked and changed")}</strong>
          <ul className="copy-list" dir="ltr">
            {r.trackedSensitive.map((p) => (
              <li key={p}>
                <bdi>{p}</bdi>
              </li>
            ))}
          </ul>
          <small>
            {tx(
              "«استبعد» ما يشمل هذي: الاستبعاد يشتغل على الملفات الجديدة بس، والمتتبَّع يدخل الـ commit بتعديله. لو ما تبيها في المستودع، شيلها من التتبع بنفسك (git rm --cached <الملف> وأضفها لـ .gitignore)، أو ادمج كما هي.",
              "“Exclude” doesn't cover these: exclusion only works on new files, and a tracked file's changes go into the commit. If you don't want them in the repository, untrack them yourself (git rm --cached <file> and add them to .gitignore), or merge as is.",
            )}
          </small>
        </div>
      )}

      {r.largest.length > 0 && (
        <details className="merge-review-block">
          <summary>{tx("أكبر الملفات حسب المجلد", "Largest files by folder")}</summary>
          <ul className="merge-review-groups" dir="ltr">
            {r.largest.map((g) => (
              <li key={g.dir}>
                <span className="mono">{g.dir ? `${g.dir}/` : tx("(جذر النسخة)", "(copy root)")}</span>
                <ul>
                  {g.files.map((f) => (
                    <li key={f.path}>
                      <bdi className="mono">{g.dir ? f.path.slice(g.dir.length + 1) : f.path}</bdi> <span className="muted">{formatBytes(f.bytes)}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </details>
      )}

      {props.disabled && <p className="muted">{props.disabled}</p>}
      <footer className="merge-review-foot">
        <button type="button" className="btn small primary" disabled={!canExclude || !!props.disabled} title={canExclude ? undefined : tx("ما فيه ملفات جديدة مشبوهة تنستبعد", "No new suspicious files to exclude")} onClick={() => props.onAction("exclude", r.fingerprint)}>
          {tx("استبعد المشبوهة وادمج", "Exclude suspicious and merge")}
        </button>
        <button type="button" className="btn small danger" disabled={!!props.disabled} onClick={() => props.onAction("asis", r.fingerprint)}>
          {tx("ادمج كما هي", "Merge as is")}
        </button>
        <button type="button" className="btn small" onClick={props.onCancel}>
          {tx("إلغاء", "Cancel")}
        </button>
        {props.onOpenSettings && (
          <button type="button" className="link-btn" onClick={props.onOpenSettings}>
            {tx("الإعدادات", "Settings")}
          </button>
        )}
      </footer>
    </section>
  );
}

const lines = (s: string) =>
  s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

/** النموذج المحرّر للإعداد؛ null لو رقم غير صالح (الخادم يتحقق من الباقي ويرجع السبب) */
export function parseGuardDraft(d: { maxUntracked: string; maxFileMB: string; maxTotalMB: string; generatedDirs: string; sensitive: string }): MergeGuardSettings | null {
  const n = (v: string) => (/^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN);
  const out = { maxUntracked: n(d.maxUntracked), maxFileMB: n(d.maxFileMB), maxTotalMB: n(d.maxTotalMB), generatedDirs: lines(d.generatedDirs), sensitive: lines(d.sensitive) };
  return [out.maxUntracked, out.maxFileMB, out.maxTotalMB].some((v) => !Number.isInteger(v) || v < 1) ? null : out;
}

const toDraft = (s: MergeGuardSettings) => ({ maxUntracked: String(s.maxUntracked), maxFileMB: String(s.maxFileMB), maxTotalMB: String(s.maxTotalMB), generatedDirs: s.generatedDirs.join("\n"), sensitive: s.sensitive.join("\n") });

const samePath = (a: string, b: string) => a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase();

/** إعدادات المشروع: قسم «فحص ما قبل الدمج» (المكان الوحيد لتعديله؛ رابط بطاقة المراجعة يفتحه) */
export function ProjectSettingsDialog(props: { dir: string; info: FolderInfo | null; connected: boolean; send: (cmd: ClientCommand) => boolean; onClose: () => void }) {
  const info = props.info && samePath(props.info.path, props.dir) ? props.info : null;
  const guard = info?.mergeGuard;
  const [draft, setDraft] = useState(() => toDraft(guard?.settings ?? DEFAULT_MERGE_GUARD));
  const [saving, setSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const loaded = useRef(false);
  useEffect(() => {
    props.send({ type: "inspect-folder", path: props.dir });
  }, [props.dir]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!guard) return;
    // أول تحميل، أو رد الحفظ: نعرض المحفوظ (لو رُفض الحفظ نخلي اللي كتبه المستخدم مع السبب)
    if (!loaded.current || (saving && !guard.error)) setDraft(toDraft(guard.settings));
    loaded.current = true;
    setSaving(false);
  }, [guard]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = (mergeGuard: MergeGuardSettings | null) => {
    setLocalError(null);
    setSaving(true);
    if (!props.send({ type: "set-project-config", path: props.dir, mergeGuard })) setSaving(false);
  };
  const field = (key: "maxUntracked" | "maxFileMB" | "maxTotalMB", label: string) => (
    <label className="guard-num">
      <span>{label}</span>
      <input className="input" type="number" min={1} dir="ltr" inputMode="numeric" value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
    </label>
  );
  return (
    <Modal title={tx("إعدادات المشروع", "Project settings")} onClose={props.onClose}>
      <div className="modal-body">
        <p className="muted">
          <bdi dir="ltr" className="mono">
            {props.dir}
          </bdi>
        </p>
        <section aria-labelledby="set-merge-guard" className="field">
          <strong id="set-merge-guard">{tx("فحص ما قبل الدمج", "Pre-merge check")}</strong>
          <small className="muted">
            {tx(
              "قبل «حفظ ودمج» نفحص اللي بيدخل الـ commit، ونوقف للمراجعة لو تعدّى حداً أو فيه مجلدات مولّدة جديدة أو ملفات حساسة.",
              "Before “Save and merge”, Kecode checks what would go into the commit and stops for review if it exceeds a limit or includes new generated folders or sensitive files.",
            )}
          </small>
          {!guard ? (
            <p className="muted">{tx("جاري التحميل…", "Loading…")}</p>
          ) : (
            <>
              <div className="guard-nums">
                {field("maxUntracked", tx("أقصى ملفات جديدة غير متتبَّعة", "Max new untracked files"))}
                {field("maxFileMB", tx("أقصى حجم للملف (MB)", "Max file size (MB)"))}
                {field("maxTotalMB", tx("أقصى حجم كلي (MB)", "Max total size (MB)"))}
              </div>
              <label className="field-label" htmlFor="guard-generated">
                {tx("مجلدات مولّدة (اسم في كل سطر، * و ?؛ على الملفات الجديدة فقط)", "Generated folders (one name per line, * and ?; new files only)")}
              </label>
              <textarea id="guard-generated" className="textarea mono" dir="ltr" rows={4} value={draft.generatedDirs} onChange={(e) => setDraft({ ...draft, generatedDirs: e.target.value })} />
              <label className="field-label" htmlFor="guard-sensitive">
                {tx("ملفات حساسة (اسم في كل سطر؛ ! للاستثناء مثل !.env.example)", "Sensitive files (one name per line; ! for exceptions such as !.env.example)")}
              </label>
              <textarea id="guard-sensitive" className="textarea mono" dir="ltr" rows={4} value={draft.sensitive} onChange={(e) => setDraft({ ...draft, sensitive: e.target.value })} />
              {(localError || guard.error) && <p className="form-error">{localError ?? serverText(guard.error!)}</p>}
              {!guard.custom && <small className="muted">{tx("هذي القيم الافتراضية.", "These are the defaults.")}</small>}
            </>
          )}
        </section>
      </div>
      <footer className="modal-foot">
        {guard?.custom && (
          <button type="button" className="btn" disabled={saving || !props.connected} onClick={() => save(null)}>
            {tx("رجّع الافتراضي", "Restore defaults")}
          </button>
        )}
        <button type="button" className="btn" onClick={props.onClose}>
          {tx("إغلاق", "Close")}
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={!guard || saving || !props.connected}
          onClick={() => {
            const parsed = parseGuardDraft(draft);
            if (!parsed) return setLocalError(tx("الحدود لازم تكون أرقاماً صحيحة من 1 وفوق.", "Limits must be whole numbers of 1 or more."));
            save(parsed);
          }}
        >
          {saving ? tx("جاري الحفظ…", "Saving…") : tx("حفظ", "Save")}
        </button>
      </footer>
    </Modal>
  );
}
