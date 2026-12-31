import { useEffect, useRef, useState } from "react";
import { DEFAULT_MERGE_GUARD, MAX_LIMIT_MINUTES, MAX_LIMIT_USD, type ClientCommand, type FolderInfo, type MergeGuardSettings, type MergeReview, type MergeReviewReason, type PackagesChoice, type ProjectPolicy, type WorkLimits } from "@seework/shared";
import { IconClose, IconWarn } from "./icons";
import { isRemoteMode } from "./deviceAuth";
import { ProjectInstructions } from "./ProjectInstructions";
import { Modal } from "./Modal";
import { CodeList } from "./CodeList";
import { PackageList } from "./PackageList";
import { ProjectSecrets } from "./ProjectSecrets";
import { SecretList } from "./SecretList";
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
    case "secret": {
      const n = r.secrets?.length ?? 0;
      return tx(n === 1 ? "سر محتمل واحد (مفتاح أو كلمة سر)." : `${num(n)} أسرار محتملة (مفاتيح أو كلمات سر).`, n === 1 ? "1 possible secret (key or password)." : `${num(n)} possible secrets (keys or passwords).`);
    }
    case "package": {
      const n = r.packages?.length ?? 0;
      return tx(n === 1 ? "حزمة جديدة فيها ثغرة معروفة." : `حزم جديدة فيها ثغرات معروفة: ${num(n)}.`, n === 1 ? "1 new package with a known vulnerability." : `${num(n)} new packages with known vulnerabilities.`);
    }
    case "code": {
      const n = r.code?.length ?? 0;
      return tx(n === 1 ? "سطر جديد قد يكون ثغرة." : `أسطر جديدة قد تكون ثغرات: ${num(n)}.`, n === 1 ? "1 new line that may be a vulnerability." : `${num(n)} new lines that may be vulnerabilities.`);
    }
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
        <strong id="merge-review-title">{tx("الدمج يحتاج إلى مراجعة", "The merge needs review")}</strong>
        <button type="button" className="icon-btn small" aria-label={tx("إلغاء", "Cancel")} onClick={props.onCancel}>
          <IconClose size={16} />
        </button>
      </header>
      <p>{serverText(props.message)}</p>
      <p className="muted">
        {tx(
          `سيدخل الـ commit ${num(r.counts.files)} ${filesWord(r.counts.files)} (${num(r.counts.untracked)} جديد) بحجم ${formatBytes(r.counts.bytes)}.`,
          `The commit would include ${num(r.counts.files)} ${filesWord(r.counts.files)} (${num(r.counts.untracked)} new), ${formatBytes(r.counts.bytes)} in total.`,
        )}
      </p>
      <ul className="merge-review-reasons">
        {r.reasons.map((reason) => (
          <li key={reason}>{reasonText(reason, r)}</li>
        ))}
      </ul>

      {!!r.secrets?.length && <SecretList secrets={r.secrets} />}
      {!!r.packages?.length && <PackageList packages={r.packages} />}
      {!!r.code?.length && <CodeList code={r.code} />}

      {canExclude && (
        <div className="merge-review-block">
          <strong>{tx("«استبعد المشبوهة» يستبعد هذه من الـ commit", "“Exclude suspicious” leaves these out of the commit")}</strong>
          <ul className="copy-list" dir="ltr">
            {r.suspicious.map((s) => (
              <li key={s.path}>
                <bdi>{s.path}</bdi> <span className="muted">· {tx(...WHY[s.why])}</span>
              </li>
            ))}
          </ul>
          <small className="muted">{tx("تبقى في النسخة غير محفوظة، ولا نلمس ملف .gitignore الخاص بالمشروع.", "They stay in the copy, uncommitted; the project's .gitignore isn't touched.")}</small>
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
              "«استبعد» لا يشمل هذه: الاستبعاد يعمل على الملفات الجديدة فقط، والمتتبَّع يدخل الـ commit بتعديله. إذا لم تكن تريدها في المستودع، فأزلها من التتبع بنفسك (git rm --cached <الملف> وأضفها إلى .gitignore)، أو ادمج كما هي.",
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
        <button type="button" className="btn small primary" disabled={!canExclude || !!props.disabled} title={canExclude ? undefined : tx("لا توجد ملفات جديدة مشبوهة لاستبعادها", "No new suspicious files to exclude")} onClick={() => props.onAction("exclude", r.fingerprint)}>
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

/** سقف العمل من خانات النموذج: الفاضي بدون حد؛ null لو رقم غير صالح */
export function parseLimitsDraft(d: { costUsd: string; minutes: string }): WorkLimits | null {
  const cost = d.costUsd.trim();
  const minutes = d.minutes.trim();
  if ((cost && !(/^\d+(\.\d{1,2})?$/.test(cost) && Number(cost) >= 0.01 && Number(cost) <= MAX_LIMIT_USD)) || (minutes && !(/^\d+$/.test(minutes) && Number(minutes) >= 1 && Number(minutes) <= MAX_LIMIT_MINUTES))) return null;
  return { ...(cost ? { costUsd: Number(cost) } : {}), ...(minutes ? { minutes: Number(minutes) } : {}) };
}

export const limitsToDraft = (l?: WorkLimits) => ({ costUsd: l?.costUsd !== undefined ? String(l.costUsd) : "", minutes: l?.minutes !== undefined ? String(l.minutes) : "" });

const toDraft = (s: MergeGuardSettings) => ({ maxUntracked: String(s.maxUntracked), maxFileMB: String(s.maxFileMB), maxTotalMB: String(s.maxTotalMB), generatedDirs: s.generatedDirs.join("\n"), sensitive: s.sensitive.join("\n") });

const POLICY_FIELDS = ["allow", "ask", "deny", "protect", "sites"] as const;
type PolicyList = (typeof POLICY_FIELDS)[number];
type PolicyDraft = Record<PolicyList, string> & { otherSites: ProjectPolicy["otherSites"] };
const policyToDraft = (p?: ProjectPolicy): PolicyDraft => ({ ...(Object.fromEntries(POLICY_FIELDS.map((f) => [f, (p?.[f] ?? []).join("\n")])) as Record<PolicyList, string>), otherSites: p?.otherSites ?? "ask" });
export const parsePolicyDraft = (d: PolicyDraft): ProjectPolicy => ({ allow: lines(d.allow), ask: lines(d.ask), deny: lines(d.deny), protect: lines(d.protect), sites: lines(d.sites), otherSites: d.otherSites });

const samePath = (a: string, b: string) => a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase();

type SettingsTab = "general" | "instructions" | "policy" | "secrets" | "merge";
const TABS: readonly { id: SettingsTab; label: () => string }[] = [
  { id: "general", label: () => tx("عام", "General") },
  { id: "instructions", label: () => tx("التعليمات", "Instructions") },
  { id: "policy", label: () => tx("الصلاحيات", "Permissions") },
  { id: "secrets", label: () => tx("الأسرار", "Secrets") },
  { id: "merge", label: () => tx("قبل الدمج", "Before merging") },
];

/**
 * إعدادات المشروع بأقسام. كل الأقسام مرسومة والمخفي ما يضيع اللي انكتب فيه، والحفظ يشملها كلها.
 * التعليمات والأسرار لهم أزرارهم، وفحص الدمج يتعدّل من هنا بس (رابط بطاقة المراجعة يفتح قسمه).
 */
export function ProjectSettingsDialog(props: { dir: string; info: FolderInfo | null; connected: boolean; send: (cmd: ClientCommand) => boolean; onClose: () => void; start?: SettingsTab }) {
  const [tab, setTab] = useState<SettingsTab>(props.start ?? "general");
  const info = props.info && samePath(props.info.path, props.dir) ? props.info : null;
  const guard = info?.mergeGuard;
  const [draft, setDraft] = useState(() => toDraft(guard?.settings ?? DEFAULT_MERGE_GUARD));
  const [limits, setLimits] = useState(() => limitsToDraft(info?.limits));
  const [notes, setNotes] = useState(() => info?.mergeNotes === true);
  const [packages, setPackages] = useState<PackagesChoice>(() => info?.packages ?? "link");
  const [policy, setPolicy] = useState(() => policyToDraft(info?.policy));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const loaded = useRef(false);
  useEffect(() => {
    props.send({ type: "inspect-folder", path: props.dir });
  }, [props.dir]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!info) return;
    // أول تحميل، أو رد الحفظ: نعرض المحفوظ (لو رُفض الحفظ نخلي اللي كتبه المستخدم مع السبب)
    if (guard && (!loaded.current || (saving && !guard.error))) setDraft(toDraft(guard.settings));
    if (!loaded.current || (saving && !info.limits?.error)) setLimits(limitsToDraft(info.limits));
    if (!loaded.current || saving) setNotes(info.mergeNotes === true);
    if (!loaded.current || saving) setPackages(info.packages ?? "link");
    if (!loaded.current || (saving && !info.policy?.error)) setPolicy(policyToDraft(info.policy));
    loaded.current = true;
    if (saving) {
      // المرفوض ممكن يكون في قسم مو ظاهر
      const bad: SettingsTab | null = info.limits?.error ? "general" : info.policy?.error ? "policy" : guard?.error ? "merge" : null;
      setSaved(!bad);
      if (bad) setTab(bad);
    }
    setSaving(false);
  }, [info]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = (change: { mergeGuard?: MergeGuardSettings | null; limits?: WorkLimits; mergeNotes?: boolean; packages?: PackagesChoice; policy?: ProjectPolicy }) => {
    setLocalError(null);
    setSaved(false);
    setSaving(true);
    if (!props.send({ type: "set-project-config", path: props.dir, ...change })) setSaving(false);
  };
  const policyArea = (key: PolicyList, label: string, example: string) => (
    <>
      <label className="field-label" htmlFor={`policy-${key}`}>{label}</label>
      <textarea id={`policy-${key}`} className="textarea mono" dir="ltr" rows={2} spellCheck={false} disabled={!info} placeholder={example} value={policy[key]} onChange={(e) => setPolicy({ ...policy, [key]: e.target.value })} />
    </>
  );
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
          <bdi dir="ltr" className="mono" style={{ overflowWrap: "anywhere" }}>
            {props.dir}
          </bdi>
        </p>
        <div role="tablist" aria-label={tx("أقسام الإعدادات", "Settings sections")} className="memory-kinds memory-tabs settings-tabs">
          {TABS.filter((t) => t.id !== "instructions" || !isRemoteMode()).map((t) => (
            <button key={t.id} type="button" role="tab" id={`ps-tab-${t.id}`} aria-controls={`ps-${t.id}`} aria-selected={tab === t.id} onClick={() => setTab(t.id)}>{t.label()}</button>
          ))}
        </div>
        <div role="tabpanel" id="ps-general" aria-labelledby="ps-tab-general" hidden={tab !== "general"} className="settings-panel">
          <section aria-labelledby="set-limits" className="field">
            <strong id="set-limits">{tx("سقف التكلفة والوقت", "Cost and time limits")}</strong>
            <small className="muted">
              {tx(
                "يوقف SeeWork الوكيل إذا وصل إلى الحد. يبدأ العدّ من آخر رسالة منك ويشمل الإصلاح التلقائي والرسائل المنتظرة. الخانة الفارغة تعني بدون حد.",
                "SeeWork stops the agent when it reaches a limit. Counting starts at your last message and includes automatic fixes and queued messages. Leave a field empty for no limit.",
              )}
            </small>
            <div className="guard-nums">
              <label className="guard-num">
                <span>{tx("أقصى تكلفة (دولار)", "Max cost (USD)")}</span>
                <input className="input" type="number" min={0.01} max={MAX_LIMIT_USD} step="any" dir="ltr" inputMode="decimal" disabled={!info} value={limits.costUsd} onChange={(e) => setLimits({ ...limits, costUsd: e.target.value })} />
              </label>
              <label className="guard-num">
                <span>{tx("أقصى وقت عمل (دقيقة)", "Max working time (minutes)")}</span>
                <input className="input" type="number" min={1} max={MAX_LIMIT_MINUTES} dir="ltr" inputMode="numeric" disabled={!info} value={limits.minutes} onChange={(e) => setLimits({ ...limits, minutes: e.target.value })} />
              </label>
            </div>
            <small className="muted">
              {tx(
                "حد الوقت لكل المحرّكات، ولا يحتسب انتظار موافقتك أو الشبكة. التكلفة تقديرية: يبلّغ عنها OpenCode أثناء العمل، وClaude بعد نهاية الدور، ولا يبلّغ عنها Codex وCursor.",
                "The time limit works with every engine and skips time spent waiting for you or the network. Cost is an estimate: OpenCode reports it while working, Claude after each turn, and Codex and Cursor don’t report it.",
              )}
            </small>
            {info?.limits?.error && <p className="form-error">{serverText(info.limits.error)}</p>}
          </section>
          {info?.git && (
            <section aria-labelledby="set-packages" className="field">
              <strong id="set-packages">{tx("حزم نسخة الجلسة", "Packages in the session copy")}</strong>
              <select className="input" aria-labelledby="set-packages" aria-describedby="packages-note" value={packages} onChange={(e) => setPackages(e.target.value as PackagesChoice)}>
                <option value="ask">{tx("اسألني كل مرة", "Ask me every time")}</option>
                <option value="link">{tx("اربطها من المشروع الأصلي", "Link them from the original project")}</option>
                <option value="main">{tx("اربطها، وإذا كانت ناقصة فثبّتها في المشروع الأصلي مرة", "Link them, and if missing install once in the original project")}</option>
                <option value="install">{tx("ثبّتها في النسخة", "Install them in the copy")}</option>
                <option value="never">{tx("لا تسألني ولا تثبّت", "Don't ask or install")}</option>
              </select>
              <small id="packages-note" className="muted">
                {tx(
                  "ينطبق على الجلسات الجديدة التي في نسخة مستقلة. يصلح الربط عندما تكون الحزم المطلوبة نفسها ومثبّتة في مشروعك، ولا يتوفر مع pnpm. إذا لم يصلح فسنسألك.",
                  "Applies to new sessions that work in a separate copy. Linking works when the required packages are the same and installed in your project. It isn't available with pnpm. When it can't link, SeeWork asks you.",
                )}
              </small>
            </section>
          )}
          <section aria-labelledby="set-merge-notes" className="field">
            <strong id="set-merge-notes">{tx("ملاحظات بعد الدمج", "Notes after a merge")}</strong>
            <label className="checks-auto">
              <input type="checkbox" checked={notes} disabled={!info} aria-describedby="merge-notes-note" onChange={(e) => setNotes(e.target.checked)} />{" "}
              {tx("بعد كل دمج، اقترح ملاحظات لذاكرة المشروع", "After each merge, suggest notes for the project's memory")}
            </label>
            <small id="merge-notes-note" className="muted">
              {tx(
                "يقرأ محرّك الجلسة العمل المدموج ويقترح حتى 3 ملاحظات، ولا يُحفظ شيء إلا بموافقتك. كل دمج يستهلك رسالة من اشتراكك.",
                "The session's engine reads the merged work and suggests up to 3 notes. Nothing is saved without your approval. Each merge uses one message of your subscription.",
              )}
            </small>
          </section>
        </div>
        {!isRemoteMode() && (
          <div role="tabpanel" id="ps-instructions" aria-labelledby="ps-tab-instructions" hidden={tab !== "instructions"} className="settings-panel">
            <ProjectInstructions dir={props.dir} connected={props.connected} send={props.send} />
          </div>
        )}
        <div role="tabpanel" id="ps-policy" aria-labelledby="ps-tab-policy" hidden={tab !== "policy"} className="settings-panel">
          <section aria-labelledby="set-policy" className="field">
            <strong id="set-policy">{tx("سياسة المشروع", "Project policy")}</strong>
            <small className="muted">
              {tx(
                "ما يعمل دون أن يسألك وما هو ممنوع، لكل المحرّكات. سطر لكل أمر، والنجمة في آخره تعني أي إضافة بعده، مثل \u2066npm run *\u2069. الأمر المسموح يشغّل السكربت الموجود في المشروع كما هو، حتى لو عدّله الوكيل.",
                "What runs without asking you and what is blocked, for every engine. One command per line. A star at the end means anything may follow, like npm run *. An allowed command runs the project's script as it is, even if the agent has edited it.",
              )}
            </small>
            {policyArea("allow", tx("تعمل بدون سؤال (في الوصول الجزئي)", "Run without asking (Partial access)"), "npm test\nnpm run *")}
            {policyArea("ask", tx("تسأل دائماً (حتى في الوصول الكامل)", "Always ask (even with Full access)"), "git push\nnpm publish")}
            {policyArea("deny", tx("ممنوعة دائماً", "Always blocked"), "git push --force\nterraform")}
            {policyArea("protect", tx("ملفات ومجلدات لا تُعدَّل", "Files and folders that can't be edited"), "migrations/\n*.lock")}
            <small className="muted">
              {tx(
                "يقرأ المنع نص الأمر، فلا يكشف أمراً داخل سكربت يكتبه الوكيل. وإذا ذكر أمر ملفاً محمياً، فسيسألك حتى في الوصول الكامل.",
                "Blocking reads the command's text, so it can't see a command inside a script the agent writes. A command that names a protected file asks you, even with Full access.",
              )}
            </small>
            {policyArea("sites", tx("مواقع بدون سؤال (في الوصول الجزئي)", "Sites without asking (Partial access)"), "docs.python.org\n*.github.com")}
            <label className="checks-auto">
              <input type="checkbox" checked={policy.otherSites === "block"} disabled={!info} aria-describedby="policy-sites-note" onChange={(e) => setPolicy({ ...policy, otherSites: e.target.checked ? "block" : "ask" })} />{" "}
              {tx("ارفض أي موقع خارج القائمة بدلاً من أن يسألني", "Refuse sites that aren't on the list instead of asking me")}
            </label>
            <small id="policy-sites-note" className="muted">
              {tx(
                "عندما تكتب موقعاً هنا، فإن أي موقع آخر يسألك دائماً، حتى في الوصول الكامل، ومعه الأوامر التي فيها رابط إليه. هذه قاعدة على الموافقات، وليست عزلاً: لا تشمل سكربتاً يتصل من داخله، ولا أمراً مثل \u2066npm install\u2069، ولا بحث Codex.",
                "Once you list a site, any other site always asks you, even with Full access, including commands that contain a link to it. This is a rule on approvals, not isolation: it can't catch a script that connects by itself, a command like npm install, or Codex's own web search.",
              )}
            </small>
            {info?.policy?.broken && <p className="form-error">{tx("تعذّرت قراءة ملف السياسة، فكل شيء يسألك الآن. اكتب القوائم من جديد واحفظ.", "The policy file can't be read, so everything asks you for now. Write the lists again and save.")}</p>}
            {info?.policy?.error && <p className="form-error">{serverText(info.policy.error)}</p>}
          </section>
        </div>
        <div role="tabpanel" id="ps-secrets" aria-labelledby="ps-tab-secrets" hidden={tab !== "secrets"} className="settings-panel">
          <ProjectSecrets dir={props.dir} info={info} connected={props.connected} send={props.send} />
        </div>
        <div role="tabpanel" id="ps-merge" aria-labelledby="ps-tab-merge" hidden={tab !== "merge"} className="settings-panel">
          <section aria-labelledby="set-merge-guard" className="field">
            <strong id="set-merge-guard">{tx("فحص ما قبل الدمج", "Pre-merge check")}</strong>
            <small className="muted">
              {tx(
                "قبل «حفظ ودمج» نفحص ما سيدخل الـ commit، ونتوقف للمراجعة إذا تجاوز حداً أو كانت فيه مجلدات مولّدة جديدة أو ملفات حساسة.",
                "Before “Save and merge”, SeeWork checks what would go into the commit and stops for review if it exceeds a limit or includes new generated folders or sensitive files.",
              )}
            </small>
            {!guard ? (
              <p className="muted">{info ? tx("متوفر لمستودعات git فقط.", "Only available for git repositories.") : tx("جارٍ التحميل…", "Loading…")}</p>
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
                {guard.error && <p className="form-error">{serverText(guard.error)}</p>}
                {!guard.custom && <small className="muted">{tx("هذه القيم الافتراضية.", "These are the defaults.")}</small>}
              </>
            )}
          </section>
        </div>
        {localError && <p className="form-error" role="alert">{localError}</p>}
        {saved && !localError && <p className="muted small-text" role="status">{tx("حُفظ. يبدأ السقف من رسالتك التالية.", "Saved. Limits apply from your next message.")}</p>}
      </div>
      <footer className="modal-foot">
        {guard?.custom && tab === "merge" && (
          <button type="button" className="btn" disabled={saving || !props.connected} onClick={() => save({ mergeGuard: null })}>
            {tx("استعادة الافتراضي", "Restore defaults")}
          </button>
        )}
        <button type="button" className="btn" onClick={props.onClose}>
          {tx("إغلاق", "Close")}
        </button>
        {tab !== "instructions" && tab !== "secrets" && <button
          type="button"
          className="btn primary"
          disabled={!info || saving || !props.connected}
          onClick={() => {
            const nextLimits = parseLimitsDraft(limits);
            if (!nextLimits) return setTab("general"), setLocalError(tx(`السقف: التكلفة من 0.01 إلى ${MAX_LIMIT_USD} دولار، والوقت رقم صحيح من 1 إلى ${MAX_LIMIT_MINUTES} دقيقة.`, `Limits: cost from $0.01 to $${MAX_LIMIT_USD}, and time as a whole number from 1 to ${MAX_LIMIT_MINUTES} minutes.`));
            // تنرسل لو تغيّرت بس: لو الملف ما انقرأ، حفظ إعداد ثاني ما يمسح قواعد المستخدم
            const rules = JSON.stringify(policy) === JSON.stringify(policyToDraft(info?.policy)) ? {} : { policy: parsePolicyDraft(policy) };
            // فحص الدمج ينرسل لو تغيّر بس: حفظه يثبّته كإعداد خاص بدل الافتراضي
            if (!guard || JSON.stringify(draft) === JSON.stringify(toDraft(guard.settings))) return save({ limits: nextLimits, mergeNotes: notes, packages, ...rules });
            const parsed = parseGuardDraft(draft);
            if (!parsed) return setTab("merge"), setLocalError(tx("يجب أن تكون الحدود أعداداً صحيحة من 1 فما فوق.", "Limits must be whole numbers of 1 or more."));
            save({ mergeGuard: parsed, limits: nextLimits, mergeNotes: notes, packages, ...rules });
          }}
        >
          {saving ? tx("جارٍ الحفظ…", "Saving…") : tx("حفظ", "Save")}
        </button>}
      </footer>
    </Modal>
  );
}
