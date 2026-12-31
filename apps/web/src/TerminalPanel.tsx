import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { Ms } from "./seework/Ms";
import { MAX_TERMINALS_PER_SESSION, TERMINAL_COLS, TERMINAL_ROWS, type ClientCommand } from "@seework/shared";
import { IconClose, IconPlus } from "./icons";
import { TERMINAL_ATTR } from "./keys";
import { isShortcut } from "./shortcuts";
import { lsGet, lsSet } from "./sessionUi";
import { composerText as tx, isEnglish } from "./composerLocale";
import { TERMINAL_MIN_HEIGHT, clampTerminalHeight, exitLabel, inputCommands, terminalStore, type TerminalEntry } from "./terminals";

const HEIGHT_KEY = "seework.terminal.height";
const DEFAULT_HEIGHT = 260;
/** ارتفاع درج الطرفية في تصميم SeeWork (h-44) */
const SW_DEFAULT_HEIGHT = 176;

type Send = (cmd: ClientCommand) => boolean;

/**
 * ألوان الطرفية من متغيّرات CSS، فتتبع الوضع الفاتح والداكن. ألوان ANSI اللي تختفي على الخلفية
 * (أصفر وأبيض على الفاتح، أسود على الداكن) نربطها بمتغيّرات التصميم حتى تبقى مقروءة في الوضعين.
 */
function cssTheme(): ITheme {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim();
  const light = document.documentElement.getAttribute("data-theme") === "light";
  return {
    background: v("--term-bg") || v("--raised"),
    foreground: v("--ink"),
    cursor: v("--seework"),
    cursorAccent: v("--term-bg") || v("--raised"),
    selectionBackground: v("--soft"),
    selectionForeground: v("--ink"),
    red: v("--danger"),
    brightRed: v("--danger"),
    // اللون الرئيسي برتقالي أو بنفسجي في بعض التصاميم، والأخضر في الطرفية معناه «نجح»
    green: v("--success") || v("--seework"),
    brightGreen: v("--success") || v("--seework"),
    yellow: v("--signal"),
    brightYellow: v("--signal"),
    black: light ? v("--ink") : v("--line"),
    brightBlack: v("--muted"),
    white: light ? v("--muted") : v("--ink"),
    brightWhite: v("--ink"),
  };
}

const clampSize = (n: number, r: { min: number; max: number }) => Math.min(r.max, Math.max(r.min, Math.floor(n)));

/** طرفية وحدة: تنرسم من المخرجات المحفوظة أول ما تنركّب، وبعدها كل دفعة تنكتب مباشرة */
export function TerminalView(props: { entry: TerminalEntry; visible: boolean; send: Send }) {
  const host = useRef<HTMLDivElement>(null);
  const fitRef = useRef<(() => void) | null>(null);
  const focusRef = useRef<(() => void) | null>(null);
  const { id } = props.entry;
  // طرفية منتهية ما ترسل شي (لا كتابة ولا تغيير حجم)
  const sendRef = useRef(props.send);
  const ended = !!props.entry.exited;
  sendRef.current = (cmd) => !ended && props.send(cmd);

  useEffect(() => {
    const el = host.current!;
    const term = new Terminal({
      fontFamily: '"JetBrains Mono", ui-monospace, Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.2,
      cursorBlink: true,
      scrollback: 5000,
      theme: cssTheme(),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    let disposed = false;
    // المخزّن يتكتب الحين (xterm يقبل الكتابة قبل open)، وأي مخرجات بعده تجي من الاشتراك تحت.
    // كتابته بعد تحميل الخط كانت تكرّر اللي وصل أثناء التحميل (وصل من الاشتراك وموجود في المخزّن)
    term.write(terminalStore.buffered(id));

    // الخط محلي (fontsource)؛ ننتظره قبل القياس حتى ما تنحسب الأعمدة بخط بديل
    void document.fonts?.load('13px "JetBrains Mono"').finally(() => {
      if (disposed) return;
      term.open(el);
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

    // النسخ واللصق بـ Ctrl+Shift+C/V؛ Ctrl+C يروح للصدفة كإشارة إيقاف (سلوك xterm الافتراضي)
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      if (isShortcut(e, "terminal")) return false;
      if (isShortcut(e, "copy")) {
        const sel = term.getSelection();
        if (sel) void navigator.clipboard?.writeText(sel).catch(() => {});
        e.preventDefault();
        return false;
      }
      if (isShortcut(e, "paste")) {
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
      if (!isShortcut(e, "terminal")) e.stopPropagation();
    };
    el.addEventListener("keydown", stop);
    el.addEventListener("keypress", stop);

    const ro = new ResizeObserver(() => doFit());
    ro.observe(el);
    // تبديل الوضع أو التصميم أو نمط الألوان (على الجذر)
    const mo = new MutationObserver(() => (term.options.theme = cssTheme()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-skin", "data-design", "data-palette", "class", "style"] });

    return () => {
      disposed = true;
      unsub();
      onData.dispose();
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

  return <div ref={host} className="term-xterm" hidden={!props.visible} />;
}

export function TerminalPanel(props: {
  sessionId: string;
  send: Send;
  /** سبب تعطيل فتح طرفيات جديدة (جلسة منقطعة أو منتهية أو غير متصل) */
  disabled?: string | null;
  onClose: () => void;
  /** درج الطرفية بشكل تصميم SeeWork (2_seework: #terminal-drawer) */
  seework?: boolean;
}) {
  useSyncExternalStore(terminalStore.subscribe, terminalStore.getVersion);
  const list = terminalStore.list(props.sessionId);
  const [active, setActive] = useState<string | null>(null);
  const [height, setHeightState] = useState(() => clampTerminalHeight(Number(lsGet(HEIGHT_KEY)) || (props.seework ? SW_DEFAULT_HEIGHT : DEFAULT_HEIGHT), window.innerHeight));
  const error = terminalStore.lastError;
  const [seenError, setSeenError] = useState(error?.at ?? 0);
  const showError = error && error.at > seenError && (!error.sessionId || error.sessionId === props.sessionId) ? error.message : null;
  const opened = terminalStore.lastRequestedOpen;
  // رسالة الرفض تختفي بعد ثواني
  useEffect(() => {
    if (!showError || !error) return;
    const t = setTimeout(() => setSeenError(error.at), 6000);
    return () => clearTimeout(t);
  }, [showError, error?.at]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = () => {
    if (props.disabled || list.filter((t) => !t.exited).length >= MAX_TERMINALS_PER_SESSION) return;
    terminalStore.requestOpen(props.sessionId);
    setSeenError(Date.now());
    // الحجم المبدئي تقريبي؛ الطرفية تقيس نفسها بعد الرسم وترسل الحجم الصحيح
    props.send({ type: "terminal-open", sessionId: props.sessionId, cols: 80, rows: 24 });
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
    if (opened && opened.sessionId === props.sessionId) setActive(opened.terminalId);
  }, [opened?.at]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = list.find((t) => t.id === active) ?? list.at(-1) ?? null;

  const closeTab = (t: TerminalEntry) => {
    if (t.exited) terminalStore.remove(t.id);
    else {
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
    lsSet(HEIGHT_KEY, String(v));
  };

  // سحب الحد العلوي يغيّر الارتفاع
  const onDragStart = (e: React.PointerEvent) => {
    e.preventDefault();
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

  const full = list.filter((t) => !t.exited).length >= MAX_TERMINALS_PER_SESSION;

  const resizer = (
    <div
      className="term-resize"
      role="separator"
      aria-orientation="horizontal"
      aria-label={tx("تغيير ارتفاع الطرفية", "Resize terminal")}
      aria-valuemin={TERMINAL_MIN_HEIGHT}
      aria-valuenow={height}
      tabIndex={0}
      onPointerDown={onDragStart}
      onKeyDown={(e) => {
        if (e.key === "ArrowUp") setHeight(height + 20);
        else if (e.key === "ArrowDown") setHeight(height - 20);
      }}
    />
  );
  const sw = props.seework;
  const SW_BTN = "inline-flex size-6 items-center justify-center rounded-sm text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container hover:text-light-on-surface dark:hover:text-dark-on-surface disabled:opacity-40";

  return (
    <section className={sw ? "term-panel sw-term border-t border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest" : "term-panel"} aria-label={tx("الطرفية", "Terminal")} style={{ height }}>
      {resizer}
      {sw ? (
        <div className="h-8 shrink-0 border-b border-light-outline-variant dark:border-dark-outline-variant px-gutter-md flex items-center justify-between gap-gutter-sm">
          <div className="flex items-center gap-gutter-sm min-w-0">
            <Ms n="terminal" className="text-icon-sm text-light-on-surface-variant dark:text-dark-on-surface-variant" />
            <span className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface">{tx("الطرفية", "Terminal")}</span>
            <div className="flex items-center gap-gutter-xs min-w-0 overflow-x-auto" role="tablist" aria-label={tx("الطرفيات", "Terminals")}>
              {list.map((t, i) => (
                <span key={t.id} className={`inline-flex items-center rounded-sm ${current?.id === t.id ? "bg-light-surface-container-high dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface" : "text-light-on-surface-variant dark:text-dark-on-surface-variant"}`}>
                  <button type="button" role="tab" aria-selected={current?.id === t.id} title={t.shell} onClick={() => setActive(t.id)} className={`px-gutter-sm py-px font-label text-label-sm${t.exited ? " line-through" : ""}`}>
                    {i + 1}
                  </button>
                  <button type="button" aria-label={tx(`إغلاق طرفية ${i + 1}`, `Close terminal ${i + 1}`)} onClick={() => closeTab(t)} className="inline-flex size-5 items-center justify-center rounded-sm hover:bg-light-surface-container dark:hover:bg-dark-surface-container">
                    <Ms n="close" className="text-icon-xs" />
                  </button>
                </span>
              ))}
              <button type="button" aria-label={tx("طرفية جديدة", "New terminal")} title={props.disabled ?? (full ? tx(`الحد ${MAX_TERMINALS_PER_SESSION} طرفيات لكل جلسة`, `Limit is ${MAX_TERMINALS_PER_SESSION} terminals per session`) : tx("طرفية جديدة", "New terminal"))} disabled={!!props.disabled || full} onClick={open} className={SW_BTN}>
                <Ms n="add" className="text-icon-sm" />
              </button>
            </div>
          </div>
          <button type="button" aria-label={tx("إغلاق الطرفية", "Close terminal")} title={tx("إخفاء (Ctrl+`)", "Hide (Ctrl+`)")} onClick={props.onClose} className={SW_BTN}>
            <Ms n="close" className="text-icon-sm" />
          </button>
        </div>
      ) : (
        <div className="term-tabs" role="tablist" aria-label={tx("الطرفيات", "Terminals")}>
          {list.map((t, i) => (
            <div key={t.id} className={`term-tab ${current?.id === t.id ? "on" : ""} ${t.exited ? "ended" : ""}`}>
              <button type="button" role="tab" aria-selected={current?.id === t.id} className="term-tab-btn" onClick={() => setActive(t.id)} title={t.shell}>
                {tx(`طرفية ${i + 1}`, `Terminal ${i + 1}`)}
              </button>
              <button type="button" className="icon-btn small" aria-label={tx(`إغلاق طرفية ${i + 1}`, `Close terminal ${i + 1}`)} onClick={() => closeTab(t)}>
                <IconClose size={14} />
              </button>
            </div>
          ))}
          <button type="button" className="icon-btn small" aria-label={tx("طرفية جديدة", "New terminal")} title={props.disabled ?? (full ? tx(`الحد ${MAX_TERMINALS_PER_SESSION} طرفيات لكل جلسة`, `Limit is ${MAX_TERMINALS_PER_SESSION} terminals per session`) : tx("طرفية جديدة", "New terminal"))} disabled={!!props.disabled || full} onClick={open}>
            <IconPlus size={16} />
          </button>
          <span className="grow" />
          <button type="button" className="icon-btn small" aria-label={tx("إخفاء الطرفية", "Hide terminal")} title={tx("إخفاء (Ctrl+`)", "Hide (Ctrl+`)")} onClick={props.onClose}>
            <IconClose size={16} />
          </button>
        </div>
      )}
      {showError && (
        <p className={sw ? "term-error px-gutter-md py-gutter-xs font-body text-body-sm text-light-error dark:text-dark-error" : "term-error"} role="alert">
          {showError}
        </p>
      )}
      <div className="term-body" dir="ltr" {...{ [TERMINAL_ATTR]: "" }}>
        {list.map((t) => (
          <TerminalView key={t.id} entry={t} visible={current?.id === t.id} send={props.send} />
        ))}
        {!list.length && <p className={sw ? "term-empty font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant" : "term-empty"} dir={isEnglish() ? "ltr" : "rtl"}>{props.disabled ?? tx("جارٍ فتح الطرفية…", "Opening terminal…")}</p>}
      </div>
      {current?.exited && (
        <div className={sw ? "term-ended border-t border-light-outline-variant dark:border-dark-outline-variant px-gutter-md py-gutter-xs flex items-center justify-between font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant" : "term-ended"} role="status">
          <span>{exitLabel(current.exited.code)}</span>
          <button type="button" className={sw ? "rounded-sm bg-light-surface-container dark:bg-dark-surface-container px-gutter-md py-gutter-xs font-label text-label-sm text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high disabled:opacity-40" : "btn small"} disabled={!!props.disabled} title={props.disabled ?? undefined} onClick={() => reopen(current)}>
            {tx("فتح من جديد", "Open again")}
          </button>
        </div>
      )}
    </section>
  );
}
