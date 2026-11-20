import { useEffect, useLayoutEffect, useRef, useState } from "react";

/** مدة حركة البطاقات (دخول، خروج، إعادة ترتيب) */
export const FLIP_MS = 200;

export const reducedMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * العناصر مع اللي طلعت للتو: العنصر الخارج يبقى مكانه FLIP_MS بعلامة leaving (يتحرك للخروج) ثم ينشال.
 * مع تقليل الحركة: ما يبقى شي.
 */
export function usePresence<T>(items: T[], keyOf: (t: T) => string): { item: T; key: string; leaving: boolean }[] {
  const prev = useRef<{ item: T; key: string }[]>([]);
  const [leaving, setLeaving] = useState<Map<string, { item: T; index: number }>>(new Map());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const keys = new Set(items.map(keyOf));

  useEffect(() => {
    const gone = prev.current.map((p, index) => ({ ...p, index })).filter((p) => !keys.has(p.key));
    prev.current = items.map((item) => ({ item, key: keyOf(item) }));
    if (!gone.length || reducedMotion()) return;
    setLeaving((m) => {
      const next = new Map(m);
      for (const g of gone) next.set(g.key, { item: g.item, index: g.index });
      return next;
    });
    // مؤقت لكل دفعة (ما ينلغى مع إعادة الرسم، وإلا الخارج يبقى للأبد لو السجل يتحدّث بسرعة)
    const t = setTimeout(() => {
      timers.current.delete(t);
      setLeaving((m) => {
        const next = new Map(m);
        for (const g of gone) next.delete(g.key);
        return next;
      });
    }, FLIP_MS);
    timers.current.add(t);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const out = items.map((item) => ({ item, key: keyOf(item), leaving: false }));
  for (const [key, l] of leaving) if (!keys.has(key)) out.splice(Math.min(l.index, out.length), 0, { item: l.item, key, leaving: true });
  return out;
}

/**
 * FLIP لأبناء الحاوية اللي عليهم data-flip-id: بعد كل رسم نقارن المكان الجديد بالقديم ونحرّك من القديم للجديد (FLIP_MS).
 * العنصر الجديد يدخل بشفافية وتصغير بسيط. مع تقليل الحركة: لا شي.
 */
export function useFlip(container: React.RefObject<HTMLElement | null>) {
  const last = useRef(new Map<string, { x: number; y: number }>());
  const first = useRef(true);
  useLayoutEffect(() => {
    const root = container.current;
    if (!root) return;
    const base = root.getBoundingClientRect();
    const next = new Map<string, { x: number; y: number }>();
    const reduce = reducedMotion();
    for (const el of root.querySelectorAll<HTMLElement>(":scope > [data-flip-id]")) {
      const id = el.dataset.flipId!;
      const r = el.getBoundingClientRect();
      const pos = { x: r.left - base.left, y: r.top - base.top };
      next.set(id, pos);
      if (reduce || first.current || el.dataset.leaving) continue;
      const old = last.current.get(id);
      if (!old) {
        el.animate?.([{ opacity: 0, transform: "scale(0.96)" }, { opacity: 1, transform: "none" }], { duration: FLIP_MS, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
      } else if (old.x !== pos.x || old.y !== pos.y) {
        el.animate?.([{ transform: `translate(${old.x - pos.x}px, ${old.y - pos.y}px)` }, { transform: "none" }], { duration: FLIP_MS, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
      }
    }
    last.current = next;
    first.current = false;
  });
}
