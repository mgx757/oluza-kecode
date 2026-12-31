import { useEffect, useRef, useState } from "react";
import type { BrowserShot } from "@seework/shared";
import { IconClose, IconRetry } from "./icons";
import { composerText as tx, isEnglish } from "./composerLocale";

/** مقارنة شكل الصفحة قبل وبعد: صورتين بنفس العرض، والأماكن اللي تغيّرت معلّمة */

const BLOCK = 16;
/** رسم العلامات: حجم المربع وسماكة الخط */
const CELL = 8;
const LINE = 2;

export interface PixelDiff {
  cols: number;
  rows: number;
  changed: boolean[];
  /** نسبة المربعات اللي تغيّرت من 0 إلى 1 */
  part: number;
}

interface Pixels {
  data: ArrayLike<number>;
  width: number;
  height: number;
}

/** يقارن مربعات 16×16؛ اللي برّا حدود وحدة منهم يعتبر تغيّر */
export function diffPixels(a: Pixels, b: Pixels): PixelDiff {
  const cols = Math.ceil(Math.max(a.width, b.width) / BLOCK);
  const rows = Math.ceil(Math.max(a.height, b.height) / BLOCK);
  const changed = new Array<boolean>(cols * rows).fill(false);
  let n = 0;
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++) {
      // ضغط JPEG يغيّر الألوان شوي حول الحواف: نبي كم بكسل بفرق واضح
      let off = 0;
      for (let y = row * BLOCK; y < (row + 1) * BLOCK && off < 4; y++)
        for (let x = col * BLOCK; x < (col + 1) * BLOCK && off < 4; x++) {
          const inA = x < a.width && y < a.height;
          const inB = x < b.width && y < b.height;
          if (inA !== inB) off++;
          else if (inA) {
            const i = (y * a.width + x) * 4;
            const j = (y * b.width + x) * 4;
            if (Math.abs(a.data[i]! - b.data[j]!) > 32 || Math.abs(a.data[i + 1]! - b.data[j + 1]!) > 32 || Math.abs(a.data[i + 2]! - b.data[j + 2]!) > 32) off++;
          }
        }
      if (off >= 4) {
        changed[row * cols + col] = true;
        n++;
      }
    }
  return { cols, rows, changed, part: cols * rows ? n / (cols * rows) : 0 };
}

async function pixels(shot: BrowserShot): Promise<ImageData> {
  const img = await createImageBitmap(new Blob([Uint8Array.from(atob(shot.data), (c) => c.charCodeAt(0))], { type: "image/jpeg" }));
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(img, 0, 0);
  img.close();
  return g.getImageData(0, 0, c.width, c.height);
}

const time = (at: number) => new Date(at).toLocaleTimeString(isEnglish() ? "en" : "ar-u-nu-latn", { hour: "numeric", minute: "2-digit" });
const source = (s: BrowserShot) => (s.by === "turn" ? tx("بداية آخر دور", "start of the last turn") : s.by === "agent" ? tx("صوّرها الوكيل", "saved by the agent") : tx("ثبّتها أنت", "saved by you"));

function Shot(props: { shot: BrowserShot; label: string; marks?: PixelDiff | null }) {
  const marks = useRef<HTMLCanvasElement>(null);
  const { marks: d } = props;
  useEffect(() => {
    const c = marks.current;
    if (!c || !d) return;
    // إطار حول كل منطقة تغيّرت، بدون ما يغطي ألوانها
    c.width = d.cols * CELL;
    c.height = d.rows * CELL;
    const g = c.getContext("2d")!;
    g.clearRect(0, 0, c.width, c.height);
    g.fillStyle = "rgb(255 30 110)";
    const on = (col: number, row: number) => col >= 0 && row >= 0 && col < d.cols && row < d.rows && d.changed[row * d.cols + col];
    for (let row = 0; row < d.rows; row++)
      for (let col = 0; col < d.cols; col++) {
        if (!on(col, row)) continue;
        const x = col * CELL;
        const y = row * CELL;
        if (!on(col, row - 1)) g.fillRect(x, y, CELL, LINE);
        if (!on(col, row + 1)) g.fillRect(x, y + CELL - LINE, CELL, LINE);
        if (!on(col - 1, row)) g.fillRect(x, y, LINE, CELL);
        if (!on(col + 1, row)) g.fillRect(x + CELL - LINE, y, LINE, CELL);
      }
  }, [d]);
  return (
    <figure className="browser-shot">
      <figcaption>{props.label}</figcaption>
      <div>
        <img src={`data:image/jpeg;base64,${props.shot.data}`} alt={props.label} />
        {d && <canvas ref={marks} aria-hidden="true" style={{ width: `${((d.cols * BLOCK) / props.shot.width) * 100}%`, height: `${((d.rows * BLOCK) / props.shot.height) * 100}%` }} />}
      </div>
    </figure>
  );
}

export function BrowserCompare(props: { before: BrowserShot; after: BrowserShot | null; busy: boolean; disabled: boolean; onCompare: (reload: boolean) => void; onKeep: () => void; onClose: () => void }) {
  const { before, after } = props;
  const [view, setView] = useState<"both" | "before" | "after">("both");
  const [marked, setMarked] = useState(true);
  const [diff, setDiff] = useState<PixelDiff | null>(null);
  useEffect(() => {
    let live = true;
    setDiff(null);
    if (after)
      Promise.all([pixels(before), pixels(after)]).then(
        ([a, b]) => live && setDiff(diffPixels(a, b)),
        () => {},
      );
    return () => void (live = false);
  }, [before, after]);

  const percent = diff ? Math.max(1, Math.round(diff.part * 100)) : 0;
  const summary = !diff ? "" : diff.part === 0 ? tx("لم يتغيّر شيء في شكل الصفحة. إذا عدّل الوكيل، فجرّب «حدّث وقارن».", "The page looks the same. If the agent made changes, try “Reload and compare”.") : tx(`تغيّر نحو ${percent}% من الصفحة.`, `About ${percent}% of the page changed.`);
  const views = [["both", tx("جنباً إلى جنب", "Side by side")], ["before", tx("قبل", "Before")], ["after", tx("بعد", "After")]] as const;

  return (
    <section className="browser-compare" aria-label={tx("مقارنة قبل وبعد", "Before and after")} aria-busy={props.busy}>
      <div className="browser-compare-bar">
        {after && (
          <div className="browser-views" role="group" aria-label={tx("طريقة العرض", "View")}>
            {views.map(([id, label]) => (
              <button key={id} type="button" className={`browser-tab ${view === id ? "on" : ""}`} aria-pressed={view === id} onClick={() => setView(id)}>
                {label}
              </button>
            ))}
          </div>
        )}
        <span className="browser-log-space" />
        {after && (
          <label className="browser-only">
            <input type="checkbox" checked={marked} onChange={(e) => setMarked(e.target.checked)} />
            {tx("علّم الفروق", "Mark changes")}
          </label>
        )}
        <button type="button" className="icon-btn small" aria-label={tx("عُد إلى الصفحة", "Back to the page")} title={tx("عُد إلى الصفحة", "Back to the page")} onClick={props.onClose}>
          <IconClose size={14} />
        </button>
      </div>
      <div className="browser-compare-body" tabIndex={0} role="region" aria-label={tx("الصور", "Pictures")}>
        {after ? (
          <div className={`browser-shots ${view}`}>
            {view !== "after" && <Shot shot={before} label={`${tx("قبل", "Before")} · ${time(before.at)} · ${source(before)}`} />}
            {view !== "before" && <Shot shot={after} label={`${tx("بعد", "After")} · ${time(after.at)}`} marks={marked ? diff : null} />}
          </div>
        ) : (
          <>
            <p>{tx("ثُبّت شكل الصفحة الآن. بعد أن يعدّل الوكيل اضغط «قارن».", "The page as it looks now is saved. After the agent makes changes, press Compare.")}</p>
            <div className="browser-shots before">
              <Shot shot={before} label={`${tx("قبل", "Before")} · ${time(before.at)}`} />
            </div>
          </>
        )}
      </div>
      <div className="browser-compare-bar">
        <span role="status">
          {summary}
          {after && after.url !== before.url && ` ${tx("انتبه: كل صورة من عنوان مختلف.", "Note: the two pictures are of different addresses.")}`}
        </span>
        <span className="browser-log-space" />
        <button type="button" className="btn small" disabled={props.disabled || props.busy} onClick={props.onKeep}>
          {tx("اجعل شكلها الحالي «قبل»", "Use the current look as “before”")}
        </button>
        <button type="button" className="btn small" disabled={props.disabled || props.busy} title={tx("يحدّث الصفحة أولاً، إذا كان مشروعك لا يتحدّث تلقائياً", "Reloads the page first, if your project doesn’t refresh by itself")} onClick={() => props.onCompare(true)}>
          <IconRetry size={14} /> {tx("حدّث وقارن", "Reload and compare")}
        </button>
      </div>
    </section>
  );
}
