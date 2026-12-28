/**
 * تأثير الشريط الجانبي: الأيقونات تكبر حسب قرب الماوس، وينفتح من الزر اللي تحته اسمه، ويختفي بالضغط.
 * يشتغل على أي زر داخله، والاسم من title أو aria-label.
 */
import { useRef, useState, type CSSProperties, type HTMLAttributes, type MouseEvent } from "react";
import { createPortal } from "react-dom";

const REACH = 84;
const GROW = 0.42;
/** تكبير الأيقونة حسب بُعد الماوس عن وسطها: أكبر شي تحته، وتنزل بنعومة لجيرانها */
export const zoomAt = (distance: number): number => {
  const near = Math.max(0, 1 - Math.abs(distance) / REACH);
  return 1 + GROW * near * near * (3 - 2 * near);
};

type Hint = { text: string; style: CSSProperties; side: "left" | "right" | "below"; host: Element };
const icon = (b: HTMLElement) => b.querySelector<HTMLElement>(":scope > :not(.absolute)");

/** axis: الشريط عمودي (ينفتح الاسم على جنبه) أو أفقي (تحته) */
export function RailHover({ axis = "y", children, ...rest }: HTMLAttributes<HTMLDivElement> & { axis?: "x" | "y" }) {
  const box = useRef<HTMLDivElement>(null);
  const over = useRef<{ button: HTMLElement; title: string | null } | null>(null);
  const [hint, setHint] = useState<Hint | null>(null);
  const buttons = () => [...(box.current?.querySelectorAll<HTMLElement>("button") ?? [])].filter((b) => !b.closest("[role=menu]"));
  const release = () => {
    const o = over.current;
    // تلميح المتصفح ينشال وقت المرور عشان ما يطلع اسمين، ويرجع بعده
    if (o?.title && !o.button.title) o.button.title = o.title;
    over.current = null;
    setHint(null);
  };
  const show = (b: HTMLElement) => {
    release();
    // له بطاقته الخاصة (UsageButton)
    if (b.dataset.railCard !== undefined) return;
    const text = b.title || b.getAttribute("aria-label") || "";
    over.current = { button: b, title: b.title || null };
    b.removeAttribute("title");
    const r = b.getBoundingClientRect();
    const right = r.left + r.width / 2 > window.innerWidth / 2;
    const style: CSSProperties = axis === "x"
      ? { top: r.bottom + 6, left: r.left + r.width / 2 }
      : { top: r.top + r.height / 2, ...(right ? { right: window.innerWidth - r.left + 6 } : { left: r.right + 6 }) };
    setHint({ text, style, side: axis === "x" ? "below" : right ? "left" : "right", host: b.closest(".sw-root") ?? document.body });
  };
  const move = (e: MouseEvent) => {
    for (const b of buttons()) {
      const r = b.getBoundingClientRect();
      icon(b)?.style.setProperty("scale", zoomAt(axis === "x" ? e.clientX - (r.left + r.width / 2) : e.clientY - (r.top + r.height / 2)).toFixed(3));
    }
    const b = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!b || b.closest("[role=menu]") || !box.current?.contains(b)) return over.current ? release() : undefined;
    if (over.current?.button !== b) show(b);
  };
  const leave = () => {
    for (const b of buttons()) icon(b)?.style.removeProperty("scale");
    release();
  };
  return (
    <div {...rest} ref={box} data-rail-hover="" onMouseMove={move} onMouseLeave={leave} onClickCapture={() => setHint(null)} onWheel={() => setHint(null)}>
      {children}
      {hint && createPortal(<span className="rail-hint" data-side={hint.side} style={hint.style} aria-hidden="true"><bdi>{hint.text}</bdi></span>, hint.host)}
    </div>
  );
}
