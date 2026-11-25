import { useEffect, useId, useRef, useState } from "react";
import {
  COMMAND_ACTION_LABEL,
  COMMAND_BAR_MAX_TEXT,
  COMMAND_BAR_MODELS,
  commandActionSummary,
  type BrainDoc,
  type ClientCommand,
  type CommandAction,
  type CommandBarEvent,
  type CommandContextProject,
} from "@seework/shared";
import { actionCommands, appendDoc, loadRecent, pushRecent, routeOf, saveRecent, withChoice } from "../commandBarModel";
import type { PageId, Route } from "../nav";
import { useDismiss } from "./dismiss";
import { VxIcon } from "./shellIcons";
import { EngineLogo } from "../engineLogos";

/** حدث Ctrl+J من AppShell */
export const FOCUS_EVENT = "seework:command-bar";

export interface CommandBarProps {
  connected: boolean;
  page: PageId;
  results: Record<string, CommandBarEvent>;
  model: string;
  send: (cmd: ClientCommand) => boolean;
  fetchBrain: (path?: string) => Promise<{ global: BrainDoc[]; project: BrainDoc[] }>;
  onNavigate: (r: Route) => void;
}

type CardStatus = { state: "idle" | "editing" | "busy" | "executed" | "cancelled"; error?: string };

const newReqId = () => `cb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const ENGINE_LABEL: Record<string, string> = { "claude-code": "Claude", codex: "Codex" };

/** شريط الأوامر في الشريط العلوي: ✦ + حقل + إرسال؛ النتيجة في نافذة تحته */
export function CommandBar(props: CommandBarProps) {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  /** الجوال: الحقل في لوح بعرض الشاشة */
  const [sheet, setSheet] = useState(false);
  const [reqId, setReqId] = useState<string | null>(null);
  const [asked, setAsked] = useState("");
  const [recent, setRecent] = useState<string[]>(() => loadRecent());
  const [cards, setCards] = useState<Record<string, CommandAction>>({});
  const [status, setStatus] = useState<Record<string, CardStatus>>({});
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const navigated = useRef(new Set<string>());
  const [modelOpen, setModelOpen] = useState(false);
  const modelRef = useRef<HTMLDivElement>(null);
  const popId = useId().replace(/:/g, "");
  const result = reqId ? props.results[reqId] : undefined;
  const running = !result || result.state === "running";

  const close = () => {
    setOpen(false);
    setSheet(false);
  };
  useDismiss(open || sheet, close, [root]);
  useDismiss(modelOpen, () => setModelOpen(false), [modelRef]);
  const modelLabel = COMMAND_BAR_MODELS.find((m) => m.id === props.model)?.label ?? props.model;
  const pickModel = (id: string) => {
    setModelOpen(false);
    if (id !== props.model) props.send({ type: "settings-set", key: "commandBar.model", value: id });
  };

  // Ctrl+J: يركّز الحقل (في الجوال يفتح اللوح)
  useEffect(() => {
    const onFocus = () => {
      if (typeof window.matchMedia === "function" && window.matchMedia("(max-width: 700px)").matches) setSheet(true);
      setOpen(true);
      requestAnimationFrame(() => input.current?.focus());
    };
    window.addEventListener(FOCUS_EVENT, onFocus);
    return () => window.removeEventListener(FOCUS_EVENT, onFocus);
  }, []);

  // البطاقات الجديدة تدخل للتعديل؛ وopen_page يفتح الصفحة مرة واحدة
  useEffect(() => {
    if (!result || result.state === "running") return;
    if (result.actions?.length) setCards((c) => ({ ...c, ...Object.fromEntries(result.actions!.filter((a) => !c[a.id]).map((a) => [a.id, a])) }));
    if (result.navigate && !navigated.current.has(result.reqId)) {
      navigated.current.add(result.reqId);
      props.onNavigate(routeOf(result.navigate));
    }
  }, [result]); // eslint-disable-line react-hooks/exhaustive-deps

  const ask = (raw: string) => {
    const t = raw.trim().slice(0, COMMAND_BAR_MAX_TEXT);
    if (!t) return;
    const id = newReqId();
    if (!props.send({ type: "command-bar-ask", reqId: id, text: t, page: props.page })) return;
    if (reqId && running) props.send({ type: "command-bar-cancel", reqId });
    setReqId(id);
    setAsked(t);
    setText("");
    setOpen(true);
    const next = pushRecent(recent, t);
    setRecent(next);
    saveRecent(next);
  };

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      ask(text);
    }
  };

  const setCard = (a: CommandAction) => setCards((c) => ({ ...c, [a.id]: a }));
  const setState = (id: string, s: CardStatus) => setStatus((m) => ({ ...m, [id]: s }));

  /** «تنفيذ»: البطاقة كما هي الحين → أوامر التطبيق الموجودة */
  const execute = async (a: CommandAction, projects: CommandContextProject[]) => {
    const x = actionCommands(a, projects);
    if ("error" in x) return setState(a.id, { state: status[a.id]?.state === "editing" ? "editing" : "idle", error: x.error });
    setState(a.id, { state: "busy" });
    try {
      if ("commands" in x) {
        for (const c of x.commands) if (!props.send(c)) throw new Error("غير متصل بالخادم.");
      } else {
        const b = await props.fetchBrain(x.brain.path);
        const docs = appendDoc(x.brain.scope === "global" ? b.global : b.project, x.brain, crypto.randomUUID());
        if (!props.send({ type: "brain-save", scope: x.brain.scope, ...(x.brain.path ? { path: x.brain.path } : {}), docs })) throw new Error("غير متصل بالخادم.");
      }
      props.send({ type: "command-bar-outcome", reqId: reqId ?? "", outcome: "executed", action: a });
      setState(a.id, { state: "executed" });
    } catch (err) {
      setState(a.id, { state: "idle", error: (err as Error).message });
    }
  };
  const cancel = (a: CommandAction) => {
    props.send({ type: "command-bar-outcome", reqId: reqId ?? "", outcome: "cancelled", action: a });
    setState(a.id, { state: "cancelled" });
  };

  const showPanel = open && (!!reqId || recent.length > 0);
  const rows = Math.min(4, text.split("\n").length);

  // عرض القرص المفتوح = المسافة بين شريط الأوامر والتنقّل (بحد أقصى 480px)، فالتنقّل ما يتغطى ولا يتحرك
  const fitWidth = () => {
    const el = root.current;
    const nav = document.querySelector(".vx-topbar .vx-top-nav");
    if (!el || !nav) return;
    const me = el.getBoundingClientRect();
    const n = nav.getBoundingClientRect();
    const rtl = getComputedStyle(el).direction === "rtl";
    const room = (rtl ? n.left - me.left : me.right - n.right) - 12;
    el.style.setProperty("--vx-cmd-w", `${Math.round(Math.max(me.width, Math.min(480, room)))}px`);
  };

  return (
    <div ref={root} className="vx-cmd" data-open={showPanel ? "true" : "false"} data-sheet={sheet ? "true" : "false"}>
      <button type="button" className="vx-icon-button vx-cmd-trigger" aria-label="اطلب من SeeWork" aria-keyshortcuts="Control+J" aria-expanded={sheet} onClick={() => (setSheet(true), setOpen(true), requestAnimationFrame(() => input.current?.focus()))}>
        <VxIcon name="spark" />
      </button>
      <form
        className="vx-cmd-pill"
        data-text={text.trim() ? "true" : "false"}
        data-menu={modelOpen ? "true" : "false"}
        onSubmit={(e) => {
          e.preventDefault();
          ask(text);
        }}
      >
        <VxIcon name="spark" className="vx-cmd-spark" />
        <textarea
          ref={input}
          className="vx-cmd-input"
          rows={rows}
          dir="auto"
          value={text}
          maxLength={COMMAND_BAR_MAX_TEXT}
          aria-label="اطلب من SeeWork"
          aria-keyshortcuts="Control+J"
          aria-controls={showPanel ? popId : undefined}
          aria-expanded={showPanel}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          onFocus={() => (fitWidth(), setOpen(true))}
        />
        <div ref={modelRef} className="vx-cmd-modelwrap">
          <button type="button" className="vx-cmd-model-pill" aria-haspopup="listbox" aria-expanded={modelOpen} aria-label={`النموذج: ${modelLabel}`} onClick={() => setModelOpen((v) => !v)}>
            <EngineLogo engine="claude-code" size={14} />
            <span dir="ltr">{modelLabel}</span>
            <VxIcon name="chevron" className="vx-cmd-chev" />
          </button>
          {modelOpen && (
            <ul className="vx-cmd-model-menu" role="listbox" aria-label="النموذج">
              {COMMAND_BAR_MODELS.map((m) => (
                <li key={m.id} role="option" aria-selected={m.id === props.model}>
                  <button type="button" onClick={() => pickModel(m.id)}>
                    <EngineLogo engine="claude-code" size={14} />
                    <span dir="ltr">{m.label}</span>
                    {m.id === props.model && <VxIcon name="check" className="vx-cmd-tick" />}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <button type="submit" className="vx-cmd-send" aria-label="إرسال" disabled={!text.trim() || !props.connected}>
          <VxIcon name="arrowUp" />
        </button>
      </form>
      {showPanel && (
        <div id={popId} className="notif-pop vx-cmd-pop" role="dialog" aria-label="SeeWork">
          {!text.trim() && !reqId && <Recent items={recent} onPick={ask} />}
          {reqId && (
            <div className="vx-cmd-body" aria-live="polite">
              <p className="vx-cmd-asked" dir="auto">
                {asked}
              </p>
              {running && (
                <div className="vx-cmd-thinking">
                  <span>يفكّر…</span>
                  <button type="button" className="vx-cmd-link" onClick={() => props.send({ type: "command-bar-cancel", reqId })}>
                    إيقاف
                  </button>
                </div>
              )}
              {result?.state === "not-signed-in" && (
                <p className="vx-cmd-error">
                  {result.error}{" "}
                  <a
                    href="#/settings"
                    className="vx-cmd-link"
                    onClick={(e) => {
                      e.preventDefault();
                      close();
                      props.onNavigate({ page: "settings" });
                    }}
                  >
                    افتح الإعدادات
                  </a>
                </p>
              )}
              {(result?.state === "error" || result?.state === "timeout") && <p className="vx-cmd-error">{result.error}</p>}
              {result?.state === "cancelled" && <p className="vx-cmd-muted">أُوقف الطلب.</p>}
              {result?.state === "done" && result.reply && (
                <p className="vx-cmd-reply" dir="auto">
                  {result.reply}
                </p>
              )}
              {result?.choices && (
                <div className="vx-cmd-choices" role="group" aria-label={result.choices.question}>
                  {result.choices.options.map((o) => (
                    <button key={o.value} type="button" className="vx-cmd-chip" onClick={() => ask(withChoice(asked, o.value))}>
                      {o.label}
                    </button>
                  ))}
                </div>
              )}
              {result?.actions?.map((a) => (
                <ActionCard
                  key={a.id}
                  action={cards[a.id] ?? a}
                  projects={result.projects ?? []}
                  status={status[a.id] ?? { state: "idle" }}
                  onChange={setCard}
                  onEdit={() => setState(a.id, { state: status[a.id]?.state === "editing" ? "idle" : "editing" })}
                  onExecute={() => void execute(cards[a.id] ?? a, result.projects ?? [])}
                  onCancel={() => cancel(cards[a.id] ?? a)}
                />
              ))}
            </div>
          )}
          <div className="vx-cmd-foot">
            {reqId && (
              <button type="button" className="vx-cmd-link" onClick={() => (setReqId(null), input.current?.focus())}>
                طلب جديد
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Recent(props: { items: string[]; onPick: (t: string) => void }) {
  if (!props.items.length) return null;
  return (
    <div className="vx-cmd-recent">
      <h4>آخر الأوامر</h4>
      <ul>
        {props.items.map((t) => (
          <li key={t}>
            <button type="button" dir="auto" onClick={() => props.onPick(t)}>
              {t}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** بطاقة إجراء مقترح: كل الحقول ظاهرة، و«تعديل» يحوّلها لحقول قابلة للتعديل */
export function ActionCard(props: {
  action: CommandAction;
  projects: CommandContextProject[];
  status: CardStatus;
  onChange: (a: CommandAction) => void;
  onEdit: () => void;
  onExecute: () => void;
  onCancel: () => void;
}) {
  const a = props.action;
  const s = props.status;
  const editing = s.state === "editing";
  const done = s.state === "executed" || s.state === "cancelled";
  const set = (patch: Partial<CommandAction>) => props.onChange({ ...a, ...patch } as CommandAction);
  const proj = "project" in a ? props.projects.find((p) => p.key === a.project) : undefined;
  const projectField =
    "project" in a && (a.kind !== "add_brain_doc" || a.scope === "project") ? (
      <Field label="المشروع" value={proj?.name ?? "—"} editing={editing && (a.kind === "create_task" || a.kind === "start_session" || a.kind === "add_brain_doc")}>
        <select value={a.project ?? ""} onChange={(e) => set({ project: e.target.value })}>
          {props.projects.map((p) => (
            <option key={p.key} value={p.key}>
              {p.name}
            </option>
          ))}
        </select>
      </Field>
    ) : null;
  const engineField = (a.kind === "create_task" || a.kind === "start_session") && (
    <Field label="المحرّك" value={ENGINE_LABEL[a.engine] ?? a.engine} editing={editing}>
      <select value={a.engine} onChange={(e) => set({ engine: e.target.value as "claude-code" })}>
        <option value="claude-code">Claude</option>
        <option value="codex">Codex</option>
      </select>
    </Field>
  );
  return (
    <section className="vx-cmd-card" data-kind={a.kind} data-state={s.state} aria-label={commandActionSummary(a)}>
      <header>
        <strong>{COMMAND_ACTION_LABEL[a.kind]}</strong>
        {s.state === "executed" && <span className="vx-cmd-tag ok">نُفّذ</span>}
        {s.state === "cancelled" && <span className="vx-cmd-tag">أُلغي</span>}
      </header>
      <dl>
        {projectField}
        {a.kind === "create_task" && (
          <>
            <Field label="العنوان" value={a.title} editing={editing}>
              <input value={a.title} dir="auto" onChange={(e) => set({ title: e.target.value })} />
            </Field>
            <Field label="الوصف" value={a.description || "—"} editing={editing}>
              <textarea rows={3} dir="auto" value={a.description} onChange={(e) => set({ description: e.target.value })} />
            </Field>
            <Field label="معايير القبول" value={a.acceptanceCriteria.length ? a.acceptanceCriteria.map((c) => `• ${c}`).join("\n") : "—"} editing={editing}>
              <textarea rows={3} dir="auto" value={a.acceptanceCriteria.join("\n")} placeholder="معيار في كل سطر" onChange={(e) => set({ acceptanceCriteria: e.target.value.split("\n") })} />
            </Field>
            {engineField}
            <Field label="القائمة" value={a.list || "—"} editing={editing}>
              <input value={a.list} dir="auto" list={`vx-cmd-lists-${a.id}`} onChange={(e) => set({ list: e.target.value })} />
              <datalist id={`vx-cmd-lists-${a.id}`}>
                {proj?.lists.map((l) => <option key={l.id} value={l.name} />)}
              </datalist>
            </Field>
            <Field label="تعتمد على" value={a.dependsOn.length ? `${a.dependsOn.length} مهمة` : "—"} editing={false} />
          </>
        )}
        {a.kind === "run_task" && <Field label="المهمة" value={a.title} editing={false} />}
        {a.kind === "run_list" && (
          <>
            <Field label="القائمة" value={a.list} editing={false} />
            <Field label="المهام الجديدة" value={String(a.taskIds.length)} editing={false} />
          </>
        )}
        {a.kind === "start_session" && (
          <>
            {engineField}
            <Field label="العزل" value={a.mode === "direct" ? "مباشرة في المجلد" : "نسخة مستقلة"} editing={editing}>
              <select value={a.mode} onChange={(e) => set({ mode: e.target.value as "worktree" })}>
                <option value="worktree">نسخة مستقلة</option>
                <option value="direct">مباشرة في المجلد</option>
              </select>
            </Field>
            <Field label="الرسالة الأولى" value={a.prompt} editing={editing}>
              <textarea rows={3} dir="auto" value={a.prompt} onChange={(e) => set({ prompt: e.target.value })} />
            </Field>
          </>
        )}
        {a.kind === "add_brain_doc" && (
          <>
            <Field label="النطاق" value={a.scope === "global" ? "عامة" : "المشروع"} editing={editing}>
              <select value={a.scope} onChange={(e) => set(e.target.value === "global" ? { scope: "global" } : { scope: "project", project: a.project ?? props.projects[0]?.key })}>
                <option value="global">عامة</option>
                <option value="project">المشروع</option>
              </select>
            </Field>
            <Field label="العنوان" value={a.title} editing={editing}>
              <input value={a.title} dir="auto" onChange={(e) => set({ title: e.target.value })} />
            </Field>
            <Field label="المحتوى" value={a.content || "—"} editing={editing}>
              <textarea rows={4} dir="auto" value={a.content} onChange={(e) => set({ content: e.target.value })} />
            </Field>
          </>
        )}
      </dl>
      {s.error && (
        <p className="vx-cmd-error" role="alert">
          {s.error}
        </p>
      )}
      {!done && (
        <div className="vx-cmd-actions">
          <button type="button" className="vx-cmd-btn primary" disabled={s.state === "busy"} onClick={props.onExecute}>
            تنفيذ
          </button>
          <button type="button" className="vx-cmd-btn" aria-pressed={editing} disabled={s.state === "busy"} onClick={props.onEdit}>
            {editing ? "تم" : "تعديل"}
          </button>
          <button type="button" className="vx-cmd-btn" disabled={s.state === "busy"} onClick={props.onCancel}>
            إلغاء
          </button>
        </div>
      )}
    </section>
  );
}

function Field(props: { label: string; value: string; editing: boolean; children?: React.ReactNode }) {
  return (
    <div className="vx-cmd-field">
      <dt>{props.label}</dt>
      <dd dir="auto">{props.editing && props.children ? props.children : props.value}</dd>
    </div>
  );
}
