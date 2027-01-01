import { useEffect, useState } from "react";
import { AUTOMATION_EVENTS, AUTOMATION_PER_DAY, DEFAULT_MODEL, ENGINES, type AutomationEvent, type AutomationRule, type ClientCommand, type Engine } from "@seework/shared";
import { composerText as tx, isEnglish, serverText } from "../composerLocale";
import { isRemoteMode } from "../deviceAuth";
import { EngineIcon } from "../icons";
import { Modal } from "../Modal";
import { EXTERNAL_REL, externalHref } from "../safeUrl";
import { relTime } from "../sidebarModel";
import { LimitFields, limitsText, limitsToDraft, parseLimitsDraft } from "./limits";

export interface AutomationsInfo {
  dir: string;
  rules: AutomationRule[];
  error?: string;
  at: number;
}
export interface AutomationProject {
  key: string;
  name: string;
  sessionId: string;
  info?: AutomationsInfo;
}

const EVENTS: Record<AutomationEvent, { title: () => string; does: () => string }> = {
  pr: { title: () => tx("طلب دمج جديد", "New pull request"), does: () => tx("يراجعه الوكيل ويكتب ملاحظاته في محادثته.", "The agent reviews it and writes its notes in its chat.") },
  deps: { title: () => tx("تحديث اعتماديات", "Dependency update"), does: () => tx("عندما يفتح Dependabot أو Renovate طلب دمج، يفحصه الوكيل ويقول هل هو آمن.", "When Dependabot or Renovate opens a pull request, the agent checks it and says whether it's safe.") },
  ci: { title: () => tx("فشل CI على الفرع الأساسي", "CI failure on the default branch"), does: () => tx("يقرأ الوكيل سجل الفشل ويصلحه في نسخته، وأنت من يدمج.", "The agent reads the failure log and fixes it in its own copy, and you do the merging.") },
  vuln: { title: () => tx("ثغرة جديدة في حزم المشروع", "New vulnerability in the project's packages"), does: () => tx("يفحص SeeWork الحزم كل يوم. يسجّل أول فحص الثغرات الموجودة فقط، وعند ظهور ثغرة جديدة يحدّث الوكيل الحزمة في نسخته، وأنت من يدمج.", "SeeWork checks the packages every day. The first check only notes what's already there. When a new one appears, the agent updates the package in its own copy, and you do the merging.") },
};
export const eventTitle = (e: AutomationEvent) => EVENTS[e].title();
const engineLabel = (engine: string) => ENGINES.find((e) => e.id === engine)?.label ?? engine;

/** سطر آخر نتيجة. bad = يحتاج انتباه المستخدم */
export function lastText(r: Pick<AutomationRule, "last" | "perDay">): { text: string; bad: boolean } | null {
  const { last } = r;
  if (!last) return null;
  switch (last.result) {
    case "started": return { text: tx("بدأت مهمة", "Started a task"), bad: false };
    case "failed": return { text: tx(`لم تبدأ: ${serverText(last.message ?? "")}`, `Didn't start: ${serverText(last.message ?? "")}`), bad: true };
    case "waiting": return { text: tx("تنتظر: الإصلاح السابق لم ينتهِ أو لم يُدمج", "Waiting: the earlier fix isn't finished or merged"), bad: true };
    case "behind": return { text: tx("تنتظر: مجلد المشروع متأخر عن GitHub. شغّل git pull", "Waiting: the project folder is behind GitHub. Run git pull"), bad: true };
    case "limit": return { text: tx(`وصلت حد اليوم (${r.perDay})، وتكمل غداً`, `Reached today's limit (${r.perDay}), continues tomorrow`), bad: true };
  }
}

/** قواعد الأحداث فوق لوحة المهام: تنعرض لو فيه قاعدة أو المستخدم يضيف وحدة */
export function AutomationsPanel(props: {
  projects: AutomationProject[];
  engines: Engine[];
  modelFor?: ((engine: Engine) => string | undefined) | undefined;
  creating: boolean;
  off: boolean;
  send: (cmd: ClientCommand) => boolean | void;
  onOpenSession: (id: string) => void;
  onCloseForm: () => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const rows = props.projects.flatMap((p) => (p.info?.rules ?? []).map((r) => ({ r, p })));
  const edited = rows.find((x) => x.r.id === editing);
  const errors = props.creating || edited ? [] : props.projects.flatMap((p) => (p.info?.error ? [serverText(p.info.error)] : []));
  const form = (projects: AutomationProject[], close: () => void, rule?: AutomationRule) => (
    <Modal title={rule ? tx("تعديل القاعدة", "Edit rule") : tx("قاعدة جديدة", "New rule")} className="form-modal" onClose={close}>
      <AutomationForm key={rule?.id ?? "new"} projects={projects} {...(rule ? { rule } : {})} engines={props.engines} modelFor={props.modelFor} off={props.off} send={props.send} onClose={close} />
    </Modal>
  );
  return (
    <>
      {props.creating && form(props.projects, props.onCloseForm)}
      {edited && form([edited.p], () => setEditing(null), edited.r)}
      {(rows.length > 0 || errors.length > 0) && (
        <section aria-label={tx("قواعد الأحداث", "Event rules")} className="auto-rules">
          <h2>{tx("عند حدث", "When something happens")}</h2>
          {errors.map((e) => <p key={e} role="alert" className="form-error">{e}</p>)}
          <ul>
            {rows.map(({ r, p }) => {
              const last = lastText(r);
              const { last: _l, createdAt: _c, error: _e, limits, paused, ...rest } = r; // السقف ما ينرسل مع الإيقاف: الخادم يخليه مثل ما هو
              const limit = limitsText(limits);
              return (
                <li key={r.id} className={paused ? "paused" : ""}>
                  <div className="auto-main">
                    <strong>{eventTitle(r.event)}</strong>
                    <span className="muted small-text auto-meta">
                      <span><EngineIcon engine={r.engine} size={12} /> <bdi>{engineLabel(r.engine)}</bdi></span>
                      <bdi>{p.name}</bdi>
                      <span>{tx(`حتى ${r.perDay} في اليوم`, `Up to ${r.perDay} a day`)}</span>
                      {limit && <span>{limit}</span>}
                      {paused && <span>{tx("موقوفة", "Paused")}</span>}
                    </span>
                    {last && (
                      <span className={`small-text ${last.bad ? "auto-warn" : "muted"}`}>
                        {last.text} · {relTime(r.last!.at)}
                        {externalHref(r.last!.source?.url ?? "") && <> · <a href={externalHref(r.last!.source!.url)} target="_blank" rel={EXTERNAL_REL}><bdi>{r.last!.source!.text}</bdi></a></>}
                        {r.last!.sessionId && <> · <button type="button" className="auto-link" onClick={() => props.onOpenSession(r.last!.sessionId!)}>{tx("افتح المحادثة", "Open the chat")}</button></>}
                      </span>
                    )}
                    {r.error && !paused && <span className="small-text auto-warn" role="status">{serverText(r.error)}</span>}
                  </div>
                  <div className="auto-tools">
                    <button type="button" className="btn small" disabled={props.off} onClick={() => props.send({ type: "run-automation", sessionId: p.sessionId, id: r.id })}>{tx("شغّلها الآن", "Run now")}</button>
                    <button type="button" className="btn small" disabled={props.off} onClick={() => setEditing(r.id)}>{tx("تعديل", "Edit")}</button>
                    <button type="button" className="btn small" disabled={props.off} onClick={() => props.send({ type: "save-automation", sessionId: p.sessionId, rule: { ...rest, ...(paused ? {} : { paused: true as const }) } })}>{paused ? tx("تشغيل", "Resume") : tx("إيقاف", "Pause")}</button>
                    <button type="button" className="btn small danger" disabled={props.off} onClick={() => props.send({ type: "delete-automation", sessionId: p.sessionId, id: r.id })}>{tx("حذف", "Delete")}</button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}

export function AutomationForm(props: {
  projects: AutomationProject[];
  rule?: AutomationRule;
  engines: Engine[];
  modelFor?: ((engine: Engine) => string | undefined) | undefined;
  off: boolean;
  send: (cmd: ClientCommand) => boolean | void;
  onClose: () => void;
}) {
  const old = props.rule;
  const [project, setProject] = useState(props.projects[0]?.key ?? "");
  const [event, setEvent] = useState<AutomationEvent>(old?.event ?? "ci");
  const [detail, setDetail] = useState(old?.detail ?? "");
  // محرّك القاعدة يبقى في القائمة حتى لو مو جاهز الحين
  const engines = old && !props.engines.includes(old.engine) ? [old.engine, ...props.engines] : props.engines;
  const [engine, setEngine] = useState<Engine | "">(old?.engine ?? engines[0] ?? "");
  const [perDay, setPerDay] = useState(String(old?.perDay ?? AUTOMATION_PER_DAY.usual));
  const [forks, setForks] = useState(old?.forks === true);
  // من الجوال ما يتغيّر السقف، فما ينعرض ولا ينرسل
  const remote = isRemoteMode();
  const [draft, setDraft] = useState(() => limitsToDraft(old?.limits));
  const [asked, setAsked] = useState<number | null>(null);
  const limits = parseLimitsDraft(draft);
  const target = props.projects.find((p) => p.key === project);
  const count = Number(perDay);
  const ready = !!target && !!engine && !!limits && Number.isInteger(count) && count >= AUTOMATION_PER_DAY.min && count <= AUTOMATION_PER_DAY.max;
  const answer = asked !== null && target?.info && target.info.at >= asked ? target.info : null;
  useEffect(() => {
    if (answer && !answer.error) props.onClose();
  }, [answer]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = () => {
    if (!ready || !target || !engine) return;
    const model = old && old.engine === engine ? old.model : props.modelFor?.(engine);
    const d = detail.trim();
    const sent = props.send({ type: "save-automation", sessionId: target.sessionId, rule: {
      ...(old ? { id: old.id } : {}), event, ...(d ? { detail: d } : {}), engine, ...(model && model !== DEFAULT_MODEL ? { model } : {}),
      approvalMode: "partial", lang: isEnglish() ? "en" : "ar", perDay: count, ...(forks && event === "pr" ? { forks: true as const } : {}), ...(!remote && limits ? { limits } : {}), ...(old?.paused ? { paused: true as const } : {}),
    } });
    if (sent !== false) setAsked(Date.now());
  };
  return (
    <form className="modal-body team-body auto-form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      {props.projects.length > 1 && (
        <label className="stack">
          <span>{tx("المشروع", "Project")}</span>
          <select className="input" value={project} onChange={(e) => setProject(e.target.value)}>{props.projects.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}</select>
        </label>
      )}
      <label className="stack">
        <span>{tx("الحدث", "Event")}</span>
        <select className="input" data-autofocus="" value={event} onChange={(e) => setEvent(e.target.value as AutomationEvent)}>{AUTOMATION_EVENTS.map((e) => <option key={e} value={e}>{eventTitle(e)}</option>)}</select>
        <span className="muted small-text">{EVENTS[event].does()}</span>
      </label>
      <label className="stack">
        <span>{tx("تعليمات إضافية (اختياري)", "Extra instructions (optional)")}</span>
        <textarea className="input" rows={3} maxLength={2000} dir={detail ? "auto" : undefined} value={detail} onChange={(e) => setDetail(e.target.value)} />
      </label>
      <div className="auto-pair">
        <label className="stack">
          <span>{tx("الوكيل", "Agent")}</span>
          <select className="input" value={engine} onChange={(e) => setEngine(e.target.value as Engine)}>{engines.map((e) => <option key={e} value={e}>{engineLabel(e)}</option>)}</select>
        </label>
        <label className="stack">
          <span>{tx("أقصى عدد في اليوم", "Most per day")}</span>
          <input className="input" type="number" min={AUTOMATION_PER_DAY.min} max={AUTOMATION_PER_DAY.max} value={perDay} onChange={(e) => setPerDay(e.target.value)} />
        </label>
        {!remote && <LimitFields draft={draft} onChange={setDraft} label="stack" input="input" />}
      </div>
      {event === "pr" && (
        <label className="check-row">
          <input type="checkbox" checked={forks} onChange={(e) => setForks(e.target.checked)} />
          {tx("راجع أيضاً طلبات من خارج المستودع (forks)", "Also review pull requests from forks")}
        </label>
      )}
      <p className="muted small-text">{engines.length ? tx("يعمل عندما يكون SeeWork مفتوحاً. لا يرفع الوكيل ولا يدمج ولا يعلّق على GitHub.", "Works while SeeWork is open. The agent doesn't push, merge or comment on GitHub.") : tx("لا يوجد محرّك جاهز. جهّز واحداً من الإعدادات.", "No engine is ready. Set one up in Settings.")}</p>
      {answer?.error && <p className="form-error" role="alert">{serverText(answer.error)}</p>}
      <div className="modal-actions">
        <button type="submit" className="btn primary" disabled={props.off || !ready}>{old ? tx("حفظ التعديل", "Save changes") : tx("إضافة", "Add")}</button>
        <button type="button" className="btn" onClick={props.onClose}>{tx("إلغاء", "Cancel")}</button>
      </div>
    </form>
  );
}
