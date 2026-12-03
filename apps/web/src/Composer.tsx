import { useEffect, useId, useRef, useState } from "react";
import { DEFAULT_MODEL, ENGINES, engineToolName, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, modelLabel, type ApprovalMode, type Attachment, type Engine, type EngineCommand, type ModelChoice, type ReasoningEffort, type SessionInfo } from "@kecode/shared";
import { CommandMenu, commandOptionId } from "./CommandMenu";
import { buildMenu, menuKeyAction, menuQuery, routeSlash, searchMenu, stepActive, takesArgs, terminalOnlyMessage, type KecodeCommandName, type MenuCommand } from "./commands";
import { inTerminal } from "./keys";
import { parseModelCommand, rememberModel } from "./models";
import type { EnginesInfo } from "./useServer";
import { EngineModelPicker } from "./EngineModelPicker";
import { ApprovalModePill } from "./ApprovalModeUi";
import { EffortSelector } from "./EffortSelector";
import { modelAction } from "./enginePicker";
import { IconClose, IconFolder, IconPaperclip, IconSend, IconSlash, IconStop, IconChat } from "./icons";
import { lsGet } from "./sessionUi";
import { visibleProjects, type Project } from "./sidebarModel";

const folderName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

const formatSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

export interface Pending {
  id: string;
  file: File;
}

export interface ComposerDraft {
  text: string;
  files: Pending[];
  sending: boolean;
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
      if (e.key === "Escape" && !e.isComposing && !e.defaultPrevented && !inTerminal(e.target)) close();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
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
  /** محادثة سريعة بلا مشروع: زر المجلد يعرض «محادثة سريعة» ويفتح اختيار مشروع */
  scratch?: boolean;
  engine: Engine;
  /** ينحل بعد ما يأكّد الخادم استلام الرسالة؛ النص ما ينمسح قبلها، والرفض يبقيه مع رسالة الخطأ */
  onSend: (text: string, attachments: Attachment[]) => Promise<void>;
  onStop: () => void;
  onPickFolder: () => void;
  sessions?: SessionInfo[];
  onSelectSession?: (id: string) => void;
  draft?: ComposerDraft;
  onDraftChange?: (change: (draft: ComposerDraft) => ComposerDraft) => void;
  onPickEngine: (engine: Engine) => void;
  engines: EnginesInfo | null;
  checking: boolean;
  onRecheck: () => void;
  /** نموذج الجلسة (بدون قيمة = الافتراضي) */
  model?: string;
  models: ModelChoice[];
  /** يطبّق من الرسالة الجاية (default = الافتراضي) */
  onPickModel: (model: string) => void;
  effort?: ReasoningEffort | null;
  effortOptions?: readonly ReasoningEffort[];
  onLoadEffort?: () => void;
  onPickEffort?: (effort: ReasoningEffort | null) => void;
  /** أوامر المحرّك وسكلزه لهذي الجلسة؛ undefined = ما انجابت بعد */
  commands?: EngineCommand[];
  /** يجيب القائمة من المحرّك (يشغّله لو ما اشتغل)؛ يُرفض لو تعذّر */
  loadCommands: () => Promise<EngineCommand[]>;
  /** أمر ينفّذه Kecode بنفسه (غير /model اللي يتنفّذ هنا) */
  onKecodeCommand: (name: Exclude<KecodeCommandName, "model">) => void;
  /** وضع الموافقات للجلسة (بدونه ما تظهر الحبة) */
  approvalMode?: ApprovalMode;
  planMode?: boolean;
  onTogglePlan?: () => void;
  onPickApprovalMode?: (mode: ApprovalMode) => void;
}) {
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const projectRef = useRef<HTMLDivElement>(null);
  const projectButton = useRef<HTMLButtonElement>(null);
  const projectMenuId = useId();
  useDismiss(projectRef, projectsOpen, () => setProjectsOpen(false));
  const toggleProjects = () => {
    if (!projectsOpen) {
      let hidden: Record<string, string[]> = {};
      try {
        const value: unknown = JSON.parse(lsGet("kecode.hiddenProjects") ?? "{}");
        if (value && typeof value === "object" && !Array.isArray(value)) hidden = value as Record<string, string[]>;
      } catch {
        // Ignore a damaged preference.
      }
      setProjects(visibleProjects(props.sessions ?? [], hidden));
    }
    setProjectsOpen((open) => !open);
  };
  const [localDraft, setLocalDraft] = useState<ComposerDraft>({ text: "", files: [], sending: false });
  const draft = props.draft ?? localDraft;
  const updateDraft = props.onDraftChange ?? setLocalDraft;
  const { text, files, sending } = draft;
  const setText: React.Dispatch<React.SetStateAction<string>> = (value) =>
    updateDraft((current) => ({ ...current, text: typeof value === "function" ? value(current.text) : value }));
  const setFiles: React.Dispatch<React.SetStateAction<Pending[]>> = (value) =>
    updateDraft((current) => ({ ...current, files: typeof value === "function" ? value(current.files) : value }));
  const setSending = (sending: boolean) => updateDraft((current) => ({ ...current, sending }));
  const [notice, setNotice] = useState<string | null>(null);
  const [modelOpen, setModelOpen] = useState(false);
  /** قائمة الأوامر: فتحها الزر، أو كتابة / أول المربع (Esc يقفلها لين يتغير النص) */
  const [cmdBtn, setCmdBtn] = useState(false);
  const [cmdDismissed, setCmdDismissed] = useState(false);
  const [cmdActiveName, setCmdActiveName] = useState<string | null>(null);
  const [cmdLoading, setCmdLoading] = useState(false);
  const [cmdError, setCmdError] = useState<string | null>(null);
  const cmdId = useId();
  const composerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const canSend = (text.trim().length > 0 || files.length > 0) && !sending && !props.disabled && !props.offline && !(props.planMode && props.busy);
  const engineInfo = ENGINES.find((e) => e.id === props.engine);
  const engineLabel = engineInfo?.label ?? props.engine;
  // Codex ما يدعم اختيار النموذج بعد: الزر ما يظهر
  const modelSupported = !!engineInfo?.models;
  const current = props.model || DEFAULT_MODEL;

  const slashQuery = menuQuery(text);
  const cmdOpen = !props.disabled && !sending && !cmdDismissed && (cmdBtn || slashQuery !== null);
  const providerCommands = props.planMode ? [] : props.commands;
  const { items: cmdItems, best } = cmdOpen ? searchMenu(buildMenu(providerCommands ?? []), slashQuery ?? "") : { items: [], best: 0 };
  const savedIndex = cmdItems.findIndex((command) => command.name === cmdActiveName);
  const cmdActive = savedIndex < 0 ? best : savedIndex;
  const closeCommands = () => {
    setCmdBtn(false);
    setCmdDismissed(true);
    setCmdActiveName(null);
  };
  // كل ما انفتحت القائمة نجيب أوامر المحرّك من جديد (سكل جديد يطلع تلقائياً)
  useEffect(() => {
    if (!cmdOpen) return;
    let currentRequest = true;
    setCmdLoading(true);
    setCmdError(null);
    props.loadCommands()
      .catch((err: Error) => { if (currentRequest) setCmdError(`تعذّر جلب أوامر ${engineLabel}: ${err.message}`); })
      .finally(() => { if (currentRequest) setCmdLoading(false); });
    return () => { currentRequest = false; };
  }, [cmdOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  useDismiss(composerRef, cmdOpen, closeCommands);

  /** أمر Kecode: /model يفتح اختيار النموذج (أو «قريباً»)، والباقي ينفّذه الأب */
  const runKecode = (name: KecodeCommandName) => {
    if (name !== "model") return props.onKecodeCommand(name as Exclude<KecodeCommandName, "model">);
    if (!modelSupported) return setNotice("قريباً: اختيار النموذج لـ " + engineLabel);
    setModelOpen(true);
  };

  const choose = (c: MenuCommand) => {
    closeCommands();
    if (c.group === "kecode") {
      setText("");
      setNotice(null);
      return runKecode(c.name as KecodeCommandName);
    }
    // فيه argument-hint: نكتبه في المربع ونخلي المستخدم يكمّل، وغير كذا نرسله مباشرة
    if (takesArgs(c)) {
      setText(`/${c.name} `);
      inputRef.current?.focus();
      return;
    }
    void submit(`/${c.name}`);
  };


  const pickModel = (m: string) => {
    setModelOpen(false);
    rememberModel(m);
    if (modelAction(current, m)) props.onPickModel(m);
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
    const cmd = parseModelCommand(raw, props.models);
    if (cmd) {
      if (!modelSupported) return setNotice(`اختيار النموذج غير مدعوم لـ ${engineLabel} بعد.`);
      setText("");
      setNotice(null);
      if (cmd.kind === "open") setModelOpen(true);
      else if (cmd.kind === "set") pickModel(cmd.model);
      else setNotice(`ما فيه نموذج اسمه «${cmd.name}». اكتب /model بدون اسم عشان تشوف القائمة.`);
      return;
    }
    setSending(true);
    try {
      // /أمر: Kecode ينفّذه، أو يروح للمحرّك لو هو في قائمته، وغير كذا (أوامر الطرفية مثل /config) ما ينرسل
      let route = routeSlash(raw, props.commands);
      if (route.kind === "need-list") {
        try {
          route = routeSlash(raw, await props.loadCommands());
        } catch (err) {
          return setNotice(`ما قدرنا نتأكد من الأمر (تعذّر جلب قائمة ${engineLabel}): ${(err as Error).message}`);
        }
      }
      if (route.kind === "kecode") {
        setText("");
        setNotice(null);
        return runKecode(route.name);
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
      ref={composerRef}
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

      {cmdOpen && <CommandMenu id={cmdId} items={cmdItems} active={cmdActive} engineLabel={engineLabel} loading={cmdLoading} error={cmdError} onPick={choose} onHover={(index) => setCmdActiveName(cmdItems[index].name)} />}

      <textarea
        ref={inputRef}
        aria-label="رسالتك"
        value={text}
        onChange={(e) => {
          if (menuQuery(e.target.value) !== slashQuery) setCmdActiveName(null);
          setText(e.target.value);
          setCmdDismissed(false);
        }}
        onBlur={(e) => {
          if (cmdOpen && !composerRef.current?.contains(e.relatedTarget)) closeCommands();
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
        placeholder={props.disabled ? (props.disabledHint ?? "انقطعت هذه الجلسة؛ افتح جلسة جديدة للمتابعة.") : "اكتب طلبك…  ·  Enter للإرسال  ·  Shift+Enter لسطر جديد"}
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
            const action = menuKeyAction({
              key: e.key,
              shiftKey: e.shiftKey,
              composing: e.nativeEvent.isComposing,
              modified: e.altKey || e.ctrlKey || e.metaKey,
            }, n);
            if (action) {
              e.preventDefault();
              if (action === "close") return closeCommands();
              if (action === "choose") return choose(cmdItems[cmdActive]);
              return setCmdActiveName(cmdItems[stepActive(cmdActive, n, action)].name);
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

        {props.scratch ? (
          <div className="engine-menu" ref={projectRef} onKeyDown={(event) => {
            if (event.key === "Escape" && projectsOpen) {
              setProjectsOpen(false);
              projectButton.current?.focus();
            }
          }}>
            <button ref={projectButton} type="button" className="tool-btn" onClick={toggleProjects} aria-expanded={projectsOpen} aria-controls={projectsOpen ? projectMenuId : undefined} title="عرض المشاريع">
              <IconChat />
              <span>بلا مشروع</span>
            </button>
            {projectsOpen && (
              <div id={projectMenuId} className="menu" aria-label="المشاريع">
                {projects.length ? projects.map((project) => (
                  <button key={project.key} type="button" className="menu-item" title={project.dir} onClick={() => {
                    setProjectsOpen(false);
                    if (project.sessions[0]) props.onSelectSession?.(project.sessions[0].id);
                  }}>
                    <IconFolder size={16} />
                    <bdi dir="ltr" className="folder-name mono">{project.name}</bdi>
                  </button>
                )) : <span className="menu-item muted">لا توجد مشاريع في القائمة</span>}
              </div>
            )}
          </div>
        ) : (
          <button type="button" className="tool-btn" onClick={props.onPickFolder} title={`مجلد المشروع: ${props.cwd}`}>
            <IconFolder />
            <bdi dir="ltr" className="folder-name mono">{folderName(props.cwd)}</bdi>
          </button>
        )}

        <EngineModelPicker
          engine={props.engine}
          engines={props.engines}
          model={current}
          models={props.models}
          modelSupported={modelSupported}
          open={modelOpen}
          onOpenChange={setModelOpen}
          onPickEngine={props.onPickEngine}
          onPickModel={pickModel}
        />

        {props.onLoadEffort && props.onPickEffort ? <EffortSelector levels={props.effortOptions} value={props.effort} disabled={!!(props.disabled || props.offline || props.busy || sending)} onLoad={props.onLoadEffort} onPick={props.onPickEffort} /> : null}
        {props.approvalMode && props.onPickApprovalMode && <ApprovalModePill mode={props.approvalMode} disabled={props.disabled || props.offline} onPick={props.onPickApprovalMode} />}
        {props.planMode !== undefined && <button type="button" className={`tool-btn plan-toggle ${props.planMode ? "on" : ""}`} aria-pressed={props.planMode} title="وضع التخطيط للقراءة فقط" disabled={props.disabled || props.offline || props.busy || sending || !props.onTogglePlan} onClick={props.onTogglePlan}>التخطيط</button>}

        {/* الأوامر: / */}
        <div className="cmd-btn-wrap">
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
              if (cmdOpen) closeCommands();
              else {
                setCmdDismissed(false);
                setCmdBtn(true);
              }
              inputRef.current?.focus();
            }}
          >
            <IconSlash />
          </button>
        </div>

        {/* زر واحد: إيقاف أثناء عمل المحرّك، وإرسال غير كذا */}
        {showStop ? (
          <button type="button" className="round-btn stop" title={props.offline ? "غير متصل" : "إيقاف"} aria-label="إيقاف" disabled={props.offline} onClick={props.onStop}>
            <IconStop size={16} />
          </button>
        ) : (
          <button type="button" className="round-btn send" title={props.offline ? "غير متصل" : "إرسال"} aria-label="إرسال" disabled={!canSend} onClick={() => void submit()}>
            <IconSend size={20} />
          </button>
        )}
      </div>
    </div>
  );
}
