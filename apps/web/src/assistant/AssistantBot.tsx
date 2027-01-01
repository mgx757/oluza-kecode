import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ClientCommand, ModelChoice, SessionInfo } from "@seework/shared";
import { appRequestText } from "../appControl";
import { useArmed } from "../armDelay";
import { composerText as tx, serverText } from "../composerLocale";
import type { FeedItem } from "../feedState";
import { Markdown } from "../Markdown";
import { lsGet, lsSet } from "../sessionUi";
import { Ms } from "../seework/Ms";
import { botMood, botRows, jokes, mayPrank, moodLabel, nextPrank, stepText, suggestions, working, type BotRow, type Prank } from "./model";
import { brainModels, brainStart, savedBrain, saveBrain } from "./brain";
import { Orb, type Mood } from "./orb";
import { botPrefs, setBotPref, useBotPrefs } from "./prefs";
import "./assistant.css";

/**
 * مساعد SeeWork العائم: محادثة سريعة محفوظة بأدوات إدارة التطبيق (seework_app وغيرها)، وملامحه من حالتها.
 * القرارات للمستخدم دائماً: بطاقة السماح هنا أو في المحادثة الكاملة، وهو ما يوافق عن نفسه.
 * الكرة تطفو فوق كل الصفحات: تتابع المؤشر، وتنسحب وتنرمي وتلصق بأقرب جانب، وتنام لو انتركت.
 * الضغط يفتح النافذة، والكرة تطير وتجلس على حافتها.
 */
/** مقاس الرسم والكرة نصه تقريباً. العائمة تنعرض مصغّرة، والحجم الكامل لما تجلس على النافذة */
const SIZE = 164;
const FLOAT_SCALE = 0.6;
const HOME_KEY = "seework.assistant.home";
const HELLO_KEY = "seework.assistant.hello";
const SESSION_KEY = "seework.assistant.session";
const NO_FEED: FeedItem[] = [];
const PANEL = { width: 392, height: 620, gap: 24 };
const SLEEP_AFTER = 45_000;
/** أقرب مسافة لمركز الكرة من حافة الشاشة */
const EDGE = 30;

type Side = "left" | "right";
interface Home { side: Side; y: number }

export interface AssistantProps {
  sessions: Record<string, SessionInfo>;
  feeds: Record<string, FeedItem[]>;
  loaded: Record<string, true>;
  connected: boolean;
  /** محادثات تنتظر قرار المستخدم: وقتها ما يمزح */
  waiting: boolean;
  send: (cmd: ClientCommand) => boolean;
  sendPrompt: (sessionId: string, text: string) => Promise<void>;
  /** يبدأ محادثة المساعد برسالتها ويرجّع معرّفها؛ يرمي لو ما فيه وكيل جاهز */
  start: (text: string) => Promise<string | undefined>;
  /** نماذج محرّك HUOM؛ فاضية = ما فيه مزوّد ولا نموذج على الجهاز */
  models: readonly ModelChoice[];
  loadHistory: (sessionId: string) => void;
  openChat: (sessionId: string) => void;
}

function storedHome(): Home {
  try {
    const v = JSON.parse(lsGet(HOME_KEY) ?? "null") as Partial<Home> | null;
    if (v && (v.side === "left" || v.side === "right") && typeof v.y === "number" && v.y >= 0 && v.y <= 1) return { side: v.side, y: v.y };
  } catch { /* تالف: المكان الأساسي */ }
  return { side: "left", y: 0.68 };
}
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const homePoint = (h: Home) => ({ x: h.side === "left" ? 38 : window.innerWidth - 38, y: clamp(h.y * window.innerHeight, 50, window.innerHeight - 50) });
function panelBox(side: Side) {
  const width = Math.min(PANEL.width, window.innerWidth - 32), height = Math.min(PANEL.height, window.innerHeight - 130);
  return { width, height, left: side === "left" ? PANEL.gap : window.innerWidth - width - PANEL.gap, top: window.innerHeight - height - PANEL.gap };
}

export default function AssistantBot(props: AssistantProps) {
  const [sessionId, setSessionId] = useState(() => lsGet(SESSION_KEY) ?? "");
  const session = sessionId ? props.sessions[sessionId] : undefined;
  const feed = (session && props.feeds[sessionId]) || NO_FEED;
  const live = useMemo(() => botMood(session, feed), [session, feed]);
  const prefs = useBotPrefs();
  const [sending, setSending] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const orb = useRef<Orb | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  /** كلامه برا الكرة، فما يصغر معها */
  const speech = useRef<HTMLDivElement>(null);
  const [home] = useState(storedHome);
  /** حركة الكرة برا React: تتغيّر 60 مرة في الثانية */
  const body = useRef({ ...homePoint(home), vx: 0, vy: 0, scale: FLOAT_SCALE, side: home.side, homeY: home.y, drag: false, flung: false, grabX: 0, grabY: 0, mx: -9999, my: -9999, /** آخر حركة للمؤشر */ seen: -Infinity, touched: performance.now(), /** مزحة جارية ووقت نهايتها */ prank: null as { kind: Prank; until: number } | null });
  const [open, setOpen] = useState(false);
  const [side, setSide] = useState<Side>(home.side);
  const [mood, setMood] = useState<Mood>("idle");
  const [bubble, setBubble] = useState<string | null>(null);
  const openRef = useRef(open);
  const liveRef = useRef(live);
  liveRef.current = live;
  const moodRef = useRef(mood);
  openRef.current = open;
  moodRef.current = mood;
  if (orb.current) orb.current.mood = mood;

  const say = useCallback((text: string, ms = 3200) => {
    setBubble(text);
    window.setTimeout(() => setBubble((b) => (b === text ? null : b)), ms);
  }, []);
  const wake = useCallback(() => {
    body.current.touched = performance.now();
    if (moodRef.current !== "sleep") return;
    setMood("idle");
    orb.current?.bounce(0.8);
    say(tx("استيقظت. كيف أساعدك؟", "I’m up. How can I help?"));
  }, [say]);

  // ملامحه من محادثته. انتهى الشغل: يفرح لحظات، ولو نافذته مقفولة يبلّغ
  const before = useRef<Mood | null>(null);
  useEffect(() => {
    const was = before.current;
    before.current = live;
    if (live) {
      body.current.prank = null;
      body.current.touched = performance.now();
      setMood(live);
      if (!openRef.current && live !== was) {
        if (live === "alert") say(tx("أحتاج إلى قرارك.", "I need your decision."), 8000);
        if (live === "error" && was) say(tx("واجهت مشكلة. اضغطني لترى السبب.", "I hit a problem. Press me to see why."), 6000);
      }
      return;
    }
    if (!was) return;
    if (was !== "think" && was !== "work") return setMood("idle");
    setMood("happy");
    orb.current?.burst(30);
    if (!openRef.current) say(tx("انتهيت. اضغطني لترى الرد.", "All done. Press me to see the reply."), 6000);
    const t = window.setTimeout(() => setMood((m) => (m === "happy" ? "idle" : m)), 3200);
    return () => window.clearTimeout(t);
  }, [live, say]);

  // المزاح: نادر، وما يجي والمستخدم يكتب أو فيه قرار ينتظره، وينطفي من قائمته أو من الإعدادات
  const quiet = props.waiting || !props.connected;
  const quietRef = useRef(quiet);
  quietRef.current = quiet;
  useEffect(() => {
    if (!prefs.jokes) return;
    let timer = 0;
    const plan = () => {
      timer = window.setTimeout(() => {
        if (!quietRef.current && !openRef.current && !body.current.drag && (moodRef.current === "idle" || moodRef.current === "sleep") && mayPrank(document)) play();
        plan();
      }, nextPrank());
    };
    const play = () => {
      const b = body.current, o = orb.current;
      if (!o) return;
      setMood("idle");
      b.touched = performance.now();
      const kinds: Prank[] = o.still ? ["line"] : ["line", "line", "peek", "cross", /* مؤشر واقف ما يُلحق */ performance.now() - b.seen < 20_000 ? "chase" : "peek"];
      const kind = kinds[Math.floor(Math.random() * kinds.length)]!;
      const list = jokes();
      if (kind === "line") {
        o.bounce(0.9);
        return say(list[Math.floor(Math.random() * list.length)]!, 5200);
      }
      b.prank = { kind, until: performance.now() + (kind === "peek" ? 2600 : 4200) };
      if (kind === "peek") say(tx("حاول أن تجدني.", "Try to find me."), 1500);
      if (kind === "chase") say(tx("أين يذهب هذا المؤشر؟", "Where’s that pointer going?"), 2600);
      if (kind === "cross") say(tx("أجرّب الإطلالة من هناك.", "Checking the view from over there."), 2600);
    };
    plan();
    return () => window.clearTimeout(timer);
  }, [prefs.jokes, say]);

  // الرسم والحركة
  useEffect(() => {
    const o = (orb.current = new Orb(canvas.current!, SIZE));
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    const setCalm = () => { o.still = calm.matches; };
    setCalm();
    calm.addEventListener("change", setCalm);
    const theme = new MutationObserver(() => o.readColors());
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-palette", "data-design"] });
    let frame = 0, skip = 0, last = performance.now();
    const loop = (now: number) => {
      frame = requestAnimationFrame(loop);
      const b = body.current;
      if (b.prank && (now > b.prank.until || b.drag || openRef.current)) {
        const ended = b.prank.kind;
        b.prank = null;
        o.bounce(1);
        if (ended === "peek" && !b.drag && !openRef.current) say(tx("ها أنا!", "Here I am!"), 1800);
      }
      // بدأ يكتب أو انتظره قرار وسط المزحة: يرجع مكانه بهدوء، بدون كلام ولا نطة
      if (b.prank && (quietRef.current || !mayPrank(document))) {
        b.prank = null;
        setBubble(null);
      }
      // وهو يلحق المؤشر ما ياخذ ضغطات المستخدم
      if (button.current) button.current.style.pointerEvents = b.prank?.kind === "chase" ? "none" : "";
      const resting = !b.prank && !b.drag && !openRef.current && o.near === 0 && Math.hypot(b.vx, b.vy) < 4 && (moodRef.current === "idle" || moodRef.current === "sleep");
      // هادية: نص الصور بس، فما تستهلك المعالج وهي واقفة
      if (resting && ++skip % (moodRef.current === "sleep" ? 3 : 2)) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      let tx0: number, ty0: number, k = 130, c = 13;
      if (b.drag) {
        tx0 = b.mx - b.grabX; ty0 = b.my - b.grabY; k = 620; c = 40;
      } else if (openRef.current) {
        const p = panelBox(b.side);
        tx0 = p.left + p.width / 2; ty0 = p.top + 2; k = 150; c = 17;
      } else {
        const across = b.prank?.kind === "cross";
        const h = homePoint({ side: across ? (b.side === "left" ? "right" : "left") : b.side, y: b.homeY });
        tx0 = h.x; ty0 = h.y;
        if (across) k = 26, c = 9;
        // يختبي ورا الحافة ثم يطل
        if (b.prank?.kind === "peek") tx0 = b.side === "left" ? -46 : window.innerWidth + 46;
        // يمشي ورا المؤشر ويوقف قبله بمسافة
        if (b.prank?.kind === "chase" && b.mx > 0) {
          const d = Math.max(1, Math.hypot(b.mx - b.x, b.my - b.y)), stop = Math.max(0, d - 90) / d;
          tx0 = b.x + (b.mx - b.x) * stop; ty0 = b.y + (b.my - b.y) * stop; k = 30; c = 10;
        }
      }
      // خطوات صغيرة: النابض القوي ما ينفجر لو تأخرت الصورة
      for (let i = 0; i < 4; i++) {
        const s = dt / 4;
        b.vx += ((tx0 - b.x) * k - b.vx * c) * s;
        b.vy += ((ty0 - b.y) * k - b.vy * c) * s;
        b.x += b.vx * s;
        b.y += b.vy * s;
        if (b.drag || b.prank?.kind === "peek") continue;
        // حواف الشاشة جدران: يرتد منها وينضغط
        const x = clamp(b.x, EDGE, window.innerWidth - EDGE), y = clamp(b.y, EDGE, window.innerHeight - EDGE);
        if (x !== b.x || y !== b.y) {
          const hit = Math.hypot(b.vx, b.vy);
          if (x !== b.x) b.vx *= -0.45;
          if (y !== b.y) b.vy *= -0.45;
          b.x = x;
          b.y = y;
          if (hit > 420) {
            o.bounce(Math.min(1.3, hit / 1100));
            o.ripple();
            b.flung = false;
          }
        }
      }
      if (b.flung && Math.abs(tx0 - b.x) < 10) {
        b.flung = false;
        o.bounce(1.1);
        o.ripple();
      }
      b.scale += ((openRef.current ? 1 : FLOAT_SCALE + (b.drag ? 0.06 : o.near * 0.08)) - b.scale) * (1 - Math.exp(-dt * 9));
      const dx = b.mx - b.x, dy = b.my - b.y, far = Math.hypot(dx, dy);
      // المؤشر ما تحرّك من زمان: يتفرّج حوله بدل ما يثبّت نظرته
      const bored = now - b.seen > 6000;
      o.look = bored ? { x: Math.sin(now / 1700) * 0.55 + Math.sin(now / 730) * 0.15, y: Math.sin(now / 2300) * 0.3 } : { x: clamp(dx / 240, -1, 1), y: clamp(dy / 240, -1, 1) };
      o.near = b.drag ? 1 : clamp(1 - (far - 20) / 110, 0, 1);
      // مستمع: ينظر لمربع الكتابة تحته
      if (moodRef.current === "listen") o.look = { x: Math.sin(now / 500) * 0.35, y: 0.95 };
      o.velocity = { x: b.vx, y: b.vy };
      if (moodRef.current === "idle" && !openRef.current && now - b.touched > SLEEP_AFTER) setMood("sleep");
      const bob = o.still || b.drag ? 0 : Math.sin(now / 620) * (openRef.current ? 2.5 : 3.5);
      wrap.current!.style.transform = `translate3d(${b.x - SIZE / 2}px, ${b.y - SIZE / 2 + bob}px, 0) scale(${b.scale})`;
      if (speech.current) speech.current.style.transform = `translate3d(${b.x + (b.side === "left" ? 34 : -34)}px, ${b.y - 30 + bob}px, 0)`;
      o.tick(dt);
    };
    frame = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(frame);
      theme.disconnect();
      calm.removeEventListener("change", setCalm);
      orb.current = null;
    };
  }, [say]);

  // المؤشر في كل الصفحة، والتمسيح (رايح جاي فوقها) يفرحها
  useEffect(() => {
    let turns: number[] = [], lastX = 0, lastDir = 0;
    const move = (e: PointerEvent) => {
      const b = body.current;
      const dir = Math.sign(e.clientX - lastX);
      lastX = e.clientX;
      b.mx = e.clientX;
      b.my = e.clientY;
      b.seen = performance.now();
      const far = Math.hypot(b.mx - b.x, b.my - b.y);
      if (far < 220 && !b.prank) wake();
      if (b.drag || far > 30 || !dir || dir === lastDir) return;
      lastDir = dir;
      const now = performance.now();
      turns = [...turns.filter((t) => now - t < 1100), now];
      if (turns.length < 5 || moodRef.current !== "idle") return;
      turns = [];
      setMood("happy");
      orb.current?.burst(14);
      say(tx("هذا لطيف!", "That’s nice!"), 1800);
      window.setTimeout(() => setMood((m) => (m === "happy" ? "idle" : m)), 1900);
    };
    window.addEventListener("pointermove", move);
    return () => window.removeEventListener("pointermove", move);
  }, [say, wake]);

  // التحية أول مرة بس، مو مع كل تشغيل
  useEffect(() => {
    if (lsGet(HELLO_KEY) === "1") return;
    const hello = window.setTimeout(() => {
      lsSet(HELLO_KEY, "1");
      say(tx("مرحبًا! أنا مساعدك في SeeWork. اضغطني، أو اسحبني أينما تريد.", "Hi! I’m your SeeWork assistant. Press me, or drag me anywhere."), 6000);
    }, 1100);
    return () => window.clearTimeout(hello);
  }, [say]);

  const toggle = useCallback((next: boolean) => {
    orb.current?.bounce(1);
    orb.current?.ripple();
    if (next) orb.current?.burst(18);
    setBubble(null);
    setSide(body.current.side);
    setOpen(next);
    body.current.prank = null;
    if (!next) {
      if (!liveRef.current) setMood("idle");
      button.current?.focus({ preventScroll: true });
    }
  }, []);

  // سحب ورمي. ضغطة بدون حركة = فتح وقفل، وضغطات كثيرة ورا بعض تدوّخه
  const press = useRef({ x: 0, y: 0, moved: false, pokes: [] as number[] });
  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    const b = body.current;
    e.currentTarget.setPointerCapture(e.pointerId);
    Object.assign(press.current, { x: e.clientX, y: e.clientY, moved: false });
    Object.assign(b, { grabX: e.clientX - b.x, grabY: e.clientY - b.y, mx: e.clientX, my: e.clientY });
    orb.current?.bounce(-0.45);
    wake();
  };
  const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId) || openRef.current) return;
    if (Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 6) {
      press.current.moved = true;
      body.current.drag = true;
      setBubble(null);
    }
  };
  const onPointerUp = () => {
    const b = body.current;
    if (!b.drag) return;
    b.drag = false;
    b.vx = clamp(b.vx, -2600, 2600);
    b.vy = clamp(b.vy, -2600, 2600);
    const speed = Math.hypot(b.vx, b.vy);
    b.side = b.x + b.vx * 0.22 < window.innerWidth / 2 ? "left" : "right";
    b.homeY = clamp((b.y + b.vy * 0.22) / window.innerHeight, 0.12, 0.88);
    b.flung = speed > 500;
    if (speed > 2200) say(tx("رحلة ممتعة!", "What a ride!"), 1800);
    lsSet(HOME_KEY, JSON.stringify({ side: b.side, y: b.homeY }));
  };
  const onClick = () => {
    const p = press.current;
    if (p.moved) {
      p.moved = false;
      return;
    }
    const now = performance.now();
    p.pokes = [...p.pokes.filter((t) => now - t < 1700), now];
    if (p.pokes.length >= 5) {
      p.pokes = [];
      orb.current?.makeDizzy();
      setOpen(false);
      say(tx("مهلًا… أشعر بالدوار.", "Whoa… I feel dizzy."), 2400);
      return;
    }
    toggle(!openRef.current);
  };

  return (
    <div className="bot" data-open={open || undefined}>
      {open && (
        <BotPanel
          {...props}
          side={side}
          mood={mood}
          onTyping={(on) => !live && setMood(on ? "listen" : "idle")}
          onClose={() => toggle(false)}
          session={session}
          feed={feed}
          jokes={prefs.jokes}
          sending={sending}
          setSending={setSending}
          onSession={(id) => {
            setSessionId(id);
            lsSet(SESSION_KEY, id);
          }}
        />
      )}
      <div ref={wrap} className="bot-orb" style={{ width: SIZE, height: SIZE }}>
        <canvas ref={canvas} aria-hidden="true" />
        <button
          ref={button}
          type="button"
          className="bot-hit"
          aria-label={tx("مساعد SeeWork", "SeeWork assistant")}
          aria-expanded={open}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onClick={onClick}
        />
      </div>
      <div ref={speech} className="bot-speech">
        {bubble && !open && <p key={bubble} role="status" className="bot-bubble" data-side={body.current.side}>{bubble}</p>}
      </div>
    </div>
  );
}

interface PanelProps extends AssistantProps {
  side: Side;
  mood: Mood;
  session: SessionInfo | undefined;
  feed: FeedItem[];
  jokes: boolean;
  /** رسالة انرسلت وما رجعت من الخادم بعد. عند الأب: قفل النافذة وفتحها ما يبدأ محادثة ثانية */
  sending: string | null;
  setSending: (text: string | null) => void;
  onTyping: (on: boolean) => void;
  onSession: (id: string) => void;
  onClose: () => void;
}

function BotPanel(props: PanelProps) {
  const { session, feed, connected, loaded, loadHistory, onClose, onTyping, sending, setSending } = props;
  const [box, setBox] = useState(() => panelBox(props.side));
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [menu, setMenu] = useState<"open" | "hide" | "brain" | null>(null);
  const [brain, setBrain] = useState(savedBrain);
  const input = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const running = working(session?.status);
  const rows = useMemo(() => botRows(feed, !!running), [feed, running]);
  const needsHistory = !!session && connected && !loaded[session.id];

  useEffect(() => {
    const fit = () => setBox(panelBox(props.side));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [props.side]);
  useEffect(() => input.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    if (needsHistory) loadHistory(session!.id);
  }, [needsHistory, session?.id, loadHistory]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = list.current;
    el?.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [rows, sending, problem]);

  const submit = (raw: string) => {
    const value = raw.trim();
    if (!value || running || sending !== null) return;
    setText("");
    setProblem(null);
    setSending(value);
    onTyping(false);
    const sent = session ? props.sendPrompt(session.id, value) : props.start(value).then((id) => void (id && props.onSession(id)));
    sent.catch((err: unknown) => {
      setProblem(err instanceof Error ? err.message : String(err));
      // النص يرجع للمربع، إلا لو بدأ يكتب غيره
      setText((t) => t || value);
    }).finally(() => setSending(null));
  };
  const pick = (run: () => void) => () => {
    setMenu(null);
    run();
  };
  const busy = running || sending !== null;
  const chooseBrain = (v: string) => pick(() => {
    // القائمة مفتوحة وبدأت رسالة: المحادثة اللي تنشأ الحين على الاختيار السابق
    if (busy) return;
    const next = brainStart(v, props.models);
    // ما وصل للخادم (منقطع): الاختيار ما ينحفظ، وإلا القائمة تقول نموذجاً والمحادثة على غيره
    if (session && next?.engine === session.engine && !props.send({ type: "set-model", sessionId: session.id, model: next.model })) return setProblem(tx("لم يتغيّر النموذج. انتظر عودة الاتصال ثم حاول مرة أخرى.", "The model wasn't changed. Wait for the connection, then try again."));
    setBrain(v);
    saveBrain(v);
    if (!session || next?.engine === session.engine) return;
    // محرّك ثاني: المحادثة الحالية تبقى في القائمة، والرسالة الجاية تبدأ محادثة جديدة
    if (next || session.engine === "huom") props.onSession("");
  });

  return (
    <section
      role="dialog"
      aria-label={tx("مساعد SeeWork", "SeeWork assistant")}
      className="bot-panel"
      data-side={props.side}
      data-mood={props.mood}
      style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        if (menu) setMenu(null);
        else onClose();
      }}
    >
      <header className="bot-head">
        <button type="button" className="bot-close bot-more" aria-label={tx("خيارات المساعد", "Assistant options")} aria-haspopup="menu" aria-expanded={menu === "open"} onClick={() => setMenu(menu ? null : "open")}><Ms n="more_horiz" className="text-icon-xl" /></button>
        <button type="button" className="bot-close" aria-label={tx("إغلاق المساعد", "Close the assistant")} title={tx("إغلاق", "Close")} onClick={onClose}><Ms n="expand_more" className="text-icon-xl" /></button>
        <h2>{tx("مساعد SeeWork", "SeeWork assistant")}</h2>
        <p role="status">{sending !== null && !running ? tx("يرسل…", "Sending…") : moodLabel(props.mood)}</p>
        {menu === "open" && (
          <div className="bot-menu" role="menu">
            {session && <button type="button" role="menuitem" disabled={busy} onClick={pick(() => props.onSession(""))}><Ms n="add" className="text-icon-lg" />{tx("محادثة جديدة", "New conversation")}</button>}
            {session && <button type="button" role="menuitem" onClick={pick(() => { props.openChat(session.id); onClose(); })}><Ms n="open_in_new" className="text-icon-lg" />{tx("افتح المحادثة الكاملة", "Open the full chat")}</button>}
            <button type="button" role="menuitem" disabled={busy} onClick={() => { setMenu("brain"); props.send({ type: "providers-check" }); }}><Ms n="memory" className="text-icon-lg" />{tx("النموذج", "Model")}</button>
            <button type="button" role="menuitemcheckbox" aria-checked={props.jokes} onClick={pick(() => setBotPref("jokes", !botPrefs().jokes))}><Ms n={props.jokes ? "check" : "close"} className="text-icon-lg" />{props.jokes ? tx("المزاح مفعّل", "Playful mode is on") : tx("المزاح متوقف", "Playful mode is off")}</button>
            <button type="button" role="menuitem" onClick={() => setMenu("hide")}><Ms n="visibility_off" className="text-icon-lg" />{tx("إخفاء المساعد", "Hide the assistant")}</button>
          </div>
        )}
        {menu === "brain" && <BrainMenu models={props.models} brain={brain} choose={chooseBrain} />}
        {menu === "hide" && (
          <div className="bot-menu bot-confirm" role="group" aria-label={tx("إخفاء المساعد", "Hide the assistant")}>
            <p>{tx("سيختفي المساعد من كل الصفحات، وتبقى محادثته. تعيده من الإعدادات، في قسم «عام والمظهر».", "The assistant leaves every page and its chat stays. Bring it back from Settings, under General and appearance.")}</p>
            <div>
              <button type="button" onClick={() => setBotPref("visible", false)}>{tx("إخفاء", "Hide")}</button>
              <button type="button" onClick={() => setMenu(null)}>{tx("إلغاء", "Cancel")}</button>
            </div>
          </div>
        )}
      </header>

      <div className="bot-feed" ref={list}>
        {!rows.length && sending === null && !needsHistory && (
          <div className="bot-start">
            <strong>{tx("كيف أساعدك في SeeWork؟", "What should I do in SeeWork?")}</strong>
            <p>{tx("أدير المهام والمشاريع والمحادثات والتذكيرات. اطلب بكلامك المعتاد، ولن أحذف شيئًا دون موافقتك.", "I manage tasks, projects, chats and reminders. Just ask in your own words. I won’t delete anything without your approval.")}</p>
            <ul>
              {suggestions().map((s, i) => (
                <li key={s.text} style={{ animationDelay: `${120 + i * 55}ms` }}>
                  <button type="button" disabled={!connected} onClick={() => submit(s.text)}>
                    <Ms n={s.icon} className="text-icon-lg" />
                    <span>{s.text}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {rows.map((r) => <Row key={r.key} row={r} send={props.send} sessionId={session!.id} onFull={() => { props.openChat(session!.id); onClose(); }} />)}
        {sending !== null && rows.flatMap((r) => (r.who === "me" ? [r.text] : [])).at(-1) !== sending && <p className="bot-me" dir="auto">{sending}</p>}
        {problem && <p className="bot-error" role="alert">{serverText(problem)}</p>}
      </div>

      <form className="bot-write" onSubmit={(e) => { e.preventDefault(); submit(text); }}>
        <textarea
          ref={input}
          rows={1}
          value={text}
          dir={text ? "auto" : undefined}
          aria-label={tx("اكتب للمساعد", "Write to the assistant")}
          placeholder={connected ? tx("اطلب أي شيء في التطبيق", "Ask for anything in the app") : tx("بانتظار الاتصال…", "Waiting for the connection…")}
          onChange={(e) => {
            setText(e.target.value);
            onTyping(!!e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            submit(text);
          }}
        />
        {running
          ? <button type="button" aria-label={tx("إيقاف", "Stop")} title={tx("إيقاف", "Stop")} onClick={() => session && props.send({ type: "interrupt", sessionId: session.id })}><Ms n="stop" className="text-icon-lg" /></button>
          : <button type="submit" aria-label={tx("إرسال", "Send")} disabled={!text.trim() || busy || !connected}><Ms n="arrow_upward" className="text-icon-lg" /></button>}
      </form>
    </section>
  );
}

function Row({ row, sessionId, send, onFull }: { row: BotRow; sessionId: string; send: AssistantProps["send"]; onFull: () => void }) {
  if (row.who === "steps") return (
    <ol className="bot-steps">
      {row.items.map((item, i) => {
        const done = row.done || i < row.items.length - 1;
        return <li key={i} data-done={done || undefined}><i aria-hidden="true">{done && <Ms n="check" className="text-icon-sm" />}</i><span dir="auto">{item}</span></li>;
      })}
    </ol>
  );
  if (row.who === "ask") return <AskCard item={row.item} sessionId={sessionId} send={send} />;
  if (row.who === "full") return (
    <div className="bot-ask">
      <strong>{row.what === "edit" ? tx("يريد تعديل ملف", "It wants to edit a file") : row.what === "delegation" ? tx("يريد الاستعانة بوكيل آخر", "It wants to ask another agent for help") : tx("لديه سؤال لك", "It has a question for you")}</strong>
      <div><button type="button" className="yes" onClick={onFull}>{tx("افتح المحادثة الكاملة", "Open the full chat")}</button></div>
    </div>
  );
  if (row.who === "error") return <p className="bot-error" role="alert">{serverText(row.text)}</p>;
  if (row.who === "me") return <p className="bot-me" dir="auto">{row.text}</p>;
  return <div className="bot-say"><Markdown text={row.text} /></div>;
}

/** موافقة على طلب: نفس قرار بطاقة المحادثة، وما تنضغط أول ما تطلع */
function AskCard({ item, sessionId, send }: { item: Extract<FeedItem, { kind: "request" }>; sessionId: string; send: AssistantProps["send"] }) {
  const { request } = item;
  const open = item.state === "pending" && !item.submitted;
  const armed = useArmed(open, item.key);
  const app = request.tool === "seework_app" ? appRequestText(request.input, tx) : null;
  const detail = typeof request.input.command === "string" ? request.input.command : app ? "" : JSON.stringify(request.input, null, 2);
  const decide = (type: "approve" | "reject") => () => void (armed && send({ type, sessionId, id: item.key }));
  const answer = item.state === "approved" || item.submitted ? tx("سُمح به", "Allowed") : item.state === "rejected" ? tx("رُفض", "Declined") : tx("أُلغي", "Cancelled");
  return (
    <div className="bot-ask" data-answer={open ? undefined : item.state}>
      <strong>{app?.head ?? stepText(request.tool, "")}</strong>
      {app && <p dir="auto">{app.body}</p>}
      {typeof request.input.message === "string" && <p dir="auto">{request.input.message}</p>}
      {detail && <code dir="ltr">{detail}</code>}
      {open ? (
        <div>
          <button type="button" className="yes" aria-disabled={!armed} onClick={decide("approve")}>{tx("اسمح", "Allow")}</button>
          <button type="button" aria-disabled={!armed} onClick={decide("reject")}>{tx("ارفض", "Decline")}</button>
        </div>
      ) : <span className="bot-answered">{item.submitted && item.state === "pending" ? tx("أُرسل قرارك", "Your answer was sent") : answer}</span>}
    </div>
  );
}

/** من يشغّل المساعد: تلقائي، أو آخر وكيل، أو نموذج بعينه */
function BrainMenu({ models, brain, choose }: { models: readonly ModelChoice[]; brain: string; choose: (v: string) => () => void }) {
  const [query, setQuery] = useState("");
  const all = brainModels(models, "");
  const shown = brainModels(models, query);
  const row = (value: string, label: string, note: string) => (
    <button key={value} type="button" role="menuitemradio" aria-checked={brain === value} onClick={choose(value)}>
      <Ms n={brain === value ? "check" : "radio_button_unchecked"} className="text-icon-lg" />
      <span><bdi>{label}</bdi><small>{note}</small></span>
    </button>
  );
  return (
    <div className="bot-menu bot-brain" role="menu" aria-label={tx("نموذج المساعد", "Assistant model")}>
      {row("auto", tx("تلقائي", "Automatic"), tx("نموذج بلا تكلفة على جهازك أو من مزوّدك. وإن لم يوجد، آخر وكيل استخدمته", "A model at no cost, on your computer or from your provider. If there is none, the last agent you used"))}
      {row("agent", tx("آخر وكيل استخدمته", "The last agent you used"), tx("يُحسب من اشتراكه", "Counts toward its plan"))}
      {all.length > 8 && <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tx("ابحث عن نموذج", "Search models")} aria-label={tx("ابحث عن نموذج", "Search models")} />}
      {shown.slice(0, 60).map((m) => row(m.value, m.label, m.local ? tx("على جهازك", "On your computer") : m.free ? tx("مجاني", "Free") : tx("مدفوع", "Paid")))}
      {!all.length && <p>{tx("لا توجد نماذج بعد. أضف مفتاح OpenRouter من الإعدادات، أو شغّل LM Studio أو Ollama.", "No models yet. Add an OpenRouter key in Settings, or start LM Studio or Ollama.")}</p>}
      {!!all.length && !shown.length && <p>{tx("لا توجد نتائج.", "No results.")}</p>}
    </div>
  );
}
