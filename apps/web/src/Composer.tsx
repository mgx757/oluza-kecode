import { useEffect, useRef, useState } from "react";
import { DEFAULT_MODEL, ENGINES, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, modelLabel, type Attachment, type Engine, type ModelChoice } from "@kecode/shared";
import { parseModelCommand, rememberModel } from "./models";
import type { EnginesInfo } from "./useServer";
import { CopyButton, STATE_LABEL, hintFor } from "./EngineUi";
import { IconCheck, IconChevron, IconClose, IconFolder, IconPaperclip, IconSend, IconStop } from "./icons";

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
      if (e.key === "Escape") close();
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
  onPickEngine: (engine: Engine) => void;
  engines: EnginesInfo | null;
  checking: boolean;
  onRecheck: () => void;
  /** نموذج الجلسة (بدون قيمة = الافتراضي) */
  model?: string;
  models: ModelChoice[];
  /** يطبّق من الرسالة الجاية (default = الافتراضي) */
  onPickModel: (model: string) => void;
}) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<Pending[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const modelRef = useRef<HTMLDivElement>(null);

  const canSend = (text.trim().length > 0 || files.length > 0) && !sending && !props.disabled && !props.offline;
  const engineInfo = ENGINES.find((e) => e.id === props.engine);
  const engineLabel = engineInfo?.label ?? props.engine;
  // Codex ما يدعم اختيار النموذج بعد: الزر ما يظهر
  const modelSupported = !!engineInfo?.models;
  const current = props.model || DEFAULT_MODEL;

  useDismiss(menuRef, menuOpen, () => setMenuOpen(false));
  useDismiss(modelRef, modelOpen, () => setModelOpen(false));

  const pickModel = (m: string) => {
    setModelOpen(false);
    rememberModel(m);
    if (m !== current) props.onPickModel(m);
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

  const submit = async () => {
    if (!canSend) return;
    // /model ما يروح للوكيل: بدون اسم يفتح القائمة، وباسم يطبّقه مثل الاختيار منها
    const cmd = parseModelCommand(text, props.models);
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
      let attachments: Attachment[];
      try {
        attachments = await Promise.all(
          files.map(async ({ file }) => ({ name: file.name, mime: file.type || "application/octet-stream", dataBase64: await readBase64(file) })),
        );
      } catch (err) {
        return setNotice(`تعذّر قراءة ملف: ${(err as Error).message}`);
      }
      try {
        await props.onSend(text.trim() || "شوف الملفات المرفقة.", attachments);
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

      <textarea
        ref={inputRef}
        aria-label="رسالتك"
        value={text}
        onChange={(e) => setText(e.target.value)}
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
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}
      />

      {notice && <div className="composer-notice" role="alert">{notice}</div>}

      <div className="composer-bar">
        <button type="button" className="icon-btn outline" disabled={props.disabled} onClick={() => fileRef.current?.click()} title="إرفاق ملفات" aria-label="إرفاق ملفات">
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

        <button type="button" className="tool-btn" onClick={props.onPickFolder} title={`مجلد المشروع: ${props.cwd}`}>
          <IconFolder />
          <bdi dir="ltr" className="folder-name mono">{folderName(props.cwd)}</bdi>
        </button>

        <div className="engine-menu" ref={menuRef}>
          <button type="button" className="tool-btn" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)} title="المحرّك">
            <span>{engineLabel}</span>
            <IconChevron />
          </button>
          {menuOpen && (
            <div className="menu engine-list" role="menu">
              {ENGINES.map((e) => {
                const st = props.engines?.statuses.find((x) => x.engine === e.id);
                const hint = st ? hintFor(st) : null;
                // محرّك بروتوكوله تجريبي (Codex) ما يُختار إلا لما الفحص يقول جاهز
                const selectable = e.available && (!e.requiresReady || st?.state === "ready");
                return (
                  <div key={e.id} className="engine-row">
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={e.id === props.engine}
                      className="menu-item"
                      disabled={!selectable}
                      onClick={() => {
                        setMenuOpen(false);
                        if (e.id !== props.engine) props.onPickEngine(e.id);
                      }}
                    >
                      <span className="menu-check">{e.id === props.engine && <IconCheck />}</span>
                      <span className="menu-label">{e.label}</span>
                      {st && <span className={`state-badge ${st.state}`}>{STATE_LABEL[st.state]}</span>}
                      {!e.available && <span className="soon">قريباً</span>}
                    </button>
                    {st?.version && (
                      <div className="engine-version" dir="ltr">
                        v{st.version}
                      </div>
                    )}
                    {hint && (
                      <div className="engine-hint">
                        <span>{hint.title}</span>
                        {hint.command && (
                          <div className="cmd-row">
                            <code dir="ltr">{hint.command}</code>
                            <CopyButton text={hint.command} />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
              <div className="engine-foot">
                <button type="button" className="btn small" disabled={props.checking} onClick={props.onRecheck}>
                  {props.checking ? "جارٍ الفحص…" : "إعادة الفحص"}
                </button>
              </div>
            </div>
          )}
        </div>

        {modelSupported && (
          <div className="engine-menu" ref={modelRef}>
            <button type="button" className="tool-btn" aria-haspopup="menu" aria-expanded={modelOpen} onClick={() => setModelOpen((v) => !v)} title="النموذج (يطبّق من الرسالة الجاية) · أو اكتب /model">
              <span>{modelLabel(current, props.models)}</span>
              <IconChevron />
            </button>
            {modelOpen && <ModelMenu models={props.models} current={current} onPick={pickModel} />}
          </div>
        )}

        {/* زر واحد: إيقاف أثناء عمل المحرّك، وإرسال غير كذا */}
        {showStop ? (
          <button type="button" className="round-btn stop push" title={props.offline ? "غير متصل" : "إيقاف"} aria-label="إيقاف" disabled={props.offline} onClick={props.onStop}>
            <IconStop size={16} />
          </button>
        ) : (
          <button type="button" className="round-btn send push" title={props.offline ? "غير متصل" : "إرسال"} aria-label="إرسال" disabled={!canSend} onClick={() => void submit()}>
            <IconSend size={20} />
          </button>
        )}
      </div>
    </div>
  );
}
