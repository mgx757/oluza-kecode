import { useEffect, useId, useRef, useState } from "react";
import { DEFAULT_MODEL, ENGINES, engineToolName, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, modelLabel, type Attachment, type Engine, type EngineCommand, type ModelChoice } from "@seework/shared";
import { CommandMenu, commandOptionId } from "./CommandMenu";
import { appendInvocation } from "./skillsModel";
import { buildMenu, filterMenu, prioritize, withSkills, menuKeyAction, menuQuery, routeSlash, stepActive, takesArgs, terminalOnlyMessage, type SeeWorkCommandName, type MenuCommand } from "./commands";
import { inTerminal } from "./keys";
import { parseModelCommand, rememberModel } from "./models";
import type { EnginesInfo } from "./useServer";
import { STATE_LABEL } from "./EngineUi";
import { EngineLogo } from "./engineLogos";
import { IconCheck, IconChevron, IconClose, IconFolder, IconPaperclip, IconSend, IconSlash, IconStop, IconTerminal } from "./icons";

const folderName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

const formatSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

interface Pending {
  id: string;
  file: File;
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

/** إغلاق قائمة منسدلة عند الضغط خارجها أو Escape */
function useDismiss(ref: React.RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !inTerminal(e.target)) close();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** قائمة النماذج: الاسم ووصفه، وعلامة على الحالي */
export function ModelMenu(props: { models: ModelChoice[]; current: string; onPick: (m: string) => void }) {
  const known = props.models.some((m) => m.value === props.current);
  // نموذج محفوظ ما هو في القائمة (معرّف كامل مثلاً): يظهر أول القائمة حتى يبان إنه المختار
  const list = known ? props.models : [{ value: props.current, label: modelLabel(props.current, props.models) }, ...props.models];
  return (
    <div className="menu engine-list model-list" role="menu" aria-label="النموذج">
      {list.map((m) => (
        <button key={m.value} type="button" role="menuitemradio" aria-checked={m.value === props.current} className="menu-item" onClick={() => props.onPick(m.value)}>
          <span className="menu-check">{m.value === props.current && <IconCheck />}</span>
          <span className="menu-label">
            {m.label}
            {m.description && <small className="muted model-desc">{m.description}</small>}
          </span>
        </button>
      ))}
      <div className="engine-foot muted small-text">يطبّق من الرسالة الجاية</div>
    </div>
  );
}

/** لوحة المحرّك المختار في قائمة المحرّك: نماذجه (اختيار نموذج محرّك غير الحالي يبدأ فيه جلسة جديدة) */
function EnginePanel(props: { focus: { id: Engine; label: string; models?: boolean }; isCurrent: boolean; ready: boolean; models: ModelChoice[]; current: string; onPickModel: (m: string) => void; onSwitch: () => void }) {
  const f = props.focus;
  // نموذج الجلسة المحفوظ لو ما هو في القائمة يظهر أولها؛ محرّك غير الحالي ما له نموذج مختار
  const list = !props.isCurrent || props.models.some((m) => m.value === props.current) ? props.models : [{ value: props.current, label: modelLabel(props.current, props.models) }, ...props.models];
  return (
    <div className="engine-panel" role="tabpanel" aria-label={f.label}>
      <div className="engine-group">{f.models && props.isCurrent ? `نماذج ${f.label} · تطبّق من الرسالة الجاية` : f.models && props.ready ? `نماذج ${f.label} · جلسة جديدة` : f.label}</div>
      {f.models && (props.isCurrent || props.ready) ? (
        list.map((m) => {
          const on = props.isCurrent && m.value === props.current;
          return (
            <button key={m.value} type="button" role="menuitemradio" aria-checked={on} className="menu-item" onClick={() => props.onPickModel(m.value)}>
              <span className="menu-check">{on && <IconCheck />}</span>
              <span className="menu-label">{m.label}</span>
            </button>
          );
        })
      ) : props.isCurrent ? (
        <p className="engine-note muted">{f.label} ما يدعم اختيار النموذج من هنا بعد.</p>
      ) : props.ready ? (
        <div className="engine-switch">
          <p className="engine-note muted">{f.label} يشتغل بنموذجه الافتراضي.</p>
          <button type="button" className="btn small primary" onClick={props.onSwitch}>
            جلسة جديدة بـ {f.label}
          </button>
        </div>
      ) : (
        <p className="engine-note muted">{f.label} غير جاهز على جهازك. تجهيزه من صفحة الوكلاء.</p>
      )}
    </div>
  );
}

export function Composer(props: {
  busy: boolean;
  /** الجلسة انقطعت (إعادة تشغيل الخادم) أو انتهت نسختها: لا إرسال ولا إرفاق */
  disabled?: boolean;
  /** النص التوضيحي في الحقل لما يكون معطّلاً */
  disabledHint?: string;
  /** الاتصال بالخادم مقطوع: الكتابة مسموحة والإرسال معطّل حتى يرجع */
  offline?: boolean;
  cwd: string;
  engine: Engine;
  /** ينحل بعد ما يأكّد الخادم استلام الرسالة؛ النص ما ينمسح قبلها، والرفض يبقيه مع رسالة الخطأ */
  onSend: (text: string, attachments: Attachment[]) => Promise<void>;
  onStop: () => void;
  onPickFolder: () => void;
  /** جلسة جديدة بمحرّك ثاني (وبنموذجه لو اختاره المستخدم) */
  onPickEngine: (engine: Engine, model?: string) => void;
  engines: EnginesInfo | null;
  checking: boolean;
  onRecheck: () => void;
  /** نموذج الجلسة (بدون قيمة = الافتراضي) */
  model?: string;
  modelsByEngine: Record<Engine, ModelChoice[]>;
  /** يطبّق من الرسالة الجاية (default = الافتراضي) */
  onPickModel: (model: string) => void;
  /** أوامر المحرّك وسكلزه لهذي الجلسة؛ undefined = ما انجابت بعد */
  commands?: EngineCommand[];
  /** يجيب القائمة من المحرّك (يشغّله لو ما اشتغل)؛ يُرفض لو تعذّر */
  loadCommands: () => Promise<EngineCommand[]>;
  /** أمر ينفّذه SeeWork بنفسه (غير /model اللي يتنفّذ هنا) */
  onSeeWorkCommand: (name: Exclude<SeeWorkCommandName, "model">) => void;
  /** نص يُدرج في الخانة (من صفحة المهارات): ما يُرسل، ويُستهلك مرة وحدة */
  insert?: { text: string } | null;
  onInserted?: () => void;
  /** نسخة مضغوطة (لوحة المحرر): بدون زر المجلد وقوائم المحرّك والنموذج */
  compact?: boolean;
  /** أدوات إضافية في الشريط قبل زر الإرسال (مفتاح الوضع يدوي/محمي) */
  tools?: React.ReactNode;
  /** معلومات صغيرة جنب زر الإرسال (اسم الجلسة وفرعها) */
  meta?: React.ReactNode;
  /** فرع الجلسة: يظهر في نص «اكتب طلبك» */
  branch?: string;
  /** زر الطرفية بجانب الإرسال (يظهر لو مُرّر) */
  terminal?: { open: boolean; unavailable: boolean; toggle: () => void };
  /** مهارات المكتبة المناسبة لهذي الجلسة: تظهر أول قائمة / وتُدرج صيغة استدعائها */
  skills?: readonly { name: string; description: string; invoke: string }[];
}) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<Pending[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [engineFocus, setEngineFocus] = useState<Engine | null>(null);
  const [sending, setSending] = useState(false);
  /** قائمة الأوامر: فتحها الزر، أو كتابة / أول المربع (Esc يقفلها لين يتغير النص) */
  const [cmdBtn, setCmdBtn] = useState(false);
  const [cmdDismissed, setCmdDismissed] = useState(false);
  const [cmdActive, setCmdActive] = useState(0);
  const [cmdLoading, setCmdLoading] = useState(false);
  const [cmdError, setCmdError] = useState<string | null>(null);
  const cmdId = useId();
  const cmdRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const insertRef = useRef(props.onInserted);
  insertRef.current = props.onInserted;
  const pendingInsert = props.insert?.text;
  useEffect(() => {
    if (!pendingInsert) return;
    setText((t) => appendInvocation(t, pendingInsert));
    insertRef.current?.();
    inputRef.current?.focus();
  }, [pendingInsert]);

  const canSend = (text.trim().length > 0 || files.length > 0) && !sending && !props.disabled && !props.offline;
  const engineInfo = ENGINES.find((e) => e.id === props.engine);
  const engineLabel = engineInfo?.label ?? props.engine;
  const modelSupported = !!engineInfo?.models;
  const models = props.modelsByEngine[props.engine];
  const current = props.model || DEFAULT_MODEL;

  const slashQuery = menuQuery(text);
  const cmdOpen = !props.disabled && !cmdDismissed && (cmdBtn || slashQuery !== null);
  const cmdItems = cmdOpen ? filterMenu(prioritize(withSkills(buildMenu(props.commands ?? []), props.skills ?? [])), slashQuery ?? "") : [];
  const wasOpen = useRef(false);
  // كل ما انفتحت القائمة نجيب أوامر المحرّك من جديد (سكل جديد يطلع تلقائياً)
  useEffect(() => {
    if (cmdOpen && !wasOpen.current) {
      setCmdLoading(true);
      setCmdError(null);
      props
        .loadCommands()
        .catch((err: Error) => setCmdError(`تعذّر جلب أوامر ${engineLabel}: ${err.message}`))
        .finally(() => setCmdLoading(false));
    }
    wasOpen.current = cmdOpen;
  }, [cmdOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setCmdActive(0), [slashQuery, cmdBtn]);
  useDismiss(cmdRef, cmdBtn, () => setCmdBtn(false));

  /** أمر SeeWork: /model يفتح اختيار النموذج (أو «قريباً»)، والباقي ينفّذه الأب */
  const runSeeWork = (name: SeeWorkCommandName) => {
    if (name !== "model") return props.onSeeWorkCommand(name as Exclude<SeeWorkCommandName, "model">);
    if (!modelSupported) return setNotice("قريباً: اختيار النموذج لـ " + engineLabel);
    setEngineFocus(null);
    setMenuOpen(true);
  };

  const choose = (c: MenuCommand) => {
    setCmdBtn(false);
    // مهارة: صيغة الاستدعاء في المربع والمستخدم يكمّل طلبه
    if (c.group === "skills" && c.invoke) {
      setText(`${c.invoke} `);
      setNotice(null);
      inputRef.current?.focus();
      return;
    }
    if (c.group === "seework") {
      setText("");
      setNotice(null);
      return runSeeWork(c.name as SeeWorkCommandName);
    }
    // فيه argument-hint: نكتبه في المربع ونخلي المستخدم يكمّل، وغير كذا نرسله مباشرة
    if (takesArgs(c)) {
      setText(`/${c.name} `);
      inputRef.current?.focus();
      return;
    }
    void submit(`/${c.name}`);
  };

  useDismiss(menuRef, menuOpen, () => setMenuOpen(false));

  const pickModel = (m: string, engine: Engine = props.engine) => {
    setMenuOpen(false);
    rememberModel(m, engine);
    if (engine !== props.engine) props.onPickEngine(engine, m);
    else if (m !== current) props.onPickModel(m);
  };

  const addFiles = (list: FileList | null) => {
    if (!list?.length) return;
    const ok: Pending[] = [];
    const tooBig: string[] = [];
    for (const f of Array.from(list)) {
      if (f.size > MAX_ATTACHMENT_BYTES) tooBig.push(f.name);
      else ok.push({ id: `${f.name}-${f.size}-${f.lastModified}-${Math.random()}`, file: f });
    }
    // حد عدد المرفقات يضمن أن الرسالة ما تتجاوز حد الخادم (MAX_MESSAGE_BYTES)
    const room = Math.max(0, MAX_ATTACHMENTS - files.length);
    const dropped = ok.length - room;
    setFiles((cur) => [...cur, ...ok.slice(0, room)]);
    const notes = [
      tooBig.length ? `تجاوز الحد (${formatSize(MAX_ATTACHMENT_BYTES)}): ${tooBig.join("، ")}` : "",
      dropped > 0 ? `الحد الأقصى ${MAX_ATTACHMENTS} مرفقات في الرسالة` : "",
    ].filter(Boolean);
    setNotice(notes.length ? notes.join(" — ") : null);
  };

  const submit = async (override?: string) => {
    const raw = override ?? text;
    if (sending || props.disabled || props.offline || (!raw.trim() && files.length === 0)) return;
    // /model ما يروح للوكيل: بدون اسم يفتح القائمة، وباسم يطبّقه مثل الاختيار منها
    const cmd = parseModelCommand(raw, models, props.engine);
    if (cmd) {
      if (!modelSupported) return setNotice(`اختيار النموذج غير مدعوم لـ ${engineLabel} بعد.`);
      setText("");
      setNotice(null);
      if (cmd.kind === "open") (setEngineFocus(props.engine), setMenuOpen(true));
      else if (cmd.kind === "set") pickModel(cmd.model);
      else setNotice(`ما فيه نموذج اسمه «${cmd.name}». اكتب /model بدون اسم عشان تشوف القائمة.`);
      return;
    }
    setSending(true);
    try {
      // /أمر: SeeWork ينفّذه، أو يروح للمحرّك لو هو في قائمته، وغير كذا (أوامر الطرفية مثل /config) ما ينرسل
      let route = routeSlash(raw, props.commands);
      if (route.kind === "need-list") {
        try {
          route = routeSlash(raw, await props.loadCommands());
        } catch (err) {
          return setNotice(`ما قدرنا نتأكد من الأمر (تعذّر جلب قائمة ${engineLabel}): ${(err as Error).message}`);
        }
      }
      if (route.kind === "seework") {
        setText("");
        setNotice(null);
        return runSeeWork(route.name);
      }
      if (route.kind === "blocked") return setNotice(terminalOnlyMessage(engineToolName(props.engine)));
      let attachments: Attachment[];
      try {
        attachments = await Promise.all(
          files.map(async ({ file }) => ({ name: file.name, mime: file.type || "application/octet-stream", dataBase64: await readBase64(file) })),
        );
      } catch (err) {
        return setNotice(`تعذّر قراءة ملف: ${(err as Error).message}`);
      }
      try {
        await props.onSend(raw.trim() || "شوف الملفات المرفقة.", attachments);
      } catch (err) {
        // ما انرسلت أو رفضها الخادم أو انقطع الاتصال قبل التأكيد: النص والمرفقات يبقون
        return setNotice((err as Error).message);
      }
      setText("");
      setFiles([]);
      setNotice(null);
    } finally {
      setSending(false);
      inputRef.current?.focus();
    }
  };

  // زر واحد: إيقاف أثناء عمل Claude، وإرسال غير كذا
  const showStop = props.busy && !props.disabled;

  return (
    <div
      className="composer-box"
      onClick={(e) => {
        if (e.target === e.currentTarget) inputRef.current?.focus();
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        e.preventDefault();
        addFiles(e.dataTransfer.files);
      }}
    >
      {files.length > 0 && (
        <div className="attach-list">
          {files.map(({ id, file }) => (
            <span key={id} className="attach-chip" title={file.name}>
              <IconPaperclip />
              <span className="attach-name" dir="auto">
                {file.name}
              </span>
              <span className="attach-size" dir="ltr">{formatSize(file.size)}</span>
              <button type="button" className="chip-x" aria-label={`إزالة ${file.name}`} onClick={() => setFiles((cur) => cur.filter((f) => f.id !== id))}>
                <IconClose />
              </button>
            </span>
          ))}
        </div>
      )}

      {cmdOpen && <CommandMenu id={cmdId} items={cmdItems} active={cmdActive} engineLabel={engineLabel} loading={cmdLoading} error={cmdError} onPick={choose} onHover={setCmdActive} />}

      <textarea
        ref={inputRef}
        aria-label="رسالتك"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setCmdDismissed(false);
        }}
        onPaste={(e) => {
          if (e.clipboardData.files.length) {
            e.preventDefault();
            addFiles(e.clipboardData.files);
          }
        }}
        disabled={props.disabled}
        // ننتظر تأكيد الخادم: النص ينمسح بعده، فما نخلي يتعدّل في النص
        readOnly={sending}
        placeholder={props.disabled ? (props.disabledHint ?? "انقطعت هذه الجلسة؛ افتح جلسة جديدة للمتابعة.") : (props.branch ? `اكتب طلبك على فرع ${props.branch}…` : "اكتب طلبك…") + "  ·  Enter للإرسال  ·  Shift+Enter لسطر جديد"}
        // الحقل الفاضي ما فيه حرف يحدد اتجاهه، فنثبّته يمين حتى يطلع النص التوضيحي بمكانه
        dir={text.trim() ? "auto" : "rtl"}
        rows={2}
        role="combobox"
        aria-haspopup="listbox"
        aria-autocomplete="list"
        aria-expanded={cmdOpen}
        aria-controls={cmdOpen ? cmdId : undefined}
        aria-activedescendant={cmdOpen && cmdItems.length ? commandOptionId(cmdId, cmdActive) : undefined}
        onKeyDown={(e) => {
          if (cmdOpen) {
            const n = cmdItems.length;
            const action = menuKeyAction({ key: e.key, shiftKey: e.shiftKey, composing: e.nativeEvent.isComposing }, n);
            if (action) {
              e.preventDefault();
              if (action === "close") {
                setCmdBtn(false);
                return setCmdDismissed(true);
              }
              if (action === "choose") return choose(cmdItems[Math.min(cmdActive, n - 1)]);
              return setCmdActive((i) => stepActive(i, n, action));
            }
          }
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}
      />

      {notice && <div className="composer-notice" role="alert">{notice}</div>}

      <div className="composer-bar">
        <div className="cb-start">
        <button type="button" className="tool-btn icon-only" disabled={props.disabled} onClick={() => fileRef.current?.click()} title="إرفاق ملفات" aria-label="إرفاق ملفات">
          <IconPaperclip />
        </button>
        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
        />

        {!props.compact && (
          <>
        <button type="button" className="tool-btn" onClick={props.onPickFolder} title={`مجلد المشروع: ${props.cwd}`}>
          <IconFolder />
          <bdi dir="ltr" className="folder-name mono">{folderName(props.cwd)}</bdi>
        </button>

        <div className="engine-menu" ref={menuRef}>
          <button type="button" className="tool-btn engine-pill" aria-haspopup="dialog" aria-expanded={menuOpen} onClick={() => (setEngineFocus(null), setMenuOpen((v) => !v))} title={modelSupported ? "المحرّك والنموذج (النموذج يطبّق من الرسالة الجاية) · أو اكتب /model" : "المحرّك"}>
            <EngineLogo engine={props.engine} size={15} />
            <span>{modelSupported ? modelLabel(current, models) : engineLabel}</span>
            <IconChevron />
          </button>
          {menuOpen && (
            <div className="menu engine-pop" role="dialog" aria-label="المحرّك والنموذج">
              {/* أيقونات المحرّكات فقط؛ الضغط على وحدة يعرض نماذجها جنبها */}
              <div className="engine-rail" role="tablist" aria-orientation="vertical" aria-label="المحرّك">
                {ENGINES.map((e) => {
                  const st = props.engines?.statuses.find((x) => x.engine === e.id);
                  const note = !e.available ? "قريباً" : st && st.state !== "ready" ? STATE_LABEL[st.state] : e.id === props.engine ? "الحالي" : "";
                  return (
                    <button
                      key={e.id}
                      type="button"
                      role="tab"
                      aria-selected={engineFocus === e.id}
                      aria-label={note ? `${e.label} · ${note}` : e.label}
                      title={note ? `${e.label} · ${note}` : e.label}
                      className={`engine-ico${e.id === props.engine ? " is-current" : ""}`}
                      disabled={!e.available}
                      onClick={() => setEngineFocus(e.id)}
                    >
                      <EngineLogo engine={e.id} size={20} />
                    </button>
                  );
                })}
              </div>
              {engineFocus ? (
                <EnginePanel
                  focus={ENGINES.find((e) => e.id === engineFocus) ?? engineInfo!}
                  isCurrent={engineFocus === props.engine}
                  ready={(() => {
                    const f = ENGINES.find((e) => e.id === engineFocus);
                    const st = props.engines?.statuses.find((x) => x.engine === engineFocus);
                    return !!f?.available && (!f.requiresReady || st?.state === "ready");
                  })()}
                  models={props.modelsByEngine[engineFocus]}
                  current={current}
                  onPickModel={(m) => pickModel(m, engineFocus)}
                  onSwitch={() => {
                    setMenuOpen(false);
                    props.onPickEngine(engineFocus);
                  }}
                />
              ) : (
                <p className="engine-empty muted">اختر محرّك لعرض نماذجه.</p>
              )}
            </div>
          )}
        </div>
          </>
        )}

        {!props.compact && <span className="cb-sep" aria-hidden="true" />}

        {props.tools}

        {props.terminal && (
          <button
            type="button"
            className={`tool-btn icon-only${props.terminal.open ? " on" : ""}`}
            aria-pressed={props.terminal.open}
            aria-label={props.terminal.open ? "إخفاء الطرفية" : "الطرفية"}
            aria-keyshortcuts="Control+`"
            title={props.terminal.open ? "إخفاء الطرفية (Ctrl+`)" : props.terminal.unavailable ? "الطرفية غير متاحة" : "الطرفية (Ctrl+`)"}
            disabled={props.terminal.unavailable && !props.terminal.open}
            onClick={props.terminal.toggle}
          >
            <IconTerminal size={16} />
          </button>
        )}

        </div>
        <div className="cb-end">
        {props.meta}
        {/* الأوامر: / */}
        <div className="cmd-btn-wrap" ref={cmdRef}>
          <button
            type="button"
            className={`tool-btn icon-only ${cmdBtn ? "on" : ""}`}
            aria-label="الأوامر"
            aria-haspopup="listbox"
            aria-expanded={cmdOpen}
            aria-controls={cmdOpen ? cmdId : undefined}
            title="الأوامر · أو اكتب /"
            disabled={props.disabled}
            onClick={() => {
              setCmdDismissed(false);
              setCmdBtn((v) => !v);
              inputRef.current?.focus();
            }}
          >
            <IconSlash />
          </button>
        </div>
        {/* زر واحد: إيقاف أثناء عمل المحرّك، وإرسال غير كذا */}
        {showStop ? (
          <button type="button" className="round-btn stop" title={props.offline ? "غير متصل" : "إيقاف"} aria-label="إيقاف" disabled={props.offline} onClick={props.onStop}>
            <IconStop size={14} />
          </button>
        ) : (
          <button type="button" className="round-btn send" title={props.offline ? "غير متصل" : "إرسال"} aria-label="إرسال" disabled={!canSend} onClick={() => void submit()}>
            <IconSend size={18} />
          </button>
        )}
        </div>
      </div>
    </div>
  );
}
