import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { getSetting } from "./appSettings";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal, type ILink, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { MAX_TERMINALS_PER_SESSION, TERMINAL_COLS, TERMINAL_ROWS, type ClientCommand } from "@seework/shared";
import { IconClose, IconPlus } from "./icons";
import { TERMINAL_ATTR, isTerminalToggle } from "./keys";
import { lsGet, lsSet } from "./sessionUi";
import { TERMINAL_MIN_HEIGHT, clampTerminalHeight, exitLabel, inputCommands, terminalStore, type TerminalEntry } from "./terminals";

const DEFAULT_HEIGHT_KEY = "seework.terminal.height";
const DEFAULT_HEIGHT = 260;
/** خرجت مخرجات خلال هذي المدة = فيه شي شغّال (تقدير؛ الواجهة ما ترى عمليات الصدفة) */
const BUSY_MS = 1500;

type Send = (cmd: ClientCommand) => boolean;

/** فتح ملف من مخرجات الطرفية: المسار كما ظهر (نسبي لمجلد الطرفية أو مطلق) مع السطر والعمود لو وُجدوا */
export type OpenFile = (term: TerminalEntry, path: string, line?: number, col?: number) => void;

/**
 * ألوان الطرفية: الخلفية شفافة (السطح C من اللوحة نفسها)، والنص والمؤشر من الرموز، وألوان ANSI مضبوطة
 * للوضعين الفاتح والداكن بحيث تبقى مقروءة (لا أصفر باهت على الفاتح ولا أسود على الداكن).
 */
function cssTheme(): ITheme {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const light = document.documentElement.getAttribute("data-theme") === "light";
  const ansi = light
    ? { black: "#24292f", red: "#cf222e", green: "#116329", yellow: "#7d4e00", blue: "#0550ae", magenta: "#8250df", cyan: "#1b7c83", white: "#57606a", brightBlack: "#6e7781", brightRed: "#a40e26", brightGreen: "#1a7f37", brightYellow: "#9a6700", brightBlue: "#0969da", brightMagenta: "#a475f9", brightCyan: "#3192aa", brightWhite: "#24292f" }
    : { black: "#4c566a", red: "#ff7b72", green: "#7ee787", yellow: "#e3b341", blue: "#79c0ff", magenta: "#d2a8ff", cyan: "#56d4dd", white: "#d0d7de", brightBlack: "#6e7681", brightRed: "#ffa198", brightGreen: "#56d364", brightYellow: "#f2cc60", brightBlue: "#a5d6ff", brightMagenta: "#e2c5ff", brightCyan: "#b3f0ff", brightWhite: "#f0f6fc" };
  return {
    ...ansi,
    background: "rgba(0, 0, 0, 0)",
    foreground: v("--text-1", v("--ink", light ? "#1f2328" : "#e6edf3")),
    cursor: v("--accent", v("--oluza", "#3b82f6")),
    cursorAccent: v("--bg-0", v("--raised", "#000")),
    selectionBackground: v("--accent-muted", v("--soft", "rgba(59,130,246,0.3)")),
  };
}

const clampSize = (n: number, r: { min: number; max: number }) => Math.min(r.max, Math.max(r.min, Math.floor(n)));

// مسار ملف: اسم بامتداد، وفيه فاصل مجلد أو رقم سطر (تجنّباً لكلمات عادية مثل npm.cmd)
const FILE_RE = /(?:[A-Za-z]:)?(?:[\w.@~+-]+[\\/])*[\w.@~+-]+\.[A-Za-z][A-Za-z0-9]{0,7}(?::(\d+))?(?::(\d+))?/g;

/** طرفية وحدة: تنرسم من المخرجات المحفوظة أول ما تنركّب، وبعدها كل دفعة تنكتب مباشرة */
function TerminalView(props: { entry: TerminalEntry; visible: boolean; send: Send; onOpenFile?: OpenFile }) {
  const host = useRef<HTMLDivElement>(null);
  const fitRef = useRef<(() => void) | null>(null);
  const focusRef = useRef<(() => void) | null>(null);
  const { id } = props.entry;
  // طرفية منتهية ما ترسل شي (لا كتابة ولا تغيير حجم)
  const sendRef = useRef(props.send);
  const ended = !!props.entry.exited;
  sendRef.current = (cmd) => !ended && props.send(cmd);
  const openFile = useRef(props.onOpenFile);
  openFile.current = props.onOpenFile;
  const entryRef = useRef(props.entry);
  entryRef.current = props.entry;

  useEffect(() => {
    const el = host.current!;
    const term = new Terminal({
      fontFamily: '"JetBrains Mono", ui-monospace, Consolas, monospace',
      fontSize: getSetting<number>("terminal.fontSize"),
      lineHeight: 1.2,
      cursorBlink: true,
      scrollback: 5000,
      allowTransparency: true,
      theme: cssTheme(),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    // روابط http(s): تنفتح في المتصفح
    term.loadAddon(new WebLinksAddon((_e, uri) => void window.open(uri, "_blank", "noopener,noreferrer")));
    // مسارات الملفات مع :سطر[:عمود]: تنفتح في المحرر
    const fileLinks = term.registerLinkProvider({
      provideLinks(y, cb) {
        if (!openFile.current) return cb(undefined);
        const text = term.buffer.active.getLine(y - 1)?.translateToString(true) ?? "";
        const links: ILink[] = [];
        for (const m of text.matchAll(FILE_RE)) {
          const start = m.index ?? 0;
          // جزء من رابط http(s): يتولاه الإضافة
          if (/[a-z]+:\/\/[^\s]*$/i.test(text.slice(0, start + m[0].length)) && /[a-z]+:\/\/[^\s]*$/i.test(text.slice(Math.max(0, start - 200), start + 1))) continue;
          if (!/[\\/]/.test(m[0]) && !m[1]) continue;
          const raw = m[0].replace(/(?::\d+){1,2}$/, "");
          links.push({
            range: { start: { x: start + 1, y }, end: { x: start + m[0].length, y } },
            text: m[0],
            decorations: { underline: true, pointerCursor: true },
            activate: () => openFile.current?.(entryRef.current, raw, m[1] ? Number(m[1]) : undefined, m[2] ? Number(m[2]) : undefined),
          });
        }
        cb(links.length ? links : undefined);
      },
    });
    let disposed = false;

    // الخط محلي (fontsource)؛ ننتظره قبل القياس حتى ما تنحسب الأعمدة بخط بديل
    void document.fonts?.load('13px "JetBrains Mono"').finally(() => {
      if (disposed) return;
      term.open(el);
      term.write(terminalStore.buffered(id));
      doFit();
    });

    let lastSize = "";
    const doFit = () => {
      if (disposed || !el.offsetWidth || !el.offsetHeight || !term.element) return;
      try {
        fit.fit();
      } catch {
        return;
      }
      const cols = clampSize(term.cols, TERMINAL_COLS);
      const rows = clampSize(term.rows, TERMINAL_ROWS);
      const size = `${cols}x${rows}`;
      if (size === lastSize) return;
      lastSize = size;
      sendRef.current({ type: "terminal-resize", terminalId: id, cols, rows });
    };
    fitRef.current = doFit;
    focusRef.current = () => term.focus();

    const unsub = terminalStore.subscribeData(id, (e) => {
      if (e.kind === "reset") term.reset();
      else term.write(e.data);
    });
    const onData = term.onData((data) => {
      for (const cmd of inputCommands(id, data)) sendRef.current(cmd);
    });
    // نسخ عند التحديد
    const onSel = term.onSelectionChange(() => {
      const sel = term.getSelection();
      if (sel) void navigator.clipboard?.writeText(sel).catch(() => {});
    });

    // النسخ واللصق بـ Ctrl+Shift+C/V؛ Ctrl+C يروح للصدفة كإشارة إيقاف (سلوك xterm الافتراضي)
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      if (isTerminalToggle(e)) return false;
      if (e.ctrlKey && e.shiftKey && e.code === "KeyC") {
        const sel = term.getSelection();
        if (sel) void navigator.clipboard?.writeText(sel).catch(() => {});
        e.preventDefault();
        return false;
      }
      if (e.ctrlKey && e.shiftKey && e.code === "KeyV") {
        void navigator.clipboard
          ?.readText()
          .then((text) => text && term.paste(text))
          .catch(() => {});
        e.preventDefault();
        return false;
      }
      return true;
    });

    // أي ضغطة داخل الطرفية ما توصل لاختصارات الواجهة (Y/N، Ctrl+K…)؛ Ctrl+` يلتقطه مستمع اللوحة قبلها
    const stop = (e: KeyboardEvent) => {
      if (!isTerminalToggle(e)) e.stopPropagation();
    };
    el.addEventListener("keydown", stop);
    el.addEventListener("keypress", stop);

    const ro = new ResizeObserver(() => doFit());
    ro.observe(el);
    // تبديل الوضع الفاتح/الداكن (data-theme على الجذر)
    const mo = new MutationObserver(() => (term.options.theme = cssTheme()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });

    return () => {
      disposed = true;
      unsub();
      onData.dispose();
      onSel.dispose();
      fileLinks.dispose();
      ro.disconnect();
      mo.disconnect();
      el.removeEventListener("keydown", stop);
      el.removeEventListener("keypress", stop);
      term.dispose();
    };
  }, [id]);

  useEffect(() => {
    if (!props.visible) return;
    fitRef.current?.();
    focusRef.current?.();
  }, [props.visible]);

  return <div ref={host} className="term-xterm" dir="ltr" hidden={!props.visible} />;
}

export function TerminalPanel(props: {
  /** مالك الطرفيات: معرّف جلسة (أو project:<مسار> لمجلد مشروع) */
  sessionId: string;
  send: Send;
  /** سبب تعطيل فتح طرفيات جديدة (جلسة منقطعة أو منتهية أو غير متصل) */
  disabled?: string | null;
  onClose: () => void;
  /** أي طرفيات تُعرض (الافتراضي: طرفيات المالك فقط). في المحرر: كل طرفيات المشروع */
  show?: (t: TerminalEntry) => boolean;
  /** هدف الطرفية الجديدة (الافتراضي: الجلسة sessionId) */
  openTarget?: { sessionId: string } | { projectPath: string };
  /** مفتاح حفظ الارتفاع */
  heightKey?: string;
  /** شريط تنبيه رفيع فوق الطرفية الحالية */
  banner?: (current: TerminalEntry | null) => ReactNode;
  /** يفتح ملفاً من مخرجات الطرفية في المحرر */
  onOpenFile?: OpenFile;
  /** وصف مكان الطرفية (تلميح التبويب) */
  placeOf?: (t: TerminalEntry) => string;
  /** زر «تكبير» */
  maximizable?: boolean;
}) {
  useSyncExternalStore(terminalStore.subscribe, terminalStore.getVersion);
  const show = props.show ?? ((t: TerminalEntry) => t.sessionId === props.sessionId);
  const list = terminalStore.listWhere(show);
  const heightKey = props.heightKey ?? DEFAULT_HEIGHT_KEY;
  const [active, setActive] = useState<string | null>(null);
  const [height, setHeightState] = useState(() => clampTerminalHeight(Number(lsGet(heightKey)) || DEFAULT_HEIGHT, window.innerHeight));
  const [maxed, setMaxed] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  const [renaming, setRenaming] = useState<string | null>(null);
  const error = terminalStore.lastError;
  const [seenError, setSeenError] = useState(error?.at ?? 0);
  const showError = error && error.at > seenError && (!error.sessionId || !!props.show || error.sessionId === props.sessionId) ? error.message : null;
  const opened = terminalStore.lastRequestedOpen;
  const [, tick] = useState(0);
  // رسالة الرفض تختفي بعد ثواني
  useEffect(() => {
    if (!showError || !error) return;
    const t = setTimeout(() => setSeenError(error.at), 6000);
    return () => clearTimeout(t);
  }, [showError, error?.at]); // eslint-disable-line react-hooks/exhaustive-deps
  // الطرفية «شغّالة» تقدير مؤقت: نعيد الحساب لما تهدأ المخرجات
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const owner = "projectPath" in (props.openTarget ?? {}) ? `project:${(props.openTarget as { projectPath: string }).projectPath}` : ((props.openTarget as { sessionId: string } | undefined)?.sessionId ?? props.sessionId);
  const alive = list.filter((t) => !t.exited).length;
  const full = alive >= MAX_TERMINALS_PER_SESSION;

  const open = () => {
    if (props.disabled || full) return;
    terminalStore.requestOpen(owner);
    setSeenError(Date.now());
    // الحجم المبدئي تقريبي؛ الطرفية تقيس نفسها بعد الرسم وترسل الحجم الصحيح
    const target = props.openTarget ?? { sessionId: props.sessionId };
    props.send({ type: "terminal-open", ...target, cols: 80, rows: 24 });
  };

  // لوحة فاضية: نفتح أول طرفية تلقائياً
  const autoOpened = useRef(false);
  useEffect(() => {
    if (!autoOpened.current && list.length === 0 && !props.disabled) {
      autoOpened.current = true;
      open();
    }
  }); // eslint-disable-line react-hooks/exhaustive-deps

  // الطرفية اللي طلبناها انفتحت: نختارها
  useEffect(() => {
    if (opened && opened.sessionId === owner) setActive(opened.terminalId);
  }, [opened?.at]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = list.find((t) => t.id === active) ?? list.at(-1) ?? null;
  const busy = (t: TerminalEntry) => !t.exited && Date.now() - (t.lastOutputAt ?? 0) < BUSY_MS;

  const closeTab = (t: TerminalEntry) => {
    if (t.exited) terminalStore.remove(t.id);
    else {
      if (busy(t) && !window.confirm("فيه نشاط شغّال في هذي الطرفية. تقفلها وتقتل عملياتها؟")) return;
      terminalStore.markClosing(t.id);
      props.send({ type: "terminal-close", terminalId: t.id });
    }
  };

  const reopen = (t: TerminalEntry) => {
    terminalStore.remove(t.id);
    open();
  };

  const setHeight = (h: number) => {
    const v = clampTerminalHeight(h, window.innerHeight);
    setHeightState(v);
    lsSet(heightKey, String(v));
  };

  // سحب الحد العلوي يغيّر الارتفاع
  const onDragStart = (e: React.PointerEvent) => {
    e.preventDefault();
    setMaxed(false);
    const startY = e.clientY;
    const startH = height;
    const move = (ev: PointerEvent) => setHeightState(clampTerminalHeight(startH + (startY - ev.clientY), window.innerHeight));
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setHeight(startH + (startY - ev.clientY));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const shownHeight = maxed ? clampTerminalHeight(window.innerHeight, window.innerHeight) : height;
  const nameOf = (t: TerminalEntry, i: number) => names[t.id] ?? `طرفية ${i + 1}`;

  return (
    <section className="term-panel" aria-label="الطرفية" style={{ height: shownHeight }}>
      <div
        className="term-resize"
        role="separator"
        aria-orientation="horizontal"
        aria-label="تغيير ارتفاع الطرفية"
        aria-valuemin={TERMINAL_MIN_HEIGHT}
        aria-valuenow={shownHeight}
        tabIndex={0}
        onPointerDown={onDragStart}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp") setHeight(height + 20);
          else if (e.key === "ArrowDown") setHeight(height - 20);
        }}
      />
      <div className="term-tabs" role="tablist" aria-label="الطرفيات">
        {list.map((t, i) => (
          <div key={t.id} className={`term-tab ${current?.id === t.id ? "on" : ""} ${t.exited ? "ended" : ""}`}>
            {renaming === t.id ? (
              <input
                className="term-rename"
                autoFocus
                defaultValue={nameOf(t, i)}
                maxLength={30}
                aria-label="اسم الطرفية"
                onFocus={(e) => e.currentTarget.select()}
                onBlur={(e) => {
                  const v = e.currentTarget.value.trim();
                  setNames((n) => (v ? { ...n, [t.id]: v } : (({ [t.id]: _x, ...rest }) => rest)(n)));
                  setRenaming(null);
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") e.currentTarget.blur();
                  else if (e.key === "Escape") setRenaming(null);
                }}
              />
            ) : (
              <button type="button" role="tab" aria-selected={current?.id === t.id} className="term-tab-btn" onClick={() => setActive(t.id)} onDoubleClick={() => setRenaming(t.id)} title={[props.placeOf?.(t), t.shell, "نقرتان لإعادة التسمية"].filter(Boolean).join(" · ")}>
                {nameOf(t, i)}
              </button>
            )}
            <button type="button" className="icon-btn small" aria-label={`إغلاق ${nameOf(t, i)}`} onClick={() => closeTab(t)}>
              <IconClose size={13} />
            </button>
          </div>
        ))}
        <button type="button" className="icon-btn small" aria-label="طرفية جديدة" title={props.disabled ?? (full ? `الحد ${MAX_TERMINALS_PER_SESSION} طرفيات` : "طرفية جديدة")} disabled={!!props.disabled || full} onClick={open}>
          <IconPlus size={14} />
        </button>
        <span className="grow" />
        {props.maximizable && (
          <button type="button" className="btn small" aria-pressed={maxed} onClick={() => setMaxed((v) => !v)}>
            {maxed ? "تصغير" : "تكبير"}
          </button>
        )}
        <button type="button" className="icon-btn small" aria-label="إخفاء الطرفية" title="إخفاء (Ctrl+`)" onClick={props.onClose}>
          <IconClose size={14} />
        </button>
      </div>
      {props.banner?.(current)}
      {showError && (
        <p className="term-error" role="alert">
          {showError}
        </p>
      )}
      <div className="term-body" dir="ltr" {...{ [TERMINAL_ATTR]: "" }}>
        {list.map((t) => (
          <TerminalView key={t.id} entry={t} visible={current?.id === t.id} send={props.send} onOpenFile={props.onOpenFile} />
        ))}
        {!list.length && <p className="term-empty" dir="rtl">{props.disabled ?? "جاري فتح الطرفية…"}</p>}
      </div>
      {current?.exited && (
        <div className="term-ended" role="status">
          <span>{exitLabel(current.exited.code)}</span>
          <button type="button" className="btn small" disabled={!!props.disabled} title={props.disabled ?? undefined} onClick={() => reopen(current)}>
            فتح من جديد
          </button>
        </div>
      )}
    </section>
  );
}
