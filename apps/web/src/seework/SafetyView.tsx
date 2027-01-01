import { useEffect, useState } from "react";
import { canFix, ENGINES, MAX_SAFETY_FIX, MAX_SAFETY_REASON, type ClientCommand, type Engine, type SafetyFinding, type SafetyGap, type SafetyLevel, type SafetyState } from "@seework/shared";
import { composerText as tx, isEnglish, serverText } from "../composerLocale";
import { isRemoteMode } from "../deviceAuth";
import { lastModel } from "../models";
import { EXTERNAL_REL, externalHref } from "../safeUrl";
import { num } from "../sessionUi";
import { relTime } from "../sidebarModel";

export interface SafetyInfo {
  dir: string;
  state: SafetyState;
  error?: string;
  /** مهمة الإصلاح الأخيرة بدأت */
  started?: true;
}

const LEVEL: Record<SafetyLevel, () => string> = {
  critical: () => tx("حرجة", "Critical"),
  high: () => tx("عالية", "High"),
  medium: () => tx("متوسطة", "Medium"),
};
const TYPE: Record<SafetyFinding["type"], () => string> = {
  secret: () => tx("أسرار", "Secrets"),
  package: () => tx("حزم", "Packages"),
  code: () => tx("كود", "Code"),
};
const CODE = {
  command: () => tx("أمر نظام يُبنى من متغير", "System command built from a variable"),
  sql: () => tx("استعلام قاعدة بيانات يُبنى من متغير", "Database query built from a variable"),
  eval: () => tx("تشغيل نص على أنه كود", "Text run as code"),
  html: () => tx("HTML يُعرض بدون تنظيف", "HTML shown without cleaning"),
  tls: () => tx("التحقق من شهادة الاتصال معطّل", "Connection certificate check is off"),
  deserialize: () => tx("قراءة بيانات قد تشغّل كوداً", "Reading data that can run code"),
};
const GAP: Record<SafetyGap, () => string> = {
  files: () => tx("تعذّرت قراءة بعض ملفات الحزم.", "Some package files couldn't be read."),
  large: () => tx("بعض الملفات لم تُفحص لأنها أكبر من 2 ميجابايت أو تعذّرت قراءتها.", "Some files weren't scanned because they're larger than 2 MB or couldn't be read."),
  history: () => tx("لم يُفحص تاريخ git كاملاً لأنه كبير أو تعذّرت قراءته.", "The git history wasn't fully scanned, because it's large or couldn't be read."),
  npm: () => tx("لم يصل رد كامل من سجل npm. تأكد من الإنترنت وأعد الفحص.", "The npm registry didn't answer in full. Check your connection and scan again."),
  osv: () => tx("لم يصل رد كامل من قاعدة OSV. تأكد من الإنترنت وأعد الفحص.", "The OSV database didn't answer in full. Check your connection and scan again."),
  "osv-off": () => tx("في المشروع حزم من لغات أخرى لم تُفحص، لأن فحصها عبر OSV متوقف.", "The project has packages from other languages that weren't checked, because checking them with OSV is off."),
  private: () => tx("لم تُفحص الحزم التي مصدرها سجل خاص أو مستودع، حتى لا تُرسل أسماؤها.", "Packages from a private registry or a repository weren't checked, so their names aren't sent."),
  unpinned: () => tx("لم تُفحص الحزم التي ليس لها إصدار محدد. استخدم ملف قفل لتُفحص.", "Packages without an exact version weren't checked. Use a lock file to include them."),
};
const PAGE = 60;
const engineLabel = (engine: Engine) => ENGINES.find((e) => e.id === engine)?.label ?? engine;

function secretTitle(f: Extract<SafetyFinding, { type: "secret" }>): string {
  if (f.kind === "file") return tx("ملف أسرار محفوظ في git", "Secrets file saved in git");
  if (f.kind === "private-key") return tx("مفتاح خاص", "Private key");
  if (f.kind === "password") return tx("كلمة سر", "Password");
  return tx(`مفتاح ${f.label ?? ""}`, `${f.label ?? ""} key`);
}

function Details({ f }: { f: SafetyFinding }) {
  if (f.type === "package") {
    return (
      <>
        <strong><bdi dir="ltr">{f.name}@{f.version}</bdi></strong>
        <span className="small-text"><a href={externalHref(f.url ?? "")} target="_blank" rel={EXTERNAL_REL}><bdi dir="ltr">{f.title}</bdi></a></span>
        <span className="muted small-text auto-meta">
          <bdi dir="ltr">{f.path}</bdi>
          {f.count > 1 && <span>{tx(`عدد ثغراتها: ${num(f.count)}`, `${num(f.count)} vulnerabilities`)}</span>}
          <span>{f.fixed ? <>{tx("يصلحها الإصدار", "Fixed in")} <bdi dir="ltr">{f.fixed}</bdi></> : tx("الإصدار الذي يصلحها كلها غير معروف", "The version that fixes them all isn't known")}</span>
        </span>
      </>
    );
  }
  const at = <bdi dir="ltr">{f.line ? `${f.path}:${f.line}` : f.path}</bdi>;
  if (f.type === "code") {
    return (
      <>
        <strong>{CODE[f.kind]()}</strong>
        <code className="safety-code" dir="ltr">{f.code}</code>
        <span className="muted small-text">{at}</span>
      </>
    );
  }
  return (
    <>
      <strong>{secretTitle(f)}</strong>
      <span className="muted small-text auto-meta">
        {at}
        {f.hint && <code dir="ltr">{f.hint}</code>}
        {f.commit && <span>{tx("في commit قديم", "In an old commit")} <bdi dir="ltr">{f.commit.slice(0, 7)}</bdi></span>}
      </span>
      <span className="small-text">
        {f.kind === "file" ? tx("أخرجه من git وأضفه إلى ‎.gitignore، وغيّر ما فيه من أسرار.", "Take it out of git, add it to .gitignore, and change any secrets in it.")
          : tx("إن كان حقيقياً فألغه لدى مزوّده وأصدر غيره. حذفه من الملف لا يكفي إذا حُفظ في git.", "If it's real, revoke it at its provider and create a new one. Deleting it from the file isn't enough once it's in git.")}
      </span>
    </>
  );
}

function Row(props: { f: SafetyFinding; off: boolean; picked: boolean; full: boolean; onPick: () => void; onFix: () => void; onIgnore: (reason: string) => void }) {
  const { f } = props;
  const [reason, setReason] = useState<string | null>(null);
  return (
    <li>
      {canFix(f) && <input type="checkbox" aria-label={tx("تحديد الملاحظة", "Select finding")} checked={props.picked} disabled={!props.picked && props.full} onChange={props.onPick} />}
      <span className={`safety-level ${f.level}`}>{LEVEL[f.level]()}</span>
      <div className="auto-main"><Details f={f} /></div>
      <div className="auto-tools">
        {canFix(f) && <button type="button" className="btn small" disabled={props.off} onClick={props.onFix}>{tx("أصلحها", "Fix")}</button>}
        {reason === null && <button type="button" className="btn small" disabled={props.off} onClick={() => setReason("")}>{tx("تجاهل", "Ignore")}</button>}
      </div>
      {reason !== null && (
        <form className="link-form" onSubmit={(e) => { e.preventDefault(); if (reason.trim()) { props.onIgnore(reason.trim()); setReason(null); } }}>
          <input className="input" autoFocus maxLength={MAX_SAFETY_REASON} value={reason} aria-label={tx("سبب التجاهل", "Why ignore it")} placeholder={tx("سبب التجاهل، مثل: مفتاح تجريبي", "Why ignore it, for example: a test key")} onChange={(e) => setReason(e.target.value)} />
          <button type="submit" className="btn small primary" disabled={props.off || !reason.trim()}>{tx("تجاهل", "Ignore")}</button>
          <button type="button" className="btn small" onClick={() => setReason(null)}>{tx("إلغاء", "Cancel")}</button>
        </form>
      )}
    </li>
  );
}

/** تبويب «الأمان»: آخر فحص للمشروع كله، والتجاهل بسبب، ومهمة إصلاح بنسختها */
export function SafetyView(props: { sessionId: string; info: SafetyInfo | undefined; engine: Engine; connected: boolean; send: (cmd: ClientCommand) => boolean | void }) {
  const { sessionId, send, connected } = props;
  const [type, setType] = useState<SafetyFinding["type"] | "all">("all");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState(PAGE);
  useEffect(() => {
    if (connected) send({ type: "safety", sessionId });
  }, [connected, sessionId]); // eslint-disable-line react-hooks/exhaustive-deps
  const { state, error, started } = props.info ?? {};
  if (!state) return <p className="muted" role="status">{tx("جارٍ التحميل…", "Loading…")}</p>;
  const { report, running } = state;
  const open = (report?.findings ?? []).filter((f) => !f.ignored);
  const ignored = (report?.findings ?? []).filter((f) => f.ignored);
  const list = type === "all" ? open : open.filter((f) => f.type === type);
  const chosen = open.filter((f) => picked.has(f.id) && canFix(f)).map((f) => f.id);
  const off = !connected || running;
  const fix = (ids: string[]) => {
    const model = lastModel(props.engine);
    if (send({ type: "fix-safety", sessionId, ids, engine: props.engine, ...(model ? { model } : {}), lang: isEnglish() ? "en" : "ar" }) !== false) setPicked(new Set());
  };
  const pick = (id: string) => setPicked((old) => {
    const next = new Set(old);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  return (
    <div className="safety">
      <div className="safety-head">
        <div className="auto-main">
          <strong>{!report ? tx("لم يُفحص المشروع بعد", "The project hasn't been scanned yet") : open.length ? tx(`عدد الملاحظات: ${num(open.length)}`, `${num(open.length)} findings`) : tx("لم يجد الفحص شيئاً", "The scan found nothing")}</strong>
          <span className="muted small-text">
            {report ? tx(`آخر فحص ${relTime(report.at)} · الملفات: ${num(report.files)} · الحزم: ${num(report.packages)}`, `Scanned ${relTime(report.at)} · ${num(report.files)} files · ${num(report.packages)} packages`)
              : tx("يبحث الفحص عن الأسرار في الملفات وتاريخ git، والكود الخطر، والحزم التي فيها ثغرات معروفة.", "The scan looks for secrets in files and git history, risky code, and packages with known vulnerabilities.")}
          </span>
        </div>
        <button type="button" className={`btn${report ? "" : " primary"}`} disabled={off} onClick={() => send({ type: "scan-safety", sessionId })}>{running ? tx("جارٍ الفحص…", "Scanning…") : report ? tx("أعد الفحص", "Scan again") : tx("افحص المشروع", "Scan project")}</button>
      </div>
      {error && <p className="form-error" role="alert">{serverText(error)}</p>}
      {started && <p className="small-text" role="status">{tx("بدأت مهمة الإصلاح في نسخة مستقلة. راجعها وادمجها من المهام، ثم أعد الفحص.", "The fix started in its own copy. Review and merge it from Tasks, then scan again.")}</p>}
      {!!report?.gaps.length && <ul className="safety-gaps small-text">{report.gaps.map((g) => <li key={g}>{GAP[g]()}</li>)}</ul>}
      {open.length > 0 && (
        <div className="safety-bar">
          <div className="auto-tools" role="group" aria-label={tx("نوع الملاحظات", "Finding type")}>
            {(["all", "secret", "package", "code"] as const).map((t) => {
              const n = t === "all" ? open.length : open.filter((f) => f.type === t).length;
              return <button key={t} type="button" className="btn small" aria-pressed={type === t} disabled={!n} onClick={() => { setType(t); setShown(PAGE); }}>{t === "all" ? tx("الكل", "All") : TYPE[t]()} {num(n)}</button>;
            })}
          </div>
          {chosen.length > 0 && <button type="button" className="btn small primary" disabled={off} onClick={() => fix(chosen)}>{tx(`أصلح المحدد (${num(chosen.length)}) بـ ${engineLabel(props.engine)}`, `Fix selected (${num(chosen.length)}) with ${engineLabel(props.engine)}`)}</button>}
        </div>
      )}
      {list.length > 0 && (
        <ul aria-label={tx("ملاحظات الأمان", "Security findings")}>
          {list.slice(0, shown).map((f) => <Row key={f.id} f={f} off={off} picked={picked.has(f.id)} full={chosen.length >= MAX_SAFETY_FIX} onPick={() => pick(f.id)} onFix={() => fix([f.id])} onIgnore={(reason) => send({ type: "ignore-safety", sessionId, id: f.id, reason })} />)}
        </ul>
      )}
      {list.length > shown && <button type="button" className="btn small" onClick={() => setShown(shown + PAGE)}>{tx(`عرض المزيد (${num(list.length - shown)})`, `Show more (${num(list.length - shown)})`)}</button>}
      {!!report?.more && <p className="muted small-text">{tx(`لم تُعرض ${num(report.more)} ملاحظة أقل خطورة. أصلح هذه أولاً ثم أعد الفحص.`, `${num(report.more)} less serious findings aren't shown. Fix these first, then scan again.`)}</p>}
      {ignored.length > 0 && (
        <details>
          <summary>{tx(`المتجاهلة (${num(ignored.length)})`, `Ignored (${num(ignored.length)})`)}</summary>
          <ul aria-label={tx("الملاحظات المتجاهلة", "Ignored findings")}>
            {ignored.map((f) => (
              <li key={f.id}>
                <div className="auto-main">
                  <Details f={f} />
                  <span className="small-text">{tx("السبب:", "Reason:")} <bdi>{f.ignored!.reason}</bdi></span>
                </div>
                <button type="button" className="btn small" disabled={off} onClick={() => send({ type: "ignore-safety", sessionId, id: f.id })}>{tx("إرجاع", "Restore")}</button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {!isRemoteMode() && (
        <label className="check-row">
          <input type="checkbox" checked={state.osv} disabled={!connected} onChange={(e) => send({ type: "safety-osv", sessionId, on: e.target.checked })} />
          <span>{tx("افحص حزم Python وGo وRust وJava و‎.NET وPHP وRuby عبر OSV. تُرسل أسماء الحزم وإصداراتها فقط، دون الحزم الخاصة. ينطبق على كل المشاريع.", "Check Python, Go, Rust, Java, .NET, PHP and Ruby packages with OSV. Only package names and versions are sent, without private packages. Applies to all projects.")}</span>
        </label>
      )}
      <p className="muted small-text">{tx("لمتابعة الثغرات الجديدة يومياً، أضف من المهام قاعدة «ثغرة جديدة في حزم المشروع».", "To follow new vulnerabilities daily, add the “New vulnerability in the project's packages” rule from Tasks.")}</p>
      <p className="muted small-text">{tx("يقلل هذا الفحص الخطر، لكنه لا يثبت أن المشروع خالٍ من الثغرات. فحص الكود بالأنماط، وقد يخطئ أو يفوته شيء.", "This scan lowers the risk, but it doesn't prove the project has no vulnerabilities. The code check matches patterns, so it can be wrong or miss something.")}</p>
    </div>
  );
}
