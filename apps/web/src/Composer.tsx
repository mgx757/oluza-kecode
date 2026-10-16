import { useEffect, useRef, useState } from "react";
import { ENGINES, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, type Attachment, type Engine, type EngineState, type EngineStatus } from "@kecode/shared";
import type { EnginesInfo } from "./useServer";
import { IconCheck, IconChevron, IconClose, IconFolder, IconPaperclip, IconSend, IconStop } from "./icons";

const folderName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

const formatSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

interface Pending {
  id: string;
  file: File;
}

const STATE_LABEL: Record<EngineState, string> = {
  ready: "جاهز",
  "not-installed": "غير مثبّت",
  "needs-login": "يحتاج تسجيل دخول",
  unsupported: "إصدار غير مدعوم",
  unknown: "غير معروف",
  error: "تعذّر الفحص",
};

/** أمر الطرفية المناسب للحالة: التثبيت إذا غير مثبّت، وتسجيل الدخول إذا يحتاج أو غير معروف */
function hintFor(s: EngineStatus): { title: string; command?: string } | null {
  if (s.state === "ready") return null;
  if (s.state === "not-installed") return { title: "للتثبيت، شغّل في الطرفية:", command: s.installCommand };
  if (s.state === "needs-login") return { title: "لتسجيل الدخول، شغّل في الطرفية:", command: s.loginCommand };
  if (s.state === "unsupported") return { title: `${s.message ?? "إصدار غير مدعوم."} للتحديث، شغّل في الطرفية:`, command: s.installCommand };
  if (s.state === "unknown") return { title: s.message ?? "الحالة غير معروفة.", command: s.loginCommand };
  return { title: s.message ?? "حدث خطأ أثناء الفحص." };
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="copy-btn"
      onClick={() => {
        void navigator.clipboard
          .writeText(text)
          .then(() => {
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          })
          .catch(() => {});
      }}
    >
      {done ? "تم النسخ" : "نسخ"}
    </button>
  );
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

export function Composer(props: {
  busy: boolean;
  /** الجلسة انقطعت (إعادة تشغيل الخادم) أو انتهت نسختها: لا إرسال ولا إرفاق */
  disabled?: boolean;
  /** النص التوضيحي في الحقل لما يكون معطّلاً */
  disabledHint?: string;
  cwd: string;
  engine: Engine;
  onSend: (text: string, attachments: Attachment[]) => void;
  onStop: () => void;
  onPickFolder: () => void;
  onPickEngine: (engine: Engine) => void;
  engines: EnginesInfo | null;
  checking: boolean;
  onRecheck: () => void;
}) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<Pending[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const canSend = (text.trim().length > 0 || files.length > 0) && !sending && !props.disabled;
  const engineLabel = ENGINES.find((e) => e.id === props.engine)?.label ?? props.engine;

  // إغلاق القائمة عند الضغط خارجها أو Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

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
    setSending(true);
    try {
      const attachments = await Promise.all(
        files.map(async ({ file }) => ({ name: file.name, mime: file.type || "application/octet-stream", dataBase64: await readBase64(file) })),
      );
      props.onSend(text.trim() || "شوف الملفات المرفقة.", attachments);
      setText("");
      setFiles([]);
      setNotice(null);
    } catch (err) {
      setNotice(`تعذّر قراءة ملف: ${(err as Error).message}`);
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
              <button className="chip-x" aria-label={`إزالة ${file.name}`} onClick={() => setFiles((cur) => cur.filter((f) => f.id !== id))}>
                <IconClose />
              </button>
            </span>
          ))}
        </div>
      )}

      <textarea
        ref={inputRef}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => {
          if (e.clipboardData.files.length) {
            e.preventDefault();
            addFiles(e.clipboardData.files);
          }
        }}
        disabled={props.disabled}
        placeholder={props.disabled ? (props.disabledHint ?? "انقطعت هذه الجلسة؛ افتح جلسة جديدة للمتابعة.") : "اكتب طلبك…"}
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

      {notice && <div className="composer-notice">{notice}</div>}

      <div className="composer-bar">
        <span className="composer-hint">Enter للإرسال · Shift+Enter لسطر جديد</span>

        <div className="composer-actions">
          <div className="engine-menu" ref={menuRef}>
            <button className="tool-btn" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)} title="المحرّك">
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
                  <button type="button" className="recheck" disabled={props.checking} onClick={props.onRecheck}>
                    {props.checking ? "جارٍ الفحص…" : "إعادة الفحص"}
                  </button>
                </div>
              </div>
            )}
          </div>

          <button className="tool-btn folder-btn" onClick={props.onPickFolder} title={`مجلد المشروع: ${props.cwd}`}>
            <IconFolder />
            <span className="folder-name">{folderName(props.cwd)}</span>
          </button>

          <button className="icon-btn ghost-icon" disabled={props.disabled} onClick={() => fileRef.current?.click()} title="إرفاق ملفات" aria-label="إرفاق ملفات">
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

          {showStop ? (
            <button className="icon-btn stop" title="إيقاف" aria-label="إيقاف" onClick={props.onStop}>
              <IconStop />
            </button>
          ) : (
            <button className="icon-btn send" title="إرسال" aria-label="إرسال" disabled={!canSend} onClick={() => void submit()}>
              <IconSend />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
