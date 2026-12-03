import { useEffect, useId, useRef, useState } from "react";
import { DEFAULT_MODEL, ENGINES, engineToolName, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, type ApprovalMode, type Attachment, type Engine, type EngineCommand, type ModelChoice, type ReasoningEffort, type SessionInfo } from "@kecode/shared";
import { CommandMenu, commandOptionId } from "./CommandMenu";
import { buildMenu, menuKeyAction, menuQuery, routeSlash, searchMenu, stepActive, takesArgs, terminalOnlyMessage, type KecodeCommandName, type MenuCommand } from "./commands";
import { inTerminal } from "./keys";
import { parseModelCommand, rememberModel } from "./models";
import type { EnginesInfo } from "./useServer";
import { EngineModelPicker } from "./EngineModelPicker";
import { ApprovalModePill } from "./ApprovalModeUi";
import { EffortSelector } from "./EffortSelector";
import { modelAction } from "./enginePicker";
import { IconBrain, IconBranch, IconCheck, IconChevron, IconClose, IconFolder, IconFolderOpen, IconMic, IconMoon, IconPaperclip, IconPlus, IconSend, IconSlash, IconStop, IconSun } from "./icons";
import { lsGet } from "./sessionUi";
import { folderName, projectKey, visibleProjects, type Project } from "./sidebarModel";
import { composerText as tx } from "./composerLocale";
import { useVoiceDraft } from "./useVoiceDraft";
import type { Theme } from "./theme";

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
  branch?: string;
  theme?: Theme;
  onToggleTheme?: () => void;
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
  const [attachmentsOpen, setAttachmentsOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const attachmentsRef = useRef<HTMLDivElement>(null);
  const attachmentMenuId = useId();
  useDismiss(attachmentsRef, attachmentsOpen, () => setAttachmentsOpen(false));
  /** قائمة الأوامر: فتحها الزر، أو كتابة / أول المربع (Esc يقفلها لين يتغير النص) */
  const [cmdBtn, setCmdBtn] = useState(false);
  const [cmdFilter, setCmdFilter] = useState("");
  const [cmdDismissed, setCmdDismissed] = useState(false);
  const [cmdActiveName, setCmdActiveName] = useState<string | null>(null);
  const [cmdLoading, setCmdLoading] = useState(false);
  const [cmdError, setCmdError] = useState<string | null>(null);
  const cmdId = useId();
  const composerRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const cmdSearch = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const sendBlocked = sending || props.disabled || props.offline || (props.planMode && props.busy);
  const canSend = (text.trim().length > 0 || files.length > 0) && !sendBlocked;
  const canAttach = !props.disabled && !sending;
  const voice = useVoiceDraft(!canAttach, (transcript) => {
    setText((current) => `${current}${current && !/\s$/.test(current) ? " " : ""}${transcript}`);
  }, () => setNotice(tx("الإملاء المحلي غير متاح. يمكنك استخدام الإملاء من لوحة مفاتيح النظام.", "Local dictation is unavailable. You can use your system’s voice typing.")));
  const engineInfo = ENGINES.find((e) => e.id === props.engine);
  const engineLabel = engineInfo?.label ?? props.engine;
  const modelSupported = !!engineInfo?.models;
  const current = props.model || DEFAULT_MODEL;

  const slashQuery = menuQuery(text);
  const cmdOpen = !props.disabled && !sending && !cmdDismissed && (cmdBtn || slashQuery !== null);
  const providerCommands = props.planMode ? [] : props.commands;
  const { items: cmdItems, best } = cmdOpen ? searchMenu(buildMenu(providerCommands ?? []), cmdBtn ? cmdFilter : slashQuery ?? "") : { items: [], best: 0 };
  const commandPrefix = text.match(/^\/([A-Za-z0-9_:.-]+) /);
  const commandBadge = commandPrefix && providerCommands?.some((command) => command.name.toLowerCase() === commandPrefix[1].toLowerCase() && command.argumentHint) ? commandPrefix[0] : "";
  const savedIndex = cmdItems.findIndex((command) => command.name === cmdActiveName);
  const cmdActive = savedIndex < 0 ? best : savedIndex;
  const closeCommands = () => {
    setCmdBtn(false);
    setCmdDismissed(true);
    setCmdActiveName(null);
  };
  // كل ما انفتحت القائمة نجيب أوامر المحرّك من جديد (سكل جديد يطلع تلقائياً)
  useEffect(() => {
    if (!cmdOpen || props.planMode) return;
    let currentRequest = true;
    setCmdLoading(true);
    setCmdError(null);
    props.loadCommands()
      .catch((err: Error) => { if (currentRequest) setCmdError(`تعذّر جلب أوامر ${engineLabel}: ${err.message}`); })
      .finally(() => { if (currentRequest) setCmdLoading(false); });
    return () => { currentRequest = false; };
  }, [cmdOpen, props.planMode]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (cmdOpen && cmdBtn) cmdSearch.current?.focus();
  }, [cmdOpen, cmdBtn]);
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
      inputRef.current?.focus();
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
    rememberModel(m, props.engine);
    if (modelAction(current, m)) props.onPickModel(m);
  };

  const addFiles = (list: FileList | null) => {
    if (!canAttach || !list?.length) return;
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
    if (sendBlocked || (!raw.trim() && files.length === 0)) return;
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

  const handleCommandKeys = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const action = menuKeyAction({ key: e.key, shiftKey: e.shiftKey, composing: e.nativeEvent.isComposing, modified: e.altKey || e.ctrlKey || e.metaKey }, cmdItems.length);
    if (!action) return;
    e.preventDefault();
    if (action === "close") {
      closeCommands();
      inputRef.current?.focus();
    } else if (action === "choose") choose(cmdItems[cmdActive]);
    else setCmdActiveName(cmdItems[stepActive(cmdActive, cmdItems.length, action)].name);
  };

  const showStop = props.busy && !props.disabled;
  const workspaceLabel = props.scratch ? tx("بلا مشروع", "No workspace") : folderName(props.cwd);

  return (
    <section
      ref={composerRef}
      className="command-composer"
      aria-label={tx("مربع كتابة المحادثة", "Chat composer")}
      data-drag-over={dragOver || undefined}
      onPointerDown={(e) => {
        if (cmdOpen && e.target instanceof Element && !e.target.closest("[data-command-ui]")) closeCommands();
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = canAttach ? "copy" : "none";
        if (canAttach) setDragOver(true);
      }}
      onDragLeave={(e) => { if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDragOver(false); }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        addFiles(e.dataTransfer.files);
      }}
    >
      <header className="composer-context">
        <div className="composer-context-start">
          <div className="composer-anchor" ref={projectRef} onKeyDown={(event) => {
            if (event.key === "Escape" && projectsOpen) projectButton.current?.focus();
          }}>
            <button ref={projectButton} type="button" className="composer-context-button" onClick={toggleProjects} aria-haspopup="menu" aria-expanded={projectsOpen} aria-controls={projectsOpen ? projectMenuId : undefined} title={props.scratch ? tx("اختيار مساحة العمل", "Select workspace") : props.cwd}>
              <IconFolder size={16} />
              <bdi className="composer-workspace-name">{workspaceLabel}</bdi>
              <IconChevron size={14} />
            </button>
            {projectsOpen && (
              <div id={projectMenuId} className="composer-popover composer-workspaces" role="menu" aria-label={tx("المشاريع", "Workspaces")}>
                <div className="composer-menu-title">{tx("المشاريع", "Workspaces")}</div>
                <div className="composer-menu-list">
                  {projects.map((project) => {
                    const selected = !props.scratch && project.key === projectKey(props.cwd);
                    return <button key={project.key} type="button" role="menuitemradio" aria-checked={selected} className="composer-menu-item" title={project.dir} onClick={() => {
                      setProjectsOpen(false);
                      projectButton.current?.focus();
                      if (!selected && project.sessions[0]) props.onSelectSession?.(project.sessions[0].id);
                    }}>
                      <span className="composer-menu-text"><bdi>{project.name}</bdi><small dir="ltr">{project.dir}</small></span>
                      {selected && <IconCheck size={14} />}
                    </button>;
                  })}
                  {!projects.length && <p className="composer-menu-title">{tx("لا توجد مشاريع في القائمة", "No recent workspaces")}</p>}
                </div>
                <button type="button" role="menuitem" className="composer-menu-item composer-menu-section" onClick={() => {
                  setProjectsOpen(false);
                  props.onPickFolder();
                }}><IconFolderOpen size={16} />{tx("استعراض المجلدات…", "Browse local folders…")}</button>
              </div>
            )}
          </div>
          <button type="button" className="composer-context-icon" onClick={props.onPickFolder} title={tx("استعراض المجلدات", "Browse local folders")} aria-label={tx("استعراض المجلدات", "Browse local folders")}>
            <IconFolderOpen size={16} />
          </button>
          {props.branch && !props.scratch && <>
            <span className="composer-context-divider" aria-hidden="true" />
            <span className="composer-branch" title={tx("فرع Git الحالي", "Active Git branch")}><IconBranch size={13} /><bdi dir="ltr">{props.branch}</bdi></span>
          </>}
        </div>
        {props.onToggleTheme && <button type="button" className="composer-context-icon" onClick={props.onToggleTheme} title={tx("تبديل المظهر", "Switch theme")} aria-label={tx("تبديل المظهر", "Switch theme")}>
          {props.theme === "light" ? <IconMoon size={16} /> : <IconSun size={16} />}
        </button>}
      </header>

      <div className="composer-input">
        {files.length > 0 && <div className="composer-attachments" aria-label={tx("المرفقات", "Attachments")}>
          {files.map(({ id, file }) => (
            <span key={id} className="composer-attachment" title={file.name}>
              <span className="composer-attachment-icon"><IconPaperclip size={14} /></span>
              <span className="composer-attachment-meta"><bdi>{file.name}</bdi><small dir="ltr">{formatSize(file.size)}</small></span>
              <button type="button" className="composer-dismiss" disabled={sending} aria-label={tx(`إزالة ${file.name}`, `Remove ${file.name}`)} onClick={() => setFiles((cur) => cur.filter((f) => f.id !== id))}>
                <IconClose size={12} />
              </button>
            </span>
          ))}
        </div>}
        {commandBadge && <div className="composer-command-row">
          <span className="composer-command-badge">
            <bdi dir="ltr">{commandBadge.trim()}</bdi>
            <button type="button" className="composer-dismiss" aria-label={tx("إزالة الأمر المحدد", "Remove selected command")} disabled={sending} onClick={() => {
              setText(text.slice(commandBadge.length));
              inputRef.current?.focus();
            }}><IconClose size={12} /></button>
          </span>
        </div>}
        <textarea
          ref={inputRef}
          data-command-ui
          aria-label={tx("رسالتك", "Command prompt")}
          value={text.slice(commandBadge.length)}
          onChange={(e) => {
            const value = commandBadge + e.target.value;
            if (menuQuery(value) !== slashQuery) setCmdActiveName(null);
            setText(value);
            setCmdDismissed(false);
          }}
          onBlur={(e) => { if (cmdOpen && !composerRef.current?.contains(e.relatedTarget)) closeCommands(); }}
          onPaste={(e) => {
            if (!e.clipboardData.files.length) return;
            e.preventDefault();
            addFiles(e.clipboardData.files);
          }}
          disabled={props.disabled}
          readOnly={sending}
          placeholder={props.disabled ? (props.disabledHint ?? tx("انقطعت هذه الجلسة؛ افتح جلسة جديدة للمتابعة.", "This session is unavailable. Start a new session to continue.")) : tx("ماذا تريد أن تبني؟", "What would you like to build?")}
          dir={text.slice(commandBadge.length).trim() ? "auto" : undefined}
          rows={1}
          role="combobox"
          aria-haspopup="listbox"
          aria-autocomplete="list"
          aria-expanded={cmdOpen && !cmdBtn}
          aria-controls={cmdOpen && !cmdBtn ? cmdId : undefined}
          aria-activedescendant={cmdOpen && !cmdBtn && cmdItems.length ? commandOptionId(cmdId, cmdActive) : undefined}
          onKeyDown={(e) => {
            if (cmdOpen) handleCommandKeys(e);
            if (!e.defaultPrevented && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
        />
      </div>

      {notice && <div className="composer-status composer-status-error" role="alert">
        <span>{notice}</span>
        <button type="button" className="composer-dismiss" aria-label={tx("إغلاق التنبيه", "Dismiss status")} onClick={() => setNotice(null)}><IconClose size={13} /></button>
      </div>}
      {voice.active && <div className="composer-status" role="status">{tx("الإملاء الصوتي قيد التشغيل…", "Voice dictation is active…")}</div>}

      <div className="composer-toolbar">
        <div className="composer-toolbar-start">
          <div className="composer-anchor" ref={attachmentsRef}>
            <button type="button" className="composer-tool" disabled={!canAttach} onClick={() => setAttachmentsOpen(!attachmentsOpen)} title={tx("إرفاق ملفات", "Add attachments")} aria-label={tx("إرفاق ملفات", "Add attachments")} aria-haspopup="menu" aria-expanded={attachmentsOpen && canAttach} aria-controls={attachmentsOpen && canAttach ? attachmentMenuId : undefined}>
              <IconPlus size={18} />
            </button>
            {attachmentsOpen && canAttach && <div id={attachmentMenuId} className="composer-popover" role="menu" aria-label={tx("المرفقات", "Attachments")}>
              <div className="composer-menu-title">{tx("إرفاق", "Attach")}</div>
              <button type="button" role="menuitem" className="composer-menu-item" onClick={() => {
                setAttachmentsOpen(false);
                fileRef.current?.click();
              }}><span className="composer-menu-text">{tx("رفع ملفات أو صور", "Upload files or images")}<small>{tx(`حتى ${formatSize(MAX_ATTACHMENT_BYTES)} لكل ملف`, `Up to ${formatSize(MAX_ATTACHMENT_BYTES)} per file`)}</small></span></button>
            </div>}
          </div>
          <button
            type="button"
            className="composer-tool"
            data-command-ui
            aria-label={tx("الأوامر", "Slash commands")}
            aria-haspopup="listbox"
            aria-expanded={cmdOpen}
            aria-controls={cmdOpen ? cmdId : undefined}
            title={tx("الأوامر · أو اكتب /", "Slash commands (/)")}
            disabled={!canAttach}
            onClick={() => {
              if (cmdOpen && cmdBtn) {
                closeCommands();
                inputRef.current?.focus();
              } else {
                setCmdFilter(slashQuery ?? "");
                setCmdDismissed(false);
                setCmdBtn(true);
              }
            }}
          >
            <IconSlash size={17} />
          </button>
        </div>
        <div className="composer-toolbar-end">
          <EngineModelPicker engine={props.engine} engines={props.engines} model={current} models={props.models} modelSupported={modelSupported} open={modelOpen} onOpenChange={setModelOpen} onPickEngine={props.onPickEngine} onPickModel={pickModel} />
          {props.onLoadEffort && props.onPickEffort && <EffortSelector levels={props.effortOptions} value={props.effort} disabled={!!(props.disabled || props.offline || props.busy || sending)} onLoad={props.onLoadEffort} onPick={props.onPickEffort} />}
          {props.planMode !== undefined && <button type="button" className="composer-tool" aria-label={tx("وضع التخطيط", "Plan mode")} aria-pressed={props.planMode} title={tx("وضع التخطيط للقراءة فقط", "Read-only Plan mode")} disabled={props.disabled || props.offline || props.busy || sending || !props.onTogglePlan} onClick={props.onTogglePlan}>
            <IconBrain size={16} />
          </button>}
          {props.approvalMode && props.onPickApprovalMode && <ApprovalModePill mode={props.approvalMode} disabled={props.disabled || props.offline} onPick={props.onPickApprovalMode} />}
          <button type="button" className="composer-tool" aria-pressed={voice.active} aria-label={tx("الإملاء الصوتي", "Voice dictation")} title={tx("الإملاء الصوتي", "Voice dictation")} disabled={!canAttach} onClick={() => {
            setNotice(null);
            inputRef.current?.focus();
            void voice.toggle();
          }}><IconMic size={17} /></button>
          {showStop ? (
            <button type="button" className="composer-submit stop" title={props.offline ? tx("غير متصل", "Offline") : tx("إيقاف", "Stop")} aria-label={tx("إيقاف", "Stop")} disabled={props.offline} onClick={props.onStop}><IconStop size={16} /></button>
          ) : (
            <button type="button" className="composer-submit send" title={props.offline ? tx("غير متصل", "Offline") : tx("إرسال (Enter)", "Send (Enter)")} aria-label={tx("إرسال", "Send")} disabled={!canSend} onClick={() => void submit()}><IconSend size={16} /></button>
          )}
        </div>
      </div>

      {cmdOpen && <CommandMenu id={cmdId} items={cmdItems} active={cmdActive} engineLabel={engineLabel} loading={!props.planMode && cmdLoading} error={props.planMode ? null : cmdError} onPick={choose} onHover={(index) => setCmdActiveName(cmdItems[index].name)} filter={cmdBtn && <input
        ref={cmdSearch}
        className="composer-search"
        type="text"
        role="combobox"
        aria-label={tx("تصفية الأوامر", "Filter slash commands")}
        aria-expanded="true"
        aria-autocomplete="list"
        aria-controls={cmdId}
        aria-activedescendant={cmdItems.length ? commandOptionId(cmdId, cmdActive) : undefined}
        placeholder={tx("تصفية الأوامر…", "Filter commands…")}
        value={cmdFilter}
        onChange={(e) => { setCmdFilter(e.target.value); setCmdActiveName(null); }}
        onBlur={(e) => { if (!composerRef.current?.contains(e.relatedTarget)) closeCommands(); }}
        onKeyDown={handleCommandKeys}
      />} />}
      <input ref={fileRef} type="file" multiple hidden onChange={(e) => {
        addFiles(e.target.files);
        e.target.value = "";
      }} />
    </section>
  );
}
