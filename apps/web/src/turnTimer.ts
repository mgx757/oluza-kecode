/** مدة بصيغة m:ss، ومن ساعة h:mm:ss (أرقام لاتينية مثل باقي الأرقام في الواجهة) */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** الوقت المنقضي من بداية الدور (ساعة الجهاز ممكن تتأخر عن الخادم شوي: ما نعرض سالب) */
export const elapsedSince = (startedAt: number, now: number) => Math.max(0, now - startedAt);
