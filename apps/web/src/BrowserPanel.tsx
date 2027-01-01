import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent } from "react";
import { BROWSER_DEVICES, SEARCH_ENGINES, type BrowserAct, type BrowserDevice, type BrowserSize, type ClientCommand } from "@seework/shared";
import { BrowserCompare } from "./BrowserCompare";
import { BrowserLog } from "./BrowserLog";
import { BrowserMenu, deviceOf, savedSearch } from "./BrowserMenu";
import { ElementCard, PickBox } from "./BrowserPick";
import { browserStore, unsaved, localLinks } from "./browserStore";
import { PageTests, RecordingBar, usePageTests } from "./PageTests";
import { Ms } from "./seework/Ms";
import { IconClose, IconCompare, IconGlobe, IconPick, IconPopOut, IconRetry, IconTurnBack, IconTurnForward } from "./icons";
import { serverText, composerText as tx } from "./composerLocale";
import { EXTERNAL_REL, externalHref } from "./safeUrl";

/** المتصفح المدمج: الصفحة تشتغل في متصفح بالخلفية، وهنا صورتها بس، والضغط والكتابة ينرسلون لها. أو تنفتح في نافذة حقيقية */

export const useBrowserView = (sessionId: string | undefined) => useSyncExternalStore(browserStore.subscribe, () => browserStore.get(sessionId), () => browserStore.get(sessionId));

const mods = (e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);

/** حرف ينكتب: نص بدون Ctrl (وAltGr = Ctrl+Alt يكتب حروفاً) */
export function typedText(e: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean }): string | undefined {
  if (e.key === "Enter") return "\r";
  if ([...e.key].length !== 1 || e.metaKey || (e.ctrlKey && !e.altKey) || (e.altKey && !e.ctrlKey)) return undefined;
  return e.key;
}

const isLocal = (url: string) => /^https?:\/\/(?:localhost|[^/:]+\.localhost|127(?:\.\d+){3}|\[::1\])(?:[:/]|$)/i.test(url);

function errorText(code: string): string {
  if (/CONNECTION_REFUSED|CONNECTION_RESET|EMPTY_RESPONSE/.test(code)) return tx("لا يوجد خادم يرد على هذا العنوان. تأكد من أنه يعمل.", "No server is answering at this address. Check that it’s running.");
  if (code === "crashed") return tx("تعطّلت الصفحة. حدّثها.", "The page crashed. Reload it.");
  if (/NAME_NOT_RESOLVED/.test(code)) return tx("لم يُعثر على العنوان.", "The address wasn’t found.");
  return tx("تعذّر فتح الصفحة.", "The page couldn’t be opened.");
}

const sizes: Record<"browser" | "device", BrowserDevice | null> = { browser: null, device: "phone" };

export function BrowserPanel(props: { sessionId: string; send: (c: ClientCommand) => void; connected: boolean; chatText: () => string; /** عدد عناصر المحادثة: روابطها تنقرا من جديد لما تتحمّل */ chatSize: number; onReport?: (text: string) => void; onClose: () => void; /** صفحتها في القائمة اليسار: «المتصفح» يبدأ بملء اللوحة و«الجهاز» بالجوال، وكل وحدة تتذكر مقاسها */ page?: "browser" | "device" }) {
  const { sessionId, send } = props;
  const view = useBrowserView(sessionId);
  const { state } = view;
  const [address, setAddress] = useState<string | null>(null);
  const [device, setDevice] = useState<BrowserDevice | null>(() => (props.page ? sizes[props.page] : deviceOf(state)));
  useEffect(() => {
    if (props.page) sizes[props.page] = device;
  }, [props.page, device]);
  const [search, setSearch] = useState(savedSearch);
  const [area, setArea] = useState({ width: 0, height: 0 });
  const [opening, setOpening] = useState(false);
  const [shooting, setShooting] = useState(false);
  const [testing, setTesting] = useState(false);
  const { draft } = usePageTests(sessionId);
  // تسجيل بدأ قبل تحديث الواجهة: شريطه يرجع حتى لو قائمة الاختبارات مقفولة
  useEffect(() => {
    if (props.connected && props.onReport) send({ type: "page-tests", sessionId });
  }, [props.connected, sessionId]); // eslint-disable-line react-hooks/exhaustive-deps
  // انتهى التسجيل: القائمة تنفتح على اسم الاختبار
  const recorded = !!draft && !draft.on;
  useEffect(() => {
    if (recorded) setTesting(true);
  }, [recorded]);
  // تعديل ما انحفظ في ملف عنصر: اللوحة ترجع على محرره
  const [picking, setPicking] = useState(() => unsaved(browserStore.get(sessionId).source));
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const links = useMemo(() => (state ? [] : localLinks(props.chatText())), [!state, props.chatSize]); // eslint-disable-line react-hooks/exhaustive-deps
  const live = !!state;

  const act = (a: BrowserAct) => {
    if (a.kind === "reload" || a.kind === "back" || a.kind === "forward") browserStore.patch(sessionId, { error: undefined, ...(state ? { address: state.url } : {}) });
    send({ type: "browser-act", sessionId, act: a });
  };
  const screen = device && BROWSER_DEVICES[device];
  const inWindow = state?.window;
  const size: BrowserSize = { width: screen?.width ?? area.width, height: screen?.height ?? area.height, scale: Math.min(2, Math.max(1, window.devicePixelRatio || 1)), mobile: !!screen?.mobile };

  // نافذة مخفية ما تحتاج صور
  useEffect(() => {
    if (!props.connected) return;
    const tell = () => send({ type: "browser-view", sessionId, on: !document.hidden });
    tell();
    document.addEventListener("visibilitychange", tell);
    return () => {
      document.removeEventListener("visibilitychange", tell);
      send({ type: "browser-view", sessionId, on: false });
    };
  }, [sessionId, props.connected]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const el = stage.current!;
    const measure = () => setArea({ width: Math.floor(el.clientWidth), height: Math.floor(el.clientHeight) });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!live || inWindow || size.width < 200) return;
    if (state!.width === size.width && state!.height === Math.max(200, size.height) && state!.mobile === size.mobile) return;
    const t = setTimeout(() => act({ kind: "resize", ...size }), 150);
    return () => clearTimeout(t);
  }, [live, size.width, size.height, size.mobile]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let last = 0;
    let shown = 0;
    return browserStore.onFrame(sessionId, (data) => {
      const n = ++last;
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      createImageBitmap(new Blob([bytes], { type: "image/jpeg" })).then(
        (img) => {
          const c = canvas.current;
          if (c && n > shown) {
            shown = n;
            if (c.width !== img.width) c.width = img.width;
            if (c.height !== img.height) c.height = img.height;
            c.getContext("2d")!.drawImage(img, 0, 0);
          }
          img.close();
        },
        () => {},
      );
    });
  }, [sessionId]);

  useEffect(() => {
    if (state || view.error) setOpening(false);
  }, [state, view.error]);

  // العجلة: مستمع غير passive عشان المحادثة ما تتمرر معها، ونجمع الحركات في الإطار الواحد
  const wheelRef = useRef<{ x: number; y: number; dx: number; dy: number; mods: number } | null>(null);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 400 : 1;
      const p = point(e);
      const w = wheelRef.current;
      wheelRef.current = { ...p, dx: (w?.dx ?? 0) + e.deltaX * unit, dy: (w?.dy ?? 0) + e.deltaY * unit, mods: mods(e) };
      if (!w)
        requestAnimationFrame(() => {
          const sum = wheelRef.current!;
          wheelRef.current = null;
          act({ kind: "wheel", ...sum });
        });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [live, sessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  const point = (e: { clientX: number; clientY: number }) => {
    const r = canvas.current!.getBoundingClientRect();
    const s = browserStore.get(sessionId).state;
    return { x: Math.round(((e.clientX - r.left) * (s?.width ?? 0)) / (r.width || 1)), y: Math.round(((e.clientY - r.top) * (s?.height ?? 0)) / (r.height || 1)) };
  };
  const button = (e: PointerEvent) => (e.button === 1 ? "middle" : e.button === 2 ? "right" : "left") as "left" | "middle" | "right";
  const clicks = useRef({ at: 0, x: 0, y: 0, n: 0 });
  const move = useRef<BrowserAct | null>(null);
  const moveFrame = useRef(0);

  const open = (url: string, inNew?: boolean) => {
    if (!url.trim() || !props.connected) return;
    browserStore.patch(sessionId, { address: url.trim(), error: undefined });
    setAddress(null);
    if (!state) setOpening(true);
    send({ type: "browser-open", sessionId, url: url.trim(), search, ...(inNew !== undefined ? { window: inNew } : {}), ...size, width: Math.max(200, size.width), height: Math.max(200, size.height) });
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>, event: "down" | "up") => {
    if (picking) {
      // الكتابة ما توصل للصفحة وقت التحديد، والتنقل بـ Tab يبقى للتطبيق
      if (e.key === "Escape" && event === "down") pickMode(false);
      if (e.key !== "Tab") e.preventDefault();
      return;
    }
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape" && e.shiftKey) {
      // مخرج لوحة المفاتيح: باقي الأزرار (حتى Tab) للصفحة
      if (event === "down") field.current?.focus();
      return e.preventDefault();
    }
    // اللصق يوصل من حدث paste
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "v") return;
    e.preventDefault();
    const text = typedText(e);
    act({ kind: "key", event, key: e.key, code: e.code, keyCode: e.keyCode, mods: text && e.ctrlKey ? 0 : mods(e), ...(text && event === "down" ? { text } : {}) });
  };

  // انتهى التصوير: وصلت النتيجة أو سبب الرفض
  useEffect(() => setShooting(false), [view.compare, view.error, live]);
  const shoot = (a: BrowserAct) => {
    browserStore.patch(sessionId, { error: undefined });
    setShooting(true);
    act(a);
  };

  // تحديد عنصر: الماوس يسأل عن العنصر بدل ما يوصل للصفحة
  const sender = useRef(send);
  sender.current = send;
  const clearPick = useCallback(() => {
    // معاينة ما انحفظت: العنصر يرجع لشكله
    if (browserStore.get(sessionId).visual) sender.current({ type: "browser-act", sessionId, act: { kind: "style", edit: null } });
    return browserStore.clearPick(sessionId);
  }, [sessionId]);
  /** false = فيه تعديل ما انحفظ، والمحرر يسأل عنه */
  const pickMode = (on: boolean): boolean => {
    if (!clearPick()) return false;
    setPicking(on);
    if (on) input.current?.focus();
    return true;
  };
  useEffect(() => {
    setPicking(live && !inWindow && unsaved(browserStore.get(sessionId).source));
  }, [live, inWindow, sessionId]);
  useEffect(() => () => {
    if (!unsaved(browserStore.get(sessionId).source)) clearPick();
  }, [sessionId, clearPick]);

  const blocked = externalHref(state?.blocked);
  const fit = screen && area.height ? Math.min(1, area.height / screen.height, area.width / screen.width) : 1;
  const shape = screen ? { width: screen.width * fit, height: screen.height * fit } : { width: "100%", height: "100%" };
  const quote = (text: string) => {
    props.onReport?.(text);
    pickMode(false);
    // المؤشر في آخر الرسالة: المستخدم يكتب طلبه على طول
    requestAnimationFrame(() => {
      const box = document.querySelector<HTMLTextAreaElement>("textarea[data-command-ui]");
      box?.focus();
      box?.setSelectionRange(box.value.length, box.value.length);
      if (box) box.scrollTop = box.scrollHeight;
    });
  };
  const error = view.error ? serverText(view.error) : state?.error ? errorText(state.error) : null;

  return (
    <aside className="browser-panel" aria-label={tx("المتصفح", "Browser")}>
      <form
        className="browser-bar"
        dir="ltr"
        onSubmit={(e) => {
          e.preventDefault();
          open(address ?? view.address);
        }}
      >
        <button type="button" className="icon-btn small" aria-label={tx("رجوع", "Back")} title={tx("رجوع", "Back")} disabled={!state?.canBack} onClick={() => act({ kind: "back" })}>
          <IconTurnBack size={16} />
        </button>
        <button type="button" className="icon-btn small" aria-label={tx("تقدّم", "Forward")} title={tx("تقدّم", "Forward")} disabled={!state?.canForward} onClick={() => act({ kind: "forward" })}>
          <IconTurnForward size={16} />
        </button>
        <button type="button" className="icon-btn small" aria-label={tx("حدّث الصفحة", "Reload")} title={tx("حدّث الصفحة", "Reload")} disabled={!live} onClick={() => act({ kind: "reload" })}>
          <IconRetry size={16} />
        </button>
        <input
          ref={field}
          className="browser-address"
          type="text"
          inputMode="url"
          spellCheck={false}
          autoComplete="off"
          aria-label={tx("عنوان الصفحة أو عبارة للبحث عنها", "Page address or search")}
          placeholder={tx("ابحث أو اكتب عنواناً", "Search or type an address")}
          // الشريط ltr: البحث بالعربي يبقى من اليمين
          dir={(address ?? view.address) ? "auto" : tx("rtl", "ltr")}
          value={address ?? view.address}
          onChange={(e) => setAddress(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={() => live && setAddress(null)}
        />
        {props.onReport && (
          <button type="button" className={`icon-btn small ${picking ? "on" : ""}`} aria-pressed={picking} aria-label={tx("حدد عنصراً واعرض كوده", "Pick an element and see its code")} title={tx("حدد عنصراً واعرض كوده", "Pick an element and see its code")} disabled={!live || !!inWindow || !!view.compare || !props.connected} onClick={() => pickMode(!picking)}>
            <IconPick size={16} />
          </button>
        )}
        <button type="button" className={`icon-btn small ${view.compare ? "on" : ""}`} aria-label={tx("قارن قبل وبعد", "Compare before and after")} title={tx("قارن قبل وبعد", "Compare before and after")} disabled={!live || !!inWindow || !!state!.agent || shooting || !props.connected} onClick={() => {
          if (!pickMode(false)) return;
          shoot({ kind: "compare", reload: false });
        }}>
          <IconCompare size={16} />
        </button>
        {props.onReport && (
          <button type="button" className={`icon-btn small ${testing ? "on" : ""}`} aria-pressed={testing} aria-label={tx("اختبارات المتصفح", "Browser tests")} title={tx("اختبارات المتصفح", "Browser tests")} disabled={!props.connected} onClick={() => setTesting(!testing)}>
            <Ms n="task_alt" className="text-icon-md" />
          </button>
        )}
        <BrowserMenu device={inWindow ? null : device} onDevice={setDevice} search={search} onSearch={setSearch} sizes={!inWindow} />
        {!inWindow && (
          <button type="button" className="icon-btn small" aria-label={tx("افتح في نافذة", "Open in a window")} title={tx("افتح في نافذة: يُحفظ دخولك فيها", "Open in a window: sign-ins there are kept")} disabled={!props.connected || opening || !!state?.agent} onClick={() => {
            if (!pickMode(false)) return;
            open(address?.trim() || view.address || new URL(SEARCH_ENGINES[search].url).origin, true);
          }}>
            <IconPopOut size={16} />
          </button>
        )}
        <button type="button" className="icon-btn small" aria-label={inWindow ? tx("أخفِ اللوحة", "Hide the panel") : tx("أغلق المتصفح", "Close browser")} title={inWindow ? tx("أخفِ اللوحة، وتبقى النافذة", "Hide the panel; the window stays open") : tx("أغلق المتصفح", "Close browser")} onClick={() => {
          if (!inWindow) send({ type: "browser-close", sessionId });
          props.onClose();
        }}>
          <IconClose size={16} />
        </button>
      </form>
      <div className={`browser-progress ${state?.loading || opening || shooting ? "on" : ""}`} role="progressbar" aria-hidden={!(state?.loading || opening || shooting)} aria-label={tx("جارٍ تحميل الصفحة", "Page loading")} />
      {state?.agent && (
        <div className="browser-note agent" role="status">
          <span>{tx("الوكيل يستخدم الصفحة الآن.", "The agent is using this page now.")}</span>
        </div>
      )}
      {/* يبقى بعد الاختيار: اختفاؤه يغيّر مقاس الصفحة، فيتحرك العنصر من تحت مربعه */}
      {picking && (
        <div className="browser-note agent" role="status">
          <span>{view.picked ? tx("هذا كود العنصر المحدد.", "This is the selected element’s code.") : tx("اضغط على العنصر الذي تريد كوده. Esc للخروج.", "Click the element whose code you want. Esc to exit.")}</span>
        </div>
      )}
      {(error || blocked) && (
        <div className="browser-note" role="alert">
          <span>{error ?? tx("حاولت الصفحة فتح موقع لم توافق عليه للوكيل، فأُوقف.", "The page tried to open a site you haven’t approved for the agent, so it was stopped.")}</span>
          {!error && blocked && (
            <a className="btn small" href={externalHref(blocked)} target="_blank" rel={EXTERNAL_REL} title={blocked}>
              {tx("افتحه في متصفحك", "Open in your browser")}
            </a>
          )}
        </div>
      )}
      <RecordingBar sessionId={sessionId} connected={props.connected} send={send} />
      {testing && !draft?.on && <PageTests sessionId={sessionId} connected={props.connected} canRecord={live && !inWindow && !state!.error && isLocal(state!.url)} send={(c) => {
        // الصفحة تاخذ الضغط بعد «سجّل»، مو محدد العناصر
        if (c.type === "page-test-record" && c.on && !pickMode(false)) return;
        send(c);
        if (c.type === "page-test-record" && c.on) input.current?.focus();
      }} onReport={props.onReport ? quote : undefined} onClose={() => setTesting(false)} />}
      {live && view.compare && (
        <BrowserCompare before={view.compare.before} after={view.compare.after} busy={shooting} disabled={!props.connected || !!state!.agent} onCompare={(reload) => shoot({ kind: "compare", reload })} onKeep={() => shoot({ kind: "before" })} onClose={() => browserStore.patch(sessionId, { compare: undefined })} />
      )}
      <div className="browser-stage" ref={stage} {...{ inert: live && view.compare ? ("" as unknown as boolean) : undefined }}>
        {live && inWindow ? (
          <div className="browser-empty">
            <IconPopOut size={28} />
            <strong>{tx(`الصفحة مفتوحة في نافذة ${inWindow}`, `This page is open in a ${inWindow} window`)}</strong>
            <span dir="auto">{state!.title || state!.url}</span>
            <span>{tx("يُحفظ تسجيل دخولك في هذه النافذة، وهي منفصلة عن متصفحك. يمكن للوكيل استخدامها حسب صلاحياته.", "Sign-ins in this window are kept, and it’s separate from your own browser. The agent can use it according to its permissions.")}</span>
            <div className="browser-links">
              <button type="button" className="btn small primary" disabled={!props.connected} onClick={() => act({ kind: "show" })}>{tx("اعرض النافذة", "Show the window")}</button>
              <button type="button" className="btn small" disabled={!props.connected || !!state!.agent} onClick={() => open(state!.url, false)}>{tx("أعدها إلى اللوحة", "Move it back here")}</button>
            </div>
          </div>
        ) : live ? (
          <div className={`browser-page ${picking ? "picking" : ""}`} style={shape}>
            <canvas ref={canvas} role="img" aria-label={state!.title || state!.url} />
            {/* يستقبل الماوس والكتابة (وطرق الإدخال واللصق) بدل الصورة */}
            <textarea
              ref={input}
              className="browser-input"
              aria-label={tx("الصفحة. ما تكتبه يذهب إليها، وShift+Esc يعيدك إلى خانة العنوان", "Page. What you type goes to it; Shift+Esc returns to the address field")}
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              onContextMenu={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                e.preventDefault();
                e.currentTarget.focus();
                if (picking) {
                  cancelAnimationFrame(moveFrame.current);
                  if (e.button === 0) act({ kind: "inspect", ...point(e), pick: true });
                  return;
                }
                e.currentTarget.setPointerCapture(e.pointerId);
                // حركة مؤجلة ما توصل بعد الضغطة
                move.current = null;
                const c = clicks.current;
                const near = e.timeStamp - c.at < 500 && Math.abs(e.clientX - c.x) < 5 && Math.abs(e.clientY - c.y) < 5;
                clicks.current = { at: e.timeStamp, x: e.clientX, y: e.clientY, n: near ? Math.min(3, c.n + 1) : 1 };
                act({ kind: "mouse", event: "down", ...point(e), button: button(e), clicks: clicks.current.n, mods: mods(e), held: true });
              }}
              onPointerUp={(e) => {
                if (picking) return;
                move.current = null;
                act({ kind: "mouse", event: "up", ...point(e), button: button(e), clicks: clicks.current.n, mods: mods(e), held: false });
              }}
              onPointerMove={(e) => {
                const next: BrowserAct = picking ? { kind: "inspect", ...point(e), pick: false } : { kind: "mouse", event: "move", ...point(e), button: "left", clicks: 0, mods: mods(e), held: (e.buttons & 1) === 1 };
                move.current = next;
                cancelAnimationFrame(moveFrame.current);
                moveFrame.current = requestAnimationFrame(() => {
                  const m = move.current;
                  move.current = null;
                  if (m) act(m);
                });
              }}
              onKeyDown={(e) => onKey(e, "down")}
              onKeyUp={(e) => onKey(e, "up")}
              onCompositionEnd={(e) => {
                if (e.data) act({ kind: "text", text: e.data });
                e.currentTarget.value = "";
              }}
              onInput={(e) => {
                // نص وصل بدون ضغط أزرار: إملاء صوتي، أو لوحة الإيموجي
                if ((e.nativeEvent as InputEvent).isComposing) return;
                if (e.currentTarget.value) act({ kind: "text", text: e.currentTarget.value });
                e.currentTarget.value = "";
              }}
              onPaste={(e) => {
                e.preventDefault();
                const text = e.clipboardData.getData("text/plain");
                if (text) act({ kind: "text", text: text.slice(0, 60_000) });
              }}
            />
            {picking && !state!.dialog && (
              <PickBox width={state!.width} height={state!.height} hover={view.hover} picked={view.visual ? undefined : view.picked} />
            )}
            {state!.dialog && <PageDialog key={state!.dialog.message} dialog={state!.dialog} onAnswer={(accept, text) => act({ kind: "dialog", accept, ...(text !== undefined ? { text } : {}) })} />}
          </div>
        ) : (
          <div className="browser-empty">
            <IconGlobe size={28} />
            <strong>{opening ? tx("جارٍ فتح المتصفح…", "Opening the browser…") : tx("متصفح SeeWork", "SeeWork browser")}</strong>
            {!opening && links.length > 0 && (
              <div className="browser-links">
                {links.map((u) => (
                  <button key={u} type="button" className="btn small" dir="ltr" disabled={!props.connected} onClick={() => open(u)}>
                    {u.replace(/^https?:\/\//, "")}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {/* المتصفح انقفل وفيه تعديل ما انحفظ: المحرر يبقى ظاهر لين يقرر المستخدم */}
        {view.picked && (live ? picking : !!view.source?.open) && (
          <ElementCard
            key={view.picked.selector}
            sessionId={sessionId}
            url={state?.url ?? view.address}
            el={view.picked}
            source={view.source}
            visual={view.visual}
            low={!!state && view.picked.box.y + view.picked.box.height / 2 < state.height / 2}
            local={!state || isLocal(state.url)}
            connected={props.connected}
            send={send}
            onQuote={quote}
            onClose={() => {
              if (clearPick()) input.current?.focus();
            }}
          />
        )}
      </div>
      {live && !inWindow && <BrowserLog url={state!.url} messages={view.messages} requests={view.requests} onReport={props.onReport} />}
    </aside>
  );
}

function PageDialog(props: { dialog: { kind: string; message: string; value?: string }; onAnswer: (accept: boolean, text?: string) => void }) {
  const [text, setText] = useState(props.dialog.value ?? "");
  const { kind } = props.dialog;
  const prompt = kind === "prompt";
  return (
    <form
      className="browser-dialog"
      role="alertdialog"
      aria-label={tx("رسالة من الصفحة", "Message from the page")}
      onSubmit={(e) => {
        e.preventDefault();
        props.onAnswer(true, prompt ? text : undefined);
      }}
    >
      <small>{tx("رسالة من الصفحة", "Message from the page")}</small>
      <p dir="auto">{kind === "beforeunload" ? tx("هل تريد مغادرة الصفحة؟ قد تضيع تعديلاتك فيها.", "Leave the page? Changes you made in it may be lost.") : props.dialog.message}</p>
      {prompt && <input type="text" dir="auto" autoFocus aria-label={tx("ردك", "Your answer")} value={text} onChange={(e) => setText(e.target.value)} />}
      <div className="browser-dialog-actions">
        <button type="submit" className="btn small primary" autoFocus={!prompt}>
          {tx("موافق", "OK")}
        </button>
        {kind !== "alert" && (
          <button type="button" className="btn small" onClick={() => props.onAnswer(false)}>
            {tx("إلغاء", "Cancel")}
          </button>
        )}
      </div>
    </form>
  );
}
