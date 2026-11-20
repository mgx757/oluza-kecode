import { useEffect, useState } from "react";

const TYPE_MS = 45;
const DELETE_MS = 22;
const HOLD_MS = 2000;
const FADE_MS = 3500;

const prefersReduced = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** عبارات تتبدّل بالآلة الكاتبة (كتابة ← توقف ثانيتين ← مسح ← التالية)؛ مع تقليل الحركة: تلاشٍ بدون كتابة. القارئ يسمع أول عبارة فقط */
export function Typewriter(props: { phrases: readonly string[]; className?: string }) {
  const { phrases } = props;
  const [i, setI] = useState(0);
  const [n, setN] = useState(0);
  const [phase, setPhase] = useState<"type" | "hold" | "erase">("type");
  const [still] = useState(prefersReduced);
  const [shown, setShown] = useState(true);
  const text = phrases[i % phrases.length] ?? "";
  const next = () => setI((v) => (v + 1) % phrases.length);

  useEffect(() => {
    if (phrases.length < 2 && still) return;
    let t: ReturnType<typeof setTimeout>;
    if (still) {
      t = setTimeout(() => {
        setShown(false);
        t = setTimeout(() => (next(), setShown(true)), 250);
      }, FADE_MS);
    } else if (phase === "type") {
      t = n < text.length ? setTimeout(() => setN(n + 1), TYPE_MS) : setTimeout(() => setPhase("hold"), 0);
    } else if (phase === "hold") {
      t = setTimeout(() => setPhase("erase"), HOLD_MS);
    } else if (n > 0) {
      t = setTimeout(() => setN(n - 1), DELETE_MS);
    } else {
      t = setTimeout(() => (next(), setPhase("type")), 250);
    }
    return () => clearTimeout(t);
  }, [n, phase, i, still]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <p className={`typewriter ${props.className ?? ""}`} dir="auto">
      <span className="sr-only">{phrases[0]}</span>
      <span aria-hidden="true" className={still ? `tw-fade${shown ? "" : " out"}` : undefined}>
        {still ? text : text.slice(0, n)}
        {!still && <i className="tw-caret" />}
      </span>
    </p>
  );
}
