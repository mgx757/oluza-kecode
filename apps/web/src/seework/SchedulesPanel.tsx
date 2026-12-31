import { useId, useState } from "react";
import { DEFAULT_MODEL, ENGINES, type ClientCommand, type Engine, type TaskSchedule } from "@seework/shared";
import { isEnglish, serverText } from "../composerLocale";
import { EngineIcon } from "../icons";
import type { SchedulesInfo } from "../useServer";
import { Modal } from "../Modal";
import { Ms } from "./Ms";
import { isRemoteMode } from "../deviceAuth";
import { LimitFields, limitsText, limitsToDraft, parseLimitsDraft } from "./limits";
import { L } from "./strings";

const TS = "text-light-on-surface dark:text-dark-on-surface";
const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const BOX = "rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low";
const FIELD = `w-full min-w-0 h-8 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface px-gutter-xs font-label text-label-md ${TS}`;
const TOOL = `inline-flex size-8 shrink-0 items-center justify-center rounded ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high disabled:opacity-40`;
const chip = (on: boolean) => `h-8 min-w-10 rounded px-gutter-sm font-label text-label-sm ${on ? "bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary" : `border border-light-outline-variant dark:border-dark-outline-variant ${TV}`}`;
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const KEEP_CHOICES = [5, 10, 30];

export interface ScheduleProject {
  key: string;
  name: string;
  sessionId: string;
  /** لوحة «عام» */
  general?: true;
  info?: SchedulesInfo;
}

const locale = () => (isEnglish() ? "en" : "ar-u-nu-latn");
/** اسم يوم الأسبوع (0 = الأحد): 2023-01-01 كان أحد */
const dayName = (d: number, style: "short" | "long") => new Intl.DateTimeFormat(locale(), { weekday: style }).format(new Date(2023, 0, 1 + d));
const when = (at: number) => new Intl.DateTimeFormat(locale(), { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);

const daysText = (days: number[]) => (days.length === 7 ? L.everyDay : days.map((d) => dayName(d, "short")).join(L.listComma));

/** «كل يوم» أو الأيام أو تاريخ المرة الوحدة */
export const repeatText = (s: Pick<TaskSchedule, "days" | "date">) => (s.date ? new Intl.DateTimeFormat(locale(), { weekday: "short", day: "numeric", month: "short" }).format(new Date(`${s.date}T00:00`)) : daysText(s.days));

/** سطر نتيجة آخر موعد؛ أحمر للفشل، وبرتقالي للي ما اشتغل */
export function lastRunText(s: TaskSchedule): { text: string; tone: string } | null {
  if (!s.last) return null;
  const at = when(s.last.at);
  if (s.last.result === "failed") return { text: L.scheduleFailed(at, serverText(s.last.message ?? "")), tone: "text-error" };
  if (s.last.result === "skipped") return { text: L.scheduleSkipped(at), tone: "text-warning" };
  if (s.last.result === "missed") return { text: L.scheduleMissed(at), tone: "text-warning" };
  if (s.last.result === "reminded") return { text: L.reminderShown(at), tone: TV };
  return { text: `${L.scheduleStarted(at)}${s.last.cleaned ? ` · ${L.scheduleCleaned(s.last.cleaned)}` : ""}`, tone: TV };
}

/** المهام المجدولة فوق اللوحة: تنعرض لو فيه جدولة أو المستخدم يضيف وحدة */
export function SchedulesPanel(props: {
  projects: ScheduleProject[];
  engines: Engine[];
  modelFor?: (engine: Engine) => string | undefined;
  creating: boolean;
  off: boolean;
  send: (cmd: ClientCommand) => boolean | void;
  onOpenSession: (id: string) => void;
  onCloseForm: () => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const rows = props.projects.flatMap((p) => (p.info?.schedules ?? []).map((s) => ({ s, p })));
  const errors = props.projects.flatMap((p) => (p.info?.error ? [serverText(p.info.error)] : []));
  const edited = rows.find((r) => r.s.id === editing);
  const forms = (
    <>
      {props.creating && (
        <Modal title={L.newSchedule} className="form-modal" onClose={props.onCloseForm}>
          <ScheduleForm projects={props.projects} engines={props.engines} {...(props.modelFor ? { modelFor: props.modelFor } : {})} send={props.send} onClose={props.onCloseForm} />
        </Modal>
      )}
      {edited && (
        <Modal title={L.editScheduleFor(edited.s.title)} className="form-modal" onClose={() => setEditing(null)}>
          <ScheduleForm key={edited.s.id} schedule={edited.s} projects={[edited.p]} engines={props.engines} send={props.send} onClose={() => setEditing(null)} />
        </Modal>
      )}
    </>
  );
  // النوافذ في مكان ثابت برا القسم: أول جدولة توصل من جهاز ثاني ما تمسح اللي ينكتب
  const list = (rows.length > 0 || errors.length > 0) && (
    <section aria-label={L.schedules} className="space-y-gutter-sm">
      <h2 className={`font-title text-title-md ${TS}`}>{L.schedules}</h2>
      {errors.map((e) => <p key={e} role="alert" className="font-body text-body-sm text-error">{e}</p>)}
      {rows.map(({ s, p }) => {
        const last = lastRunText(s);
        const open = s.last?.sessionId;
        const { next: _next, last: _last, createdAt: _createdAt, limits, paused, ...rest } = s; // السقف ما ينرسل مع الإيقاف: الخادم يخليه مثل ما هو
        const limit = limitsText(limits);
        return (
          <article key={s.id} className={`${BOX} flex flex-wrap items-center justify-between gap-gutter-sm p-gutter-sm`}>
            <div className="min-w-0 flex-1 basis-56 space-y-1">
              <h3 className={`font-label text-label-md ${s.paused ? TV : TS} [overflow-wrap:anywhere]`}><bdi>{s.title}</bdi></h3>
              <p className={`flex flex-wrap items-center gap-x-gutter-sm gap-y-1 font-label text-label-sm ${TV}`}>
                <span>{repeatText(s)} · <bdi className="tabular-nums">{s.time}</bdi></span>
                {s.remind
                  ? <span className="inline-flex items-center gap-1"><Ms n="notifications" className="text-icon-sm" />{L.scheduleKindRemind}</span>
                  : <span className="inline-flex items-center gap-1"><EngineIcon engine={s.engine} size={12} /><bdi>{ENGINES.find((e) => e.id === s.engine)?.label ?? s.engine}</bdi></span>}
                <bdi>{p.name}</bdi>
                <span>{s.paused ? L.schedulePaused : s.next ? L.scheduleNext(when(s.next)) : ""}</span>
                {limit && <span>{L.limitNote(limit)}</span>}
              </p>
              {last && (
                <p className={`font-label text-label-sm ${last.tone} [overflow-wrap:anywhere]`}>
                  {last.text}
                  {open && <button type="button" onClick={() => props.onOpenSession(open)} className="ms-gutter-xs underline underline-offset-2">{L.openScheduleChat}</button>}
                </p>
              )}
            </div>
            <div className="flex items-center gap-1">
              <button type="button" className={TOOL} disabled={props.off} title={s.remind ? L.remindNow : L.runNow} aria-label={s.remind ? `${L.remindNow}: ${s.title}` : L.runNowFor(s.title)} onClick={() => props.send({ type: "run-schedule", sessionId: p.sessionId, ...(p.general ? { general: true as const } : {}), id: s.id })}><Ms n={s.remind ? "notifications" : "play_arrow"} className="text-icon-md" /></button>
              <button type="button" className={TOOL} disabled={props.off} title={L.editSchedule} aria-label={L.editScheduleFor(s.title)} onClick={() => setEditing(s.id)}><Ms n="edit" className="text-icon-md" /></button>
              <button type="button" className={`${TOOL} w-auto px-gutter-xs font-label text-label-sm`} disabled={props.off} aria-label={paused ? L.resumeScheduleFor(s.title) : L.pauseScheduleFor(s.title)} onClick={() => props.send({ type: "save-schedule", sessionId: p.sessionId, ...(p.general ? { general: true as const } : {}), schedule: { ...rest, ...(paused ? {} : { paused: true }) } })}>{paused ? L.resumeSchedule : L.pauseSchedule}</button>
              <button type="button" className={TOOL} disabled={props.off} title={L.deleteSchedule} aria-label={L.deleteScheduleFor(s.title)} onClick={() => props.send({ type: "delete-schedule", sessionId: p.sessionId, ...(p.general ? { general: true as const } : {}), id: s.id })}><Ms n="delete" className="text-icon-md" /></button>
            </div>
          </article>
        );
      })}
    </section>
  );
  return <>{forms}{list}</>;
}

/** الساعة الجاية كاملة: بداية معقولة للتذكير */
function nextHour(): { time: string; date: string } {
  const d = new Date(Date.now() + 3_600_000);
  return { time: `${String(d.getHours()).padStart(2, "0")}:00`, date: isoDate(d) };
}
const isoDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function ScheduleForm(props: {
  schedule?: TaskSchedule;
  projects: ScheduleProject[];
  engines: Engine[];
  modelFor?: (engine: Engine) => string | undefined;
  send: (cmd: ClientCommand) => boolean | void;
  onClose: () => void;
}) {
  const old = props.schedule;
  const id = useId();
  const [project, setProject] = useState(props.projects[0]?.key ?? "");
  const [title, setTitle] = useState(old?.title ?? "");
  const [detail, setDetail] = useState(old?.detail ?? "");
  const [start] = useState(nextHour);
  const [remind, setRemind] = useState(old ? old.remind === true : true);
  const [once, setOnce] = useState(old ? !!old.date : true);
  const [date, setDate] = useState(old?.date ?? start.date);
  const [time, setTime] = useState(old?.time ?? start.time);
  const [days, setDays] = useState(old?.days.length ? old.days : EVERY_DAY);
  // محرّك الجدولة يبقى في القائمة حتى لو مو جاهز الحين
  const engines = old && !props.engines.includes(old.engine) ? [old.engine, ...props.engines] : props.engines;
  const [engine, setEngine] = useState<Engine | "">(old?.engine ?? engines[0] ?? "")
  // التذكير ما يشغّل محرّك؛ الحقل مطلوب في الجدولة بس
  const runs = engine || (remind ? ENGINES[0]!.id : "");
  const [catchUp, setCatchUp] = useState(old?.catchUp === true);
  // 0 = تبقى كلها
  const [keep, setKeep] = useState(old?.keep ?? 0);
  // من الجوال ما يتغيّر السقف، فما ينعرض ولا ينرسل
  const remote = isRemoteMode();
  const [limitsDraft, setLimitsDraft] = useState(() => limitsToDraft(old?.limits));
  const limits = parseLimitsDraft(limitsDraft);
  const keepChoices = [...new Set([...KEEP_CHOICES, ...(old?.keep ? [old.keep] : [])])].sort((a, b) => a - b);
  const target = props.projects.find((p) => p.key === project);
  const ready = !!title.trim() && !!time && (once ? !!date : days.length > 0) && !!runs && !!target && !!limits;
  const submit = () => {
    if (!ready || !runs || !target) return;
    const model = remind ? undefined : old && old.engine === runs ? old.model : props.modelFor?.(runs);
    const d = detail.trim();
    const sent = props.send({
      type: "save-schedule",
      sessionId: target.sessionId, ...(target.general ? { general: true as const } : {}),
      schedule: {
        ...(old ? { id: old.id } : {}),
        title: title.trim(),
        ...(d ? { detail: d } : {}),
        ...(remind ? { remind: true as const } : {}),
        engine: runs,
        ...(model && model !== DEFAULT_MODEL ? { model } : {}),
        approvalMode: "partial",
        lang: isEnglish() ? "en" : "ar",
        time,
        days: once ? [] : days,
        ...(once ? { date } : {}),
        ...(catchUp || remind ? { catchUp: true } : {}),
        ...(keep && !once && !remind ? { keep } : {}),
        ...(!remote && !remind && limits ? { limits } : {}),
        ...(old?.paused ? { paused: true } : {}),
      },
    });
    if (sent !== false) props.onClose();
  };
  const choice = (name: string, options: [string, boolean, () => void][]) => (
    <div role="group" aria-label={name} className="space-y-1">
      <span className={`block font-label text-label-sm ${TV}`}>{name}</span>
      <div className="flex gap-1">
        {options.map(([text, on, pick]) => <button key={text} type="button" aria-pressed={on} onClick={pick} className={chip(on)}>{text}</button>)}
      </div>
    </div>
  );
  const label = `block space-y-1 font-label text-label-sm ${TV}`;
  return (
    <form
      aria-label={old ? L.editScheduleFor(old.title) : L.newSchedule}
      onSubmit={(e) => { e.preventDefault(); submit(); }}
      className="space-y-gutter-sm"
    >
      <p className={`font-body text-body-sm ${TV}`}>{remind ? L.reminderHint : props.engines.length || old ? L.scheduleHint : L.noReadyEngines}</p>
      <div className="flex flex-wrap gap-gutter-md">
        {!old && choice(L.scheduleKind, [[L.scheduleKindRemind, remind, () => setRemind(true)], [L.scheduleKindAgent, !remind, () => setRemind(false)]])}
        {choice(L.scheduleRepeat, [[L.scheduleOnce, once, () => setOnce(true)], [L.scheduleRepeats, !once, () => setOnce(false)]])}
      </div>
      {props.projects.length > 1 && (
        <label className={label}><span>{L.project}</span>
          <select value={project} onChange={(e) => setProject(e.target.value)} className={FIELD}>{props.projects.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}</select>
        </label>
      )}
      <input data-autofocus="" type="text" dir={title ? "auto" : undefined} aria-label={L.taskTitle} placeholder={remind ? L.reminderTitleHint : L.scheduleTitleHint} maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} className={FIELD} />
      <textarea dir={detail ? "auto" : undefined} aria-label={L.details} placeholder={L.detailsOptional} rows={3} maxLength={2000} value={detail} onChange={(e) => setDetail(e.target.value)} className={`${FIELD} h-auto py-gutter-xs resize-none`} />
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-gutter-sm">
        <label className={label}><span>{L.scheduleTime}</span><input type="time" required value={time} onChange={(e) => setTime(e.target.value)} className={FIELD} /></label>
        {once && <label className={label}><span>{L.scheduleDate}</span><input type="date" required min={isoDate(new Date())} value={date} onChange={(e) => setDate(e.target.value)} className={FIELD} /></label>}
        {!remind && <>
        <label className={label}><span>{L.linkEngine}</span>
          <select value={engine} onChange={(e) => setEngine(e.target.value as Engine)} className={FIELD}>{engines.map((e) => <option key={e} value={e}>{ENGINES.find((x) => x.id === e)?.label ?? e}</option>)}</select>
        </label>
        </>}
      </div>
      {!remind && <p className="m-0 font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{L.startsPartial}</p>}
      {!once && <div role="group" aria-labelledby={`${id}d`} className="space-y-1">
        <span id={`${id}d`} className={`font-label text-label-sm ${TV}`}>{L.scheduleDays}</span>
        <div className="flex flex-wrap gap-1">
          {EVERY_DAY.map((d) => {
            const on = days.includes(d);
            return (
              <button key={d} type="button" aria-pressed={on} aria-label={dayName(d, "long")} onClick={() => setDays(on ? days.filter((x) => x !== d) : [...days, d].sort())}
                className={chip(on)}>
                {dayName(d, "short")}
              </button>
            );
          })}
        </div>
      </div>}
      {!remind && <label className={`flex items-center gap-gutter-xs font-label text-label-sm ${TS}`}>
        <input type="checkbox" checked={catchUp} onChange={(e) => setCatchUp(e.target.checked)} />
        <span>{L.scheduleCatchUp}</span>
      </label>}
      {!remind && !once && <label className={label}><span>{L.scheduleKeep}</span>
        <select value={keep} onChange={(e) => setKeep(Number(e.target.value))} aria-describedby={`${id}k`} className={FIELD}>
          <option value={0}>{L.scheduleKeepAll}</option>
          {keepChoices.map((n) => <option key={n} value={n}>{L.scheduleKeepLast(n)}</option>)}
        </select>
        <span id={`${id}k`} className="block">{L.scheduleKeepHint}</span>
      </label>}
      {!remote && !remind && (
        <fieldset aria-describedby={`${id}l`} className="min-w-0 border-0 p-0 m-0 space-y-1">
          <legend className={`p-0 font-label text-label-sm ${TV}`}>{L.limitTask}</legend>
          <div className="grid grid-cols-2 gap-gutter-sm">
            <LimitFields draft={limitsDraft} onChange={setLimitsDraft} label={label} input={FIELD} />
          </div>
          <p id={`${id}l`} className={`m-0 font-label text-label-sm ${TV}`}>{L.scheduleLimitHint}</p>
        </fieldset>
      )}
      <div className="flex justify-end gap-gutter-xs">
        <button type="button" onClick={props.onClose} className={`h-8 rounded px-gutter-sm font-label text-label-sm ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high`}>{L.cancel}</button>
        <button type="submit" disabled={!ready} className="h-8 rounded bg-light-primary dark:bg-dark-primary px-gutter-md font-label text-label-sm text-light-on-primary dark:text-dark-on-primary hover:opacity-90 disabled:opacity-40">{L.saveSchedule}</button>
      </div>
    </form>
  );
}
