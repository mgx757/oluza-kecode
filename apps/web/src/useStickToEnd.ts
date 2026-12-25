import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/** أقرب من كذا لآخر المحادثة = المستخدم يتابع آخرها */
const NEAR_PX = 80;

/** هل التمرير الجديد يوقف المتابعة أو يرجّعها (null = ما يغيّر شي) */
export function stickAfterScroll(prev: { top: number; height: number }, now: { top: number; height: number; view: number }): boolean | null {
  if (now.height - now.top - now.view <= NEAR_PX) return true;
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
 * end = عنصر فاضي في آخر المحادثة.
 */
export function useStickToEnd(end: RefObject<HTMLElement | null>) {
  const stuck = useRef(true);
  const [away, setAway] = useState(false);
  const last = useRef({ top: 0, height: 0 });
  useEffect(() => {
    const onScroll = (e: Event) => {
      const el = e.target instanceof HTMLElement ? e.target : (document.scrollingElement as HTMLElement | null);
      if (!el || !end.current || !el.contains(end.current)) return;
      const now = { top: el.scrollTop, height: el.scrollHeight, view: el.clientHeight };
      const next = stickAfterScroll(last.current, now);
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
      // أقواس المعقوفة مهمة: كروم الحديث يرجّع Promise من scrollIntoView
      end.current?.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "end" });
    },
    [end],
  );
  /** زاد المحتوى: ينزل لو المستخدم يتابع آخره. فوري مع النص اللي ينكتب (الحركة الناعمة تتأخر عنه) */
  const follow = useCallback(
    (smooth: boolean) => {
      if (!stuck.current) return;
      const el = smooth ? null : scroller(end.current);
      if (el) el.scrollTop = el.scrollHeight;
      else toEnd(smooth);
    },
    [end, toEnd],
  );
  // المساحة صغرت (كبر مربع الكتابة، أو طلع شريط فوقه، أو لوحة مفاتيح الجوال): آخر سطر ينغطى بدون ما يزيد المحتوى
  useEffect(() => {
    const el = scroller(end.current);
    if (!el || el === document.scrollingElement || typeof ResizeObserver === "undefined") return;
    const seen = new ResizeObserver(() => follow(false));
    seen.observe(el);
    return () => seen.disconnect();
  }, [end, follow]);
  return { away, toEnd, follow };
}
