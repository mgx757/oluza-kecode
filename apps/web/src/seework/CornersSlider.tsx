import { setCorners, useCorners } from "./corners";
import type { Design } from "./design";
import { MUTED } from "./artkClasses";
import { L } from "./strings";

/** حدّة زوايا التصميم المفتوح: من حادة لين زواياه الأصلية، وتتغيّر الواجهة وقت السحب */
export function CornersSlider({ design }: { design: Design }) {
  const value = useCorners(design);
  const text = value === 0 ? L.cornersSharp : value === 100 ? L.cornersRound : `${value}%`;
  return (
    <span className={`inline-flex items-center gap-gutter-sm font-label text-label-sm ${MUTED}`}>
      {L.cornersSharp}
      <input type="range" min={0} max={100} step={10} value={value} aria-label={L.corners} aria-valuetext={text} title={text} onChange={(e) => setCorners(design, Number(e.target.value))} className="w-40 accent-[var(--seework)]" />
      {L.cornersRound}
    </span>
  );
}
