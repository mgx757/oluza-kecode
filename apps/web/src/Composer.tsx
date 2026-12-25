import { useSeework } from "./seework/ui";
import { Ms } from "./seework/Ms";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { DEFAULT_MODEL, ENGINES, engineToolName, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, REMOTE_LIMITS, type ApprovalMode, type Attachment, type Engine, type EngineCommand, type ModelChoice, type ReasoningEffort, type SessionInfo } from "@kecode/shared";
import { CommandMenu, commandOptionId } from "./CommandMenu";
import { buildMenu, menuKeyAction, menuQuery, routeSlash, searchMenu, stepActive, takesArgs, terminalOnlyMessage, type KecodeCommandName, type MenuCommand } from "./commands";
import { inTerminal } from "./keys";
import { parseModelCommand, rememberModel } from "./models";
import type { EnginesInfo } from "./useServer";
import { EngineModelPicker } from "./EngineModelPicker";
import { ApprovalModePill } from "./ApprovalModeUi";
import { EffortPicker, EffortSelector } from "./EffortSelector";
import { ComposerPopover } from "./ComposerPopover";
import { modelAction } from "./enginePicker";
import { IconBrain, IconBranch, IconCheck, IconChevron, IconClose, IconCompress, IconFolder, IconMic, IconPaperclip, IconPlus, IconSend, IconStop } from "./icons";
import { lsGet } from "./sessionUi";
import { folderName, projectKey, visibleProjects } from "./sidebarModel";
import { composerText as tx } from "./composerLocale";
import { useVoiceDraft } from "./useVoiceDraft";
import { EngineErrorMessage } from "./EngineErrorMessage";
import type { ListPreferences } from "./titles";

import { formatSize, readBase64 } from "./attachments";
import { isRemoteMode } from "./deviceAuth";
import { bridge } from "./seework/Shell";
import { prepareRemoteFiles } from "./imageShrink";

export interface Pending {
  id: string;
  file: File;
}

export interface ComposerDraft {
  text: string;
  files: Pending[];
  sending: boolean;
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
  /** الوكيل يشتغل الحين: ألوان التصميم تمشي حول الإطار. انتظار موافقتك ما ينحسب شغل. بدون قيمة = مربع بلا محادثة */
  working?: boolean;
  /** الجلسة انقطعت (إعادة تشغيل الخادم) أو انتهت نسختها: لا إرسال ولا إرفاق */
  disabled?: boolean;
  /** النص التوضيحي في الحقل لما يكون معطّلاً */
  disabledHint?: string;
  /** الاتصال بالخادم مقطوع: الكتابة مسموحة والإرسال معطّل حتى يرجع */
  offline?: boolean;
  cwd: string;
  branch?: string;
  /** محادثة سريعة بلا مشروع: زر المجلد يعرض «محادثة سريعة» ويفتح اختيار مشروع */
  scratch?: boolean;
  engine: Engine;
  /** ينحل بعد ما يأكّد الخادم استلام الرسالة؛ النص ما ينمسح قبلها، والرفض يبقيه مع رسالة الخطأ */
  onSend: (text: string, attachments: Attachment[]) => Promise<void>;
  /** يرسل /compact؛ غايب = المحرّك ما يدعمه، أو المحادثة فاضية */
  onCompact?: () => unknown;
  /**
   * الوكيل شغّال أو الجلسة مشغولة مؤقتاً (دمج، تبديل محرّك) أو فيه رسائل منتظرة: الإرسال يضيف الرسالة لقائمة الانتظار
   * بدل ما ينمنع؛ false = ما انرسل الأمر
   */
  queueMode?: boolean;
  /** الجلسة مشغولة مؤقتاً بعملية (دمج، تبديل محرّك): المحرّك ووضع التخطيط والجهد ما يتغيرون */
  held?: boolean;
  onQueue?: (text: string) => boolean | void;
  /**
   * «وجّه الحين» (المحرّك عنده caps.steer والدور شغّال): الرسالة تدخل الدور الشغّال. ينحل بعد تأكيد الخادم،
   * بـ true لو ما لحقت الدور ورجعت لقائمة الانتظار. بدونها = قائمة الانتظار بس
   */
  onSteer?: (text: string, attachments: Attachment[]) => Promise<boolean>;
  onStop: () => void;
  onPickFolder: () => void;
  sessions?: SessionInfo[];
  projectPreferences?: ListPreferences;
  onSelectSession?: (id: string) => void;
  draft?: ComposerDraft;
  onDraftChange?: (change: (draft: ComposerDraft) => ComposerDraft) => void;
  onPickEngine: (engine: Engine) => void;
  engines: EnginesInfo | null;
  /** نموذج الجلسة (بدون قيمة = الافتراضي) */
  model?: string;
  models: ModelChoice[];
  onLoadModels?: () => void;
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
  const sw = useSeework();
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [hiddenProjects, setHiddenProjects] = useState<Record<string, string[]>>({});
  const projectRef = useRef<HTMLDivElement>(null);
  const projectButton = useRef<HTMLButtonElement>(null);
  const projectMenu = useRef<HTMLDivElement>(null);
  const projectMenuId = useId();
  const selectedProject = props.scratch ? null : projectKey(props.cwd);
  const projects = useMemo(() => {
    const list = visibleProjects(props.sessions ?? [], hiddenProjects).map((project) => ({
      ...project,
      name: props.projectPreferences?.[project.key]?.name ?? project.name,
    })).sort((a, b) => Number(!!props.projectPreferences?.[b.key]?.pinned) - Number(!!props.projectPreferences?.[a.key]?.pinned));
    const selected = list.findIndex((project) => project.key === selectedProject);
    if (selected > 0) list.unshift(...list.splice(selected, 1));
    return list;
  }, [props.sessions, props.projectPreferences, hiddenProjects, selectedProject]);
  useDismiss(projectRef, projectsOpen, () => setProjectsOpen(false));
  useEffect(() => {
    if (!projectsOpen) return;
    const menu = projectMenu.current;
    const selected = menu?.querySelector<HTMLButtonElement>('[aria-checked="true"]');
    (selected ?? menu?.querySelector("button"))?.focus();
  }, [projectsOpen]);
  const toggleProjects = () => {
    if (!projectsOpen) {
      let hidden: Record<string, string[]> = {};
      try {
        const value: unknown = JSON.parse(lsGet("kecode.hiddenProjects") ?? "{}");
        if (value && typeof value === "object" && !Array.isArray(value)) hidden = value as Record<string, string[]>;
      } catch {
        // Ignore a damaged preference.
      }
      setHiddenProjects(hidden);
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
  const [notice, setNotice] = useState<string | { message: string; context?: string } | null>(null);
  const [modelOpen, setModelOpen] = useState(false);
  useEffect(() => {
    if (modelOpen && !props.disabled && !props.offline) props.onLoadModels?.();
  }, [modelOpen, props.engine, props.disabled, props.offline]); // eslint-disable-line react-hooks/exhaustive-deps
  const [attachmentsOpen, setAttachmentsOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const attachmentsRef = useRef<HTMLDivElement>(null);
  const [compactOpen, setCompactOpen] = useState(false);
  const compactRef = useRef<HTMLDivElement>(null);
  const compactId = useId();
  const attachmentMenuId = useId();
  useDismiss(attachmentsRef, attachmentsOpen, () => setAttachmentsOpen(false));
  useDismiss(compactRef, compactOpen, () => setCompactOpen(false));
  /** قائمة الأوامر: كتابة / أول المربع (Esc يقفلها لين يتغير النص) */
  const [cmdDismissed, setCmdDismissed] = useState(false);
  const [cmdActiveName, setCmdActiveName] = useState<string | null>(null);
  const [cmdLoading, setCmdLoading] = useState(false);
  const [cmdError, setCmdError] = useState<string | null>(null);
  const cmdId = useId();
  const composerRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const queueing = !!props.queueMode && !!props.onQueue;
  /** وقت الدور الشغّال: «وجّه الحين» (الافتراضي) أو «بعد الدور» (قائمة الانتظار) */
  const [delivery, setDelivery] = useState<"steer" | "queue">("steer");
  const steerable = !!props.onSteer && props.busy && !props.held;
  const steerNow = steerable && delivery === "steer";
  // كل دور جديد يبدأ بالافتراضي
  useEffect(() => {
    if (!props.busy) setDelivery("steer");
  }, [props.busy]);
  // الاتصال مقطوع: الرسالة تنحفظ في صندوق الصادر وتنرسل لما يرجع (الانتظار والأوامر تحتاج الاتصال)
  const sendBlocked = sending || props.disabled || (props.offline && queueing) || (props.planMode && props.busy && !queueing);
  const canSend = (text.trim().length > 0 || files.length > 0) && !sendBlocked;
  const canAttach = !props.disabled && !sending;
  const remote = isRemoteMode();
  const voice = useVoiceDraft(!canAttach, (transcript) => {
    setText((current) => `${current}${current && !/\s$/.test(current) ? " " : ""}${transcript}`);
  }, () => setNotice(tx("الإملاء المحلي غير متاح. يمكنك استخدام الإملاء من لوحة مفاتيح النظام.", "Local dictation is unavailable. You can use your system’s voice typing.")));
  /** تطبيق سطح المكتب ما فيه إملاء محلي، فالزر يفتح إملاء ويندوز */
  const systemVoice = bridge()?.voiceTyping;
  const engineInfo = ENGINES.find((e) => e.id === props.engine);
  const engineLabel = engineInfo?.label ?? props.engine;
  const modelSupported = !!engineInfo?.models;
  const current = props.model || DEFAULT_MODEL;

  const slashQuery = menuQuery(text);
  const cmdOpen = !props.disabled && !sending && !cmdDismissed && slashQuery !== null;
  const providerCommands = props.planMode ? [] : props.commands;
  const { items: cmdItems, best } = cmdOpen ? searchMenu(buildMenu(providerCommands ?? []), slashQuery ?? "") : { items: [], best: 0 };
  const commandPrefix = text.match(/^\/([A-Za-z0-9_:.-]+) /);
  const commandBadge = commandPrefix && providerCommands?.some((command) => command.name.toLowerCase() === commandPrefix[1].toLowerCase() && command.argumentHint) ? commandPrefix[0] : "";
  const savedIndex = cmdItems.findIndex((command) => command.name === cmdActiveName);
  const cmdActive = savedIndex < 0 ? best : savedIndex;
  const closeCommands = () => {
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
      .catch((err: Error) => { if (currentRequest) setCmdError(err.message || ""); })
      .finally(() => { if (currentRequest) setCmdLoading(false); });
    return () => { currentRequest = false; };
  }, [cmdOpen, props.planMode, props.engine]); // eslint-disable-line react-hooks/exhaustive-deps
  useDismiss(composerRef, cmdOpen, closeCommands);

  /** أمر Kecode: /model يفتح اختيار النموذج (أو «قريباً»)، والباقي ينفّذه الأب */
  const runKecode = (name: KecodeCommandName) => {
    if (name !== "model") return props.onKecodeCommand(name as Exclude<KecodeCommandName, "model">);
    if (!modelSupported) return setNotice(tx("قريباً: اختيار النموذج لـ " + engineLabel, `Coming soon: model choice for ${engineLabel}`));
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

  const pending = (f: File): Pending => ({ id: `${f.name}-${f.size}-${f.lastModified}-${Math.random()}`, file: f });
  const accept = (ok: Pending[], tooBig: string[], limit: string, failed: string[] = []) => {
    // حد عدد المرفقات يضمن أن الرسالة ما تتجاوز حد الخادم (MAX_MESSAGE_BYTES)
    const room = Math.max(0, MAX_ATTACHMENTS - files.length);
    const dropped = ok.length - room;
    setFiles((cur) => [...cur, ...ok.slice(0, room)]);
    const notes = [
      tooBig.length ? tx(`تجاوز الحد (${limit}): ${tooBig.join("، ")}`, `Over the limit (${limit}): ${tooBig.join(", ")}`) : "",
      failed.length ? tx(`تعذّر تجهيز الصورة: ${failed.join("، ")}`, `Couldn't prepare the image: ${failed.join(", ")}`) : "",
      dropped > 0 ? tx(`الحد الأقصى ${MAX_ATTACHMENTS} مرفقات في الرسالة`, `At most ${MAX_ATTACHMENTS} attachments per message`) : "",
    ].filter(Boolean);
    setNotice(notes.length ? notes.join(" — ") : null);
  };
  const addFiles = (list: FileList | null) => {
    if (!canAttach || !list?.length) return;
    const picked = Array.from(list);
    // الجوال: الصور تتصغّر (2048px، JPEG، بدون EXIF) قبل الرفع، وحد الجهاز البعيد على مجموع الرسالة بعد التصغير
    if (remote) {
      const used = files.reduce((n, f) => n + f.file.size, 0);
      void prepareRemoteFiles(picked, used, REMOTE_LIMITS.maxAttachmentBytes).then((r) =>
        accept(r.ok.map(pending), r.tooBig, tx(`${formatSize(REMOTE_LIMITS.maxAttachmentBytes)} للرسالة من الجوال`, `${formatSize(REMOTE_LIMITS.maxAttachmentBytes)} per message from a phone`), r.failed));
      return;
    }
    const ok: Pending[] = [];
    const tooBig: string[] = [];
    for (const f of picked) {
      if (f.size > MAX_ATTACHMENT_BYTES) tooBig.push(f.name);
      else ok.push(pending(f));
    }
    accept(ok, tooBig, formatSize(MAX_ATTACHMENT_BYTES));
  };

  const submit = async (override?: string) => {
    const raw = override ?? text;
    if (sendBlocked || (!raw.trim() && files.length === 0)) return;
    // /model ما يروح للوكيل: بدون اسم يفتح القائمة، وباسم يطبّقه مثل الاختيار منها
    const cmd = parseModelCommand(raw, props.models);
    if (cmd) {
      if (!modelSupported) return setNotice(tx(`اختيار النموذج غير مدعوم لـ ${engineLabel} بعد.`, `Model choice isn't supported for ${engineLabel} yet.`));
      setText("");
      setNotice(null);
      if (cmd.kind === "open") setModelOpen(true);
      else if (cmd.kind === "set") pickModel(cmd.model);
      else setNotice(tx(`ما فيه نموذج اسمه «${cmd.name}». اكتب /model بدون اسم عشان تشوف القائمة.`, `There's no model named “${cmd.name}”. Type /model with no name to see the list.`));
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
          return setNotice({ message: (err as Error).message, context: tx("تعذّر تحميل قائمة الأوامر.", "Couldn’t load the command list.") });
        }
      }
      if (route.kind === "kecode") {
        setText("");
        setNotice(null);
        return runKecode(route.name);
      }
      if (route.kind === "blocked") return setNotice(terminalOnlyMessage(engineToolName(props.engine)));
      if (queueing && !steerNow) {
        // المرفقات ما تنحفظ في الانتظار (حجمها)؛ النص بس
        if (files.length) return setNotice(tx("المرفقات ما تنضاف للانتظار؛ أرسلها بعد ما يخلص الدور، أو شيلها وأضف النص.", "Attachments can't be queued; send them after the turn ends, or remove them to queue the text."));
        if (!raw.trim()) return;
        if (props.onQueue!(raw.trim()) === false) return setNotice(tx("ما انضافت للانتظار؛ تأكد من الاتصال.", "It wasn't queued; check the connection."));
        setText("");
        setNotice(null);
        return;
      }
      let attachments: Attachment[];
      try {
        attachments = await Promise.all(
          files.map(async ({ file }) => ({ name: file.name, mime: file.type || "application/octet-stream", dataBase64: await readBase64(file) })),
        );
      } catch (err) {
        return setNotice(tx(`تعذّر قراءة ملف: ${(err as Error).message}`, `Couldn't read a file: ${(err as Error).message}`));
      }
      let queuedInstead = false;
      try {
        const body = raw.trim() || tx("شوف الملفات المرفقة.", "See the attached files.");
        if (steerNow) queuedInstead = await props.onSteer!(body, attachments);
        else await props.onSend(body, attachments);
      } catch (err) {
        // ما انرسلت أو رفضها الخادم أو انقطع الاتصال قبل التأكيد: النص والمرفقات يبقون
        return setNotice(err instanceof Error && "engineFailure" in err && err.engineFailure === true
          ? { message: err.message }
          : (err as Error).message);
      }
      setText("");
      setFiles([]);
      setNotice(queuedInstead ? tx("ما لحقت الرسالة الدور، فانضافت لقائمة الانتظار.", "The message didn't reach the running turn, so it was queued.") : null);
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
  const workspaceLabel = selectedProject === null ? tx("بلا مشروع", "No workspace")
    : props.projectPreferences?.[selectedProject]?.name ?? folderName(props.cwd);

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
      {props.working !== undefined && <span className="composer-run" data-on={props.working || undefined} aria-hidden="true"><span><span /><span /></span></span>}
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
              <div ref={projectMenu} id={projectMenuId} className="composer-popover composer-workspaces" role="menu" aria-label={tx("المشاريع", "Workspaces")} onKeyDown={(event) => {
                if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
                const options = [...event.currentTarget.querySelectorAll("button")];
                const index = options.indexOf(document.activeElement as HTMLButtonElement);
                const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1
                  : (index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
                event.preventDefault();
                options[next]?.focus();
              }}>
                <div className="composer-menu-title">{tx("المشاريع", "Workspaces")}</div>
                <div className="composer-menu-list">
                  {projects.map((project) => {
                    const selected = project.key === selectedProject;
                    return <button key={project.key} type="button" role="menuitemradio" aria-checked={selected} className="composer-menu-item" title={project.dir} onClick={() => {
                      setProjectsOpen(false);
                      projectButton.current?.focus();
                      if (!selected && project.sessions[0]) props.onSelectSession?.(project.sessions[0].id);
                    }}>
                      <IconFolder size={16} />
                      <span className="composer-menu-text"><bdi>{project.name}</bdi><small><bdi dir="ltr">{project.dir}</bdi></small></span>
                      <span className="menu-check" aria-hidden="true">{selected && <IconCheck size={16} />}</span>
                    </button>;
                  })}
                  {!projects.length && <p className="composer-menu-title">{tx("لا توجد مشاريع في القائمة", "No recent workspaces")}</p>}
                </div>
                <button type="button" role="menuitem" className="composer-menu-item composer-menu-section" onClick={() => {
                  setProjectsOpen(false);
                  props.onPickFolder();
                }}>{tx("فتح مجلد آخر…", "Open another folder…")}</button>
              </div>
            )}
          </div>
          {props.branch && !props.scratch && <>
            <span className="composer-context-divider" aria-hidden="true" />
            <span className="composer-branch" title={tx("فرع Git الحالي", "Active Git branch")}><IconBranch size={13} /><bdi dir="ltr">{props.branch}</bdi></span>
          </>}
        </div>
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
        <div className="composer-textarea">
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
            placeholder={props.disabled ? (props.disabledHint ?? tx("انقطعت هذه الجلسة؛ افتح جلسة جديدة للمتابعة.", "This session is unavailable. Start a new session to continue.")) : sw ? tx("اكتب هنا", "Write here") : " "}
            dir={text.slice(commandBadge.length).trim() ? "auto" : undefined}
            rows={1}
            role="combobox"
            aria-haspopup="listbox"
            aria-autocomplete="list"
            aria-expanded={cmdOpen}
            aria-controls={cmdOpen ? cmdId : undefined}
            aria-activedescendant={cmdOpen && cmdItems.length ? commandOptionId(cmdId, cmdActive) : undefined}
            onKeyDown={(e) => {
              if (cmdOpen) handleCommandKeys(e);
              if (!e.defaultPrevented && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
          />
          {!text && !props.disabled && <span className="composer-prompt-caret" aria-hidden="true" />}
        </div>
      </div>

      {notice && <div className="composer-status composer-status-error" role="alert">
        {typeof notice === "string" ? <span>{notice}</span> : <EngineErrorMessage message={notice.message} engine={props.engine} context={notice.context} />}
        <button type="button" className="composer-dismiss" aria-label={tx("إغلاق التنبيه", "Dismiss status")} onClick={() => setNotice(null)}><IconClose size={13} /></button>
      </div>}
      {voice.active && <div className="composer-status" role="status">{tx("الإملاء الصوتي قيد التشغيل…", "Voice dictation is active…")}</div>}

      <div className="composer-toolbar">
        <div className="composer-toolbar-start">
          <div className="composer-anchor" ref={attachmentsRef}>
            <button type="button" className="composer-tool" disabled={!canAttach} onClick={() => setAttachmentsOpen(!attachmentsOpen)} title={tx("إرفاق ملفات", "Add attachments")} aria-label={tx("إرفاق ملفات", "Add attachments")} aria-haspopup="menu" aria-expanded={attachmentsOpen && canAttach} aria-controls={attachmentsOpen && canAttach ? attachmentMenuId : undefined}>
              <IconPlus size={18} />
            </button>
            {attachmentsOpen && canAttach && <ComposerPopover id={attachmentMenuId} role="menu" aria-label={tx("المرفقات", "Attachments")}>
              <div className="composer-menu-title">{tx("إرفاق", "Attach")}</div>
              <button type="button" role="menuitem" className="composer-menu-item" onClick={() => {
                setAttachmentsOpen(false);
                fileRef.current?.click();
              }}><span className="composer-menu-text">{tx("رفع ملفات أو صور", "Upload files or images")}<small>{remote
                ? tx(`حتى ${formatSize(REMOTE_LIMITS.maxAttachmentBytes)} للرسالة، والصور تتصغّر`, `Up to ${formatSize(REMOTE_LIMITS.maxAttachmentBytes)} per message; images are resized`)
                : tx(`حتى ${formatSize(MAX_ATTACHMENT_BYTES)} لكل ملف`, `Up to ${formatSize(MAX_ATTACHMENT_BYTES)} per file`)}</small></span></button>
            </ComposerPopover>}
          </div>
          {props.planMode !== undefined && <button type="button" className="composer-tool" aria-label={tx("وضع التخطيط", "Plan mode")} aria-pressed={props.planMode} title={props.planMode ? tx("تخطيط: الوكيل يقرأ ويخطط بس. اضغط للتعديل", "Plan: the agent only reads and plans. Select to edit") : tx("تعديل: الوكيل يعدّل الملفات. اضغط للتخطيط", "Edit: the agent changes files. Select to plan")} disabled={props.disabled || props.offline || props.busy || props.held || sending || !props.onTogglePlan} onClick={props.onTogglePlan}>
            {sw ? <Ms n={props.planMode ? "lightbulb" : "edit"} className="text-[16px]" /> : <IconBrain size={16} />}
          </button>}
          {props.onCompact && !props.planMode && (
            <div className="composer-anchor" ref={compactRef}>
              <button type="button" className="composer-tool" title={tx("ضغط السياق", "Compact context")} aria-label={tx("ضغط السياق", "Compact context")} aria-expanded={compactOpen} aria-controls={compactOpen ? compactId : undefined} disabled={props.disabled || props.offline || props.busy || props.held || sending} onClick={() => setCompactOpen(!compactOpen)}>
                <IconCompress size={16} />
              </button>
              {compactOpen && (
                <ComposerPopover id={compactId} role="dialog" aria-label={tx("ضغط السياق", "Compact context")}>
                  <div className="composer-menu-title">{tx("ضغط السياق", "Compact context")}</div>
                  <p className="composer-compact-note">{tx("المحرّك يلخّص المحادثة ويكمل من الملخّص، فيقل الاستهلاك. رسائلك تبقى قدامك، بس الوكيل ممكن ينسى تفاصيل قديمة.", "The engine summarizes the chat and continues from the summary, which lowers usage. Your messages stay here, but the agent may forget older details.")}</p>
                  <button type="button" className="composer-menu-item" disabled={props.busy || props.held || props.offline || props.disabled} onClick={() => {
                    setCompactOpen(false);
                    void props.onCompact!();
                  }}><span className="composer-menu-text">{tx("اضغط السياق الآن", "Compact now")}</span></button>
                </ComposerPopover>
              )}
            </div>
          )}
        </div>
        <div className="composer-toolbar-center">
          <EngineModelPicker engine={props.engine} engines={props.engines} model={current} models={props.models} modelSupported={modelSupported} engineDisabled={!!(props.disabled || props.offline || props.busy || props.held || sending)} open={modelOpen} onOpenChange={setModelOpen} onPickEngine={props.onPickEngine} onPickModel={pickModel} effortControl={
            !sw && props.onLoadEffort && props.onPickEffort && <EffortSelector levels={props.effortOptions} value={props.effort} disabled={!!(props.disabled || props.offline || props.busy || props.held || sending)} onLoad={props.onLoadEffort} onPick={props.onPickEffort} />
          } />
          {sw && props.onLoadEffort && props.onPickEffort && <EffortPicker levels={props.effortOptions} value={props.effort} disabled={!!(props.disabled || props.offline || props.busy || props.held || sending)} onLoad={props.onLoadEffort} onPick={props.onPickEffort} />}
          {props.approvalMode && props.onPickApprovalMode && <ApprovalModePill mode={props.approvalMode} disabled={props.disabled || props.offline} onPick={props.onPickApprovalMode} />}
        </div>
        <div className="composer-toolbar-end">
          {!voice.available && systemVoice && <button type="button" className="composer-tool" aria-label={tx("الإملاء الصوتي", "Voice dictation")} title={tx("الإملاء الصوتي من ويندوز (Win+H)", "Windows voice typing (Win+H)")} disabled={!canAttach} onClick={() => {
            setNotice(null);
            // إملاء ويندوز يكتب في الحقل اللي عليه المؤشر
            inputRef.current?.focus();
            void systemVoice().catch(() => false).then((ok) => { if (!ok) setNotice(tx("ما انفتح الإملاء. اضغط Win+H وأنت في مربع الكتابة.", "Voice typing didn't open. Press Win+H while in the message box.")); });
          }}>{sw ? <Ms n="mic" className="text-[17px]" /> : <IconMic size={17} />}</button>}
          {voice.available && <button type="button" className="composer-tool" aria-pressed={voice.active} aria-label={tx("الإملاء الصوتي", "Voice dictation")} title={tx("الإملاء الصوتي", "Voice dictation")} disabled={!canAttach} onClick={() => {
            setNotice(null);
            inputRef.current?.focus();
            void voice.toggle();
          }}>{sw ? <Ms n="mic" className="text-[17px]" /> : <IconMic size={17} />}</button>}
          {showStop && steerable && (
            <div className="steer-toggle" role="radiogroup" aria-label={tx("وقت إرسال الرسالة", "When to deliver the message")}>
              <button type="button" role="radio" aria-checked={delivery === "steer"} className={delivery === "steer" ? "active" : ""} title={tx("الرسالة تدخل الدور الشغّال الحين", "The message joins the running turn now")} onClick={() => setDelivery("steer")}>{tx("وجّه الحين", "Steer now")}</button>
              <button type="button" role="radio" aria-checked={delivery === "queue"} className={delivery === "queue" ? "active" : ""} title={tx("تنتظر في القائمة لين يخلص الدور", "Waits in the queue until the turn ends")} onClick={() => setDelivery("queue")}>{tx("بعد الدور", "After turn")}</button>
            </div>
          )}
          {showStop && (queueing || steerNow) && (text.trim() || files.length > 0) && (
            steerNow
              ? <button type="button" className="composer-submit send steer" title={tx("وجّه الحين (Enter): الرسالة تدخل الدور الشغّال", "Steer now (Enter): the message joins the running turn")} aria-label={tx("وجّه الحين", "Steer now")} disabled={!canSend} onClick={() => void submit()}>{sw ? <Ms n="arrow_upward" className="text-[15px]" /> : <IconSend size={16} />}</button>
              : <button type="button" className="composer-submit send queue" title={tx("أضف للانتظار (Enter): تنرسل بعد ما يخلص الدور", "Queue (Enter): sent when the turn ends")} aria-label={tx("أضف للانتظار", "Queue message")} disabled={!canSend} onClick={() => void submit()}>{sw ? <Ms n="arrow_upward" className="text-[15px]" /> : <IconSend size={16} />}</button>
          )}
          {/* SeeWork: زر واحد مثل التصميم؛ وقت الدور مع نص مكتوب ينعرض الإرسال بس، والإيقاف يرجع لما ينمسح النص */}
          {sw && showStop && (queueing || steerNow) && (text.trim() || files.length > 0) ? null : showStop ? (
            <button type="button" className="composer-submit stop" title={props.offline ? tx("غير متصل", "Offline") : tx("إيقاف", "Stop")} aria-label={tx("إيقاف", "Stop")} disabled={props.offline} onClick={props.onStop}>{sw ? <Ms n="stop" className="text-[15px]" /> : <IconStop size={16} />}</button>
          ) : (
            <button type="button" className="composer-submit send" title={props.offline ? tx("غير متصل: تنرسل لما يرجع الاتصال (Enter)", "Offline: sent once the connection is back (Enter)") : queueing ? tx("أضف للانتظار (Enter)", "Queue (Enter)") : tx("إرسال (Enter)", "Send (Enter)")} aria-label={queueing ? tx("أضف للانتظار", "Queue message") : tx("إرسال", "Send")} disabled={!canSend} onClick={() => void submit()}>{sw ? <Ms n="arrow_upward" className="text-[15px]" /> : <IconSend size={16} />}</button>
          )}
        </div>
        {sw && selectedProject !== null && (
          // معلومات الجذر، لما يكون للمحادثة مشروع بس
          <div className="composer-sw-info flex items-center gap-gutter-sm font-label text-label-lg text-light-on-surface-variant dark:text-dark-on-surface-variant">
            <span className="inline-flex items-center gap-gutter-xs" title={props.cwd}>
              <Ms n="folder_open" className="text-[15px]" />
              <span>{tx("الجذر:", "Root:")}</span>
              <span dir="ltr" className="max-w-[9rem] truncate font-mono text-mono-sm text-light-on-surface dark:text-dark-on-surface">{workspaceLabel}</span>
            </span>
          </div>
        )}
      </div>

      {cmdOpen && <CommandMenu id={cmdId} items={cmdItems} active={cmdActive} engine={props.engine} engineLabel={engineLabel} loading={!props.planMode && cmdLoading} error={props.planMode ? null : cmdError} onPick={choose} onHover={(index) => setCmdActiveName(cmdItems[index].name)} />}
      <input ref={fileRef} type="file" multiple hidden onChange={(e) => {
        addFiles(e.target.files);
        e.target.value = "";
      }} />
    </section>
  );
}
