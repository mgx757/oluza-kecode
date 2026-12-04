import { useEffect, useState } from "react";

/**
 * ساعة مشتركة: interval واحد لكل مدة (مهما كان عدد المكوّنات اللي تستخدمها)، ويقف لما ما يبقى أحد يستمع.
 * مؤقّت الدور في المحادثة وشارات القائمة الجانبية وعدّادات صفحة الاستهلاك كلها تمر من هنا.
 */
const clocks = new Map<number, { timer: ReturnType<typeof setInterval>; subs: Set<(t: number) => void> }>();

export function subscribeNow(ms: number, fn: (t: number) => void): () => void {
  let c = clocks.get(ms);
  if (!c) {
    const subs = new Set<(t: number) => void>();
    const timer = setInterval(() => {
      const t = Date.now();
      for (const s of subs) s(t);
    }, ms);
    c = { timer, subs };
    clocks.set(ms, c);
  }
  c.subs.add(fn);
  return () => {
    const cur = clocks.get(ms);
    if (!cur) return;
    cur.subs.delete(fn);
    if (!cur.subs.size) {
      clearInterval(cur.timer);
      clocks.delete(ms);
    }
  };
}

/** عدد الساعات المشتركة الشغّالة (للاختبار) */
export const activeClocks = () => clocks.size;

/** الوقت الحالي يتحدث كل ms (افتراضياً كل ثانية)؛ enabled = false يوقفه */
export function useNow(ms = 1000, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    return subscribeNow(ms, setNow);
  }, [ms, enabled]);
  return now;
}
