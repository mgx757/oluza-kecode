import { useCallback, useEffect, useRef, useState } from "react";
import { composerText as tx } from "../composerLocale";
import { lsGet, lsSet } from "../sessionUi";
import { Ms } from "../seework/Ms";
import { freeReply, moodLabel, suggestions, type Beat, type Suggestion } from "./demo";
import { MOODS, Orb, type Mood } from "./orb";
import "./assistant.css";

/**
 * بوت SeeWork العائم (تصميم بس، والردود تمثيلية من demo.ts). يطلع في نسخة التطوير وحدها.
 * الكرة تطفو فوق كل الصفحات: تتابع المؤشر، وتنسحب وتنرمي وتلصق بأقرب جانب، وتنام لو انتركت.
 * الضغط يفتح النافذة، والكرة تطير وتجلس على حافتها.
 */
/** مقاس الرسم والكرة نصه تقريباً. العائمة تنعرض مصغّرة، والحجم الكامل لما تجلس على النافذة */
const SIZE = 164;
const FLOAT_SCALE = 0.6;
const HOME_KEY = "seework.assistant.home";
const PANEL = { width: 392, height: 620, gap: 24 };
const SLEEP_AFTER = 45_000;
/** أقرب مسافة لمركز الكرة من حافة الشاشة */
const EDGE = 30;

type Side = "left" | "right";
interface Home { side: Side; y: number }
type Message =
  | { id: number; who: "me" | "bot"; text: string }
  | { id: number; who: "steps"; items: string[]; done: boolean }
  | { id: number; who: "ask"; title: string; detail: string; yes: string; answer: "yes" | "no" | null };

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

export default function AssistantBot() {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const orb = useRef<Orb | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  /** كلامه برا الكرة، فما يصغر معها */
  const speech = useRef<HTMLDivElement>(null);
  const [home] = useState(storedHome);
  /** حركة الكرة برا React: تتغيّر 60 مرة في الثانية */
  const body = useRef({ ...homePoint(home), vx: 0, vy: 0, scale: FLOAT_SCALE, side: home.side, homeY: home.y, drag: false, flung: false, grabX: 0, grabY: 0, mx: -9999, my: -9999, /** آخر حركة للمؤشر */ seen: -Infinity, touched: performance.now() });
  const [open, setOpen] = useState(false);
  const [side, setSide] = useState<Side>(home.side);
  const [mood, setMood] = useState<Mood>("idle");
  const [bubble, setBubble] = useState<string | null>(null);
  const openRef = useRef(open);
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
      const resting = !b.drag && !openRef.current && o.near === 0 && Math.hypot(b.vx, b.vy) < 4 && (moodRef.current === "idle" || moodRef.current === "sleep");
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
        const h = homePoint({ side: b.side, y: b.homeY });
        tx0 = h.x; ty0 = h.y;
      }
      // خطوات صغيرة: النابض القوي ما ينفجر لو تأخرت الصورة
      for (let i = 0; i < 4; i++) {
        const s = dt / 4;
        b.vx += ((tx0 - b.x) * k - b.vx * c) * s;
        b.vy += ((ty0 - b.y) * k - b.vy * c) * s;
        b.x += b.vx * s;
        b.y += b.vy * s;
        if (b.drag) continue;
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
  }, []);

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
      if (far < 220) wake();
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

  useEffect(() => {
    const hello = window.setTimeout(() => say(tx("مرحبًا! اضغطني، أو اسحبني أينما تريد.", "Hi! Press me, or drag me anywhere."), 4200), 1100);
    return () => window.clearTimeout(hello);
  }, [say]);

  const toggle = useCallback((next: boolean) => {
    orb.current?.bounce(1);
    orb.current?.ripple();
    if (next) orb.current?.burst(18);
    setBubble(null);
    setSide(body.current.side);
    setOpen(next);
    if (!next) {
      setMood("idle");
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
      {open && <BotPanel side={side} mood={mood} setMood={setMood} onClose={() => toggle(false)} celebrate={() => orb.current?.burst(30)} />}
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

function BotPanel(props: { side: Side; mood: Mood; setMood: (m: Mood) => void; onClose: () => void; celebrate: () => void }) {
  const { setMood, celebrate, onClose } = props;
  const [box, setBox] = useState(() => panelBox(props.side));
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const timers = useRef<number[]>([]);
  const pending = useRef<Beat[] | undefined>(undefined);
  const nextId = useRef(1);

  useEffect(() => {
    const fit = () => setBox(panelBox(props.side));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [props.side]);
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
    const list = timers.current;
    return () => list.forEach((t) => window.clearTimeout(t));
  }, []);
  useEffect(() => {
    const el = feed.current;
    el?.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [messages]);

  const later = (ms: number, run: () => void) => timers.current.push(window.setTimeout(run, ms));
  const play = (beats: Beat[]) => {
    setBusy(true);
    const settle = (list: Message[]) => list.map((m) => (m.who === "steps" ? { ...m, done: true } : m));
    for (const beat of beats) later(beat.at, () => {
      if ("mood" in beat) {
        setMood(beat.mood);
        if (beat.mood === "happy") celebrate();
        // خلص الشغل: آخر خطوة تكتمل
        if (beat.mood !== "work") setMessages(settle);
      } else if ("step" in beat) {
        setMessages((list) => {
          const open = list.at(-1);
          if (open?.who === "steps" && !open.done) return [...list.slice(0, -1), { ...open, items: [...open.items, beat.step] }];
          return [...list, { id: nextId.current++, who: "steps", items: [beat.step], done: false }];
        });
      } else if ("say" in beat) setMessages((list) => [...settle(list), { id: nextId.current++, who: "bot", text: beat.say }]);
      else setMessages((list) => [...settle(list), { id: nextId.current++, who: "ask", ...beat.ask, answer: null }]);
    });
    if (beats.some((b) => "ask" in b)) return;
    const end = Math.max(...beats.map((b) => b.at));
    later(end + 100, () => setBusy(false));
    later(end + 3200, () => setMood("idle"));
  };
  const run = (s: Suggestion) => {
    pending.current = s.after;
    setMessages((list) => [...list, { id: nextId.current++, who: "me", text: s.text }]);
    play(s.beats);
  };
  const send = () => {
    const t = text.trim();
    if (!t || busy) return;
    setText("");
    setMessages((list) => [...list, { id: nextId.current++, who: "me", text: t }]);
    play(freeReply());
  };
  const answer = (id: number, yes: boolean) => {
    setMessages((list) => list.map((m) => (m.id === id && m.who === "ask" ? { ...m, answer: yes ? "yes" : "no" } : m)));
    if (yes && pending.current) return play(pending.current);
    play([{ at: 0, mood: "idle" }, { at: 200, say: tx("حسنًا، رفضت الطلب.", "Okay, I declined it.") }]);
  };

  return (
    <section
      role="dialog"
      aria-label={tx("مساعد SeeWork", "SeeWork assistant")}
      className="bot-panel"
      data-side={props.side}
      data-mood={props.mood}
      style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
      onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), onClose())}
    >
      <header className="bot-head">
        <button type="button" className="bot-close" aria-label={tx("إغلاق المساعد", "Close the assistant")} title={tx("إغلاق", "Close")} onClick={onClose}><Ms n="expand_more" className="text-icon-xl" /></button>
        <h2>{tx("مساعد SeeWork", "SeeWork assistant")}</h2>
        <p role="status">{moodLabel(props.mood)}</p>
      </header>

      <div className="bot-feed" ref={feed}>
        {messages.length === 0 ? (
          <div className="bot-start">
            <strong>{tx("كيف أساعدك في SeeWork؟", "What should I do in SeeWork?")}</strong>
            <p>{tx("أدير المشاريع والمهام والوكلاء والإعدادات. اطلب بكلامك المعتاد.", "I manage projects, tasks, agents and settings. Just ask in your own words.")}</p>
            <ul>
              {suggestions().map((s, i) => (
                <li key={s.text} style={{ animationDelay: `${120 + i * 55}ms` }}>
                  <button type="button" onClick={() => run(s)}>
                    <Ms n={s.icon} className="text-icon-lg" />
                    <span>{s.text}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : messages.map((m) => {
          if (m.who === "steps") return (
            <ol key={m.id} className="bot-steps">
              {m.items.map((item, i) => {
                const done = m.done || i < m.items.length - 1;
                return <li key={item} data-done={done || undefined}><i aria-hidden="true">{done && <Ms n="check" className="text-icon-sm" />}</i><span>{item}</span></li>;
              })}
            </ol>
          );
          if (m.who === "ask") return (
            <div key={m.id} className="bot-ask" data-answer={m.answer ?? undefined}>
              <strong>{m.title}</strong>
              <code dir="ltr">{m.detail}</code>
              {m.answer ? <span className="bot-answered">{m.answer === "yes" ? tx("سُمح به", "Allowed") : tx("رُفض", "Declined")}</span> : (
                <div>
                  <button type="button" className="yes" onClick={() => answer(m.id, true)}>{m.yes}</button>
                  <button type="button" onClick={() => answer(m.id, false)}>{tx("ارفض", "Decline")}</button>
                </div>
              )}
            </div>
          );
          return <p key={m.id} className={m.who === "me" ? "bot-me" : "bot-say"} dir="auto">{m.text}</p>;
        })}
      </div>

      <form className="bot-write" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <textarea
          ref={input}
          rows={1}
          value={text}
          dir={text ? "auto" : undefined}
          aria-label={tx("اكتب للمساعد", "Write to the assistant")}
          placeholder={tx("اطلب أي شيء في التطبيق", "Ask for anything in the app")}
          onChange={(e) => {
            setText(e.target.value);
            if (!busy) setMood(e.target.value ? "listen" : "idle");
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            send();
          }}
        />
        <button type="submit" aria-label={tx("إرسال", "Send")} disabled={!text.trim() || busy}><Ms n="arrow_upward" className="text-icon-lg" /></button>
      </form>

      {/* للمعاينة بس: كل حالة بضغطة */}
      <div className="bot-moods" role="group" aria-label={tx("معاينة الحالات", "Preview the states")}>
        {MOODS.map((m) => <button key={m} type="button" aria-pressed={props.mood === m} onClick={() => { setMood(m); if (m === "happy") celebrate(); }}>{moodLabel(m)}</button>)}
      </div>
    </section>
  );
}
