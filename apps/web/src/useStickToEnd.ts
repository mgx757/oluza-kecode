import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/** أقرب من كذا لآخر المحادثة = المستخدم يتابع آخرها */
const NEAR_PX = 80;

/** هل التمرير الجديد يوقف المتابعة أو يرجّعها (null = ما يغيّر شي). opening = المحادثة تنفتح والمستخدم ما لمسها، فأي تمرير مو منه */
export function stickAfterScroll(prev: { top: number; height: number }, now: { top: number; height: number; view: number }, opening = false): boolean | null {
  if (now.height - now.top - now.view <= NEAR_PX) return true;
  if (opening) return null;
  // طلع لفوق بنفسه (مو لأن المحتوى قصر): ما نسحبه لتحت. النزول المتحرك يزيد top فما ينحسب طلوعاً
  return now.top < prev.top - 2 && now.height >= prev.height ? false : null;
}

const scroller = (el: HTMLElement | null): HTMLElement | null => {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if (y === "auto" || y === "scroll") return p;
  }
  return (document.scrollingElement as HTMLElement | null) ?? null;
};

/**
 * المحادثة تلحق آخرها بس لو المستخدم عند آخرها. طلع يقرأ شي قديم = يبقى مكانه، ويطلع له زر يرجّعه.
 * end = عنصر فاضي في آخر المحادثة. settle = يضبط المساحة تحت الرد قبل ما ننزل (useFreshTurn).
 */
export function useStickToEnd(end: RefObject<HTMLElement | null>, settle?: () => void) {
  const stuck = useRef(true);
  const [away, setAway] = useState(false);
  const last = useRef({ top: 0, height: 0 });
  /**
   * المحادثة لسه تنفتح: السجل يوصل، وطول الرسائل يتغيّر بعد أول رسم (الجوال يقدّر طول البعيدة، والصور تتأخر).
   * ننزل لآخرها فوراً ونثبت عليه لين أول لمسة، لأن الحركة الناعمة الطويلة توقف في النص لو لمس الشاشة
   */
  const opening = useRef(true);
  useEffect(() => {
    const touched = () => {
      opening.current = false;
    };
    const kinds = ["pointerdown", "touchstart", "wheel", "keydown"] as const;
    for (const k of kinds) window.addEventListener(k, touched, { capture: true, passive: true });
    return () => kinds.forEach((k) => window.removeEventListener(k, touched, { capture: true }));
  }, []);
  useEffect(() => {
    const onScroll = (e: Event) => {
      const el = e.target instanceof HTMLElement ? e.target : (document.scrollingElement as HTMLElement | null);
      if (!el || !end.current || !el.contains(end.current)) return;
      const now = { top: el.scrollTop, height: el.scrollHeight, view: el.clientHeight };
      const next = stickAfterScroll(last.current, now, opening.current);
      last.current = now;
      if (next === null) return;
      stuck.current = next;
      setAway(!next);
    };
    // capture: التمرير ما يطلع للأعلى، والحاوية تختلف حسب التصميم
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", onScroll, { capture: true });
  }, [end]);

  const toEnd = useCallback(
    (smooth: boolean) => {
      stuck.current = true;
      setAway(false);
      settle?.();
      const el = opening.current ? scroller(end.current) : null;
      if (el) el.scrollTop = el.scrollHeight;
      else end.current?.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "end" });
    },
    [end, settle],
  );
  /** زاد المحتوى: ينزل لو المستخدم يتابع آخره. فوري مع النص اللي ينكتب (الحركة الناعمة تتأخر عنه) */
  const follow = useCallback(
    (smooth: boolean) => {
      if (!stuck.current) return;
      settle?.();
      const el = smooth ? null : scroller(end.current);
      if (el) el.scrollTop = el.scrollHeight;
      else toEnd(smooth);
    },
    [end, toEnd, settle],
  );
  // المساحة صغرت (كبر مربع الكتابة، أو طلع شريط فوقه، أو لوحة مفاتيح الجوال): آخر سطر ينغطى بدون ما يزيد المحتوى
  useEffect(() => {
    const el = scroller(end.current);
    if (!el || el === document.scrollingElement || typeof ResizeObserver === "undefined") return;
    const seen = new ResizeObserver(() => follow(false));
    seen.observe(el);
    // بعد أول لمسة ما نتبع طول المحتوى نفسه: فتح بطاقة في آخر المحادثة ما ينقلك عنها
    const grown = new ResizeObserver(() => opening.current && follow(false));
    if (end.current?.parentElement) grown.observe(end.current.parentElement);
    return () => {
      seen.disconnect();
      grown.disconnect();
    };
  }, [end, follow]);
  return { away, toEnd, follow };
}
