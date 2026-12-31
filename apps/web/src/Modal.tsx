import { useCallback, useEffect, useId, useRef } from "react";
import { IconClose } from "./icons";
import { inTerminal } from "./keys";
import { composerText as tx } from "./composerLocale";

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled):not([type="hidden"]), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** النوافذ المفتوحة بالترتيب: Escape يقفل الأعلى فقط (مثلاً متصفح المجلدات فوق نافذة الجلسة) */
const stack: string[] = [];

/** نافذة حوار عامة: Escape يقفلها، والتركيز ينتقل لها ويرجع لمكانه عند القفل */
export function Modal(props: { title: string; onClose: () => void; children: React.ReactNode; className?: string; /** أزرار قبل زر الإغلاق */ actions?: React.ReactNode }) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const { onClose } = props;
  const dismiss = useCallback(() => {
    const layer = box.current?.parentElement;
    if (!layer?.getAnimations) return onClose();
    if (layer.hasAttribute("data-closing")) return;
    layer.dataset.closing = "";
    const fades = layer.getAnimations();
    if (!fades.length) return onClose();
    void Promise.allSettled(fades.map((fade) => fade.finished)).then(() => {
      if (layer.isConnected) onClose();
    });
  }, [onClose]);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    // أول عنصر قابل للتركيز بعد زر الإغلاق (أول حقل أو زر في المحتوى)، وإلا النافذة نفسها
    const els = Array.from(box.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
    (box.current?.querySelector<HTMLElement>("[data-autofocus]") ?? els[1] ?? els[0] ?? box.current)?.focus();
    return () => prev?.focus?.();
  }, []);

  useEffect(() => {
    stack.push(id);
    return () => {
      stack.splice(stack.indexOf(id), 1);
    };
  }, [id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !inTerminal(e.target) && stack[stack.length - 1] === id && dismiss();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [id, dismiss]);

  return (
    <div className="modal-backdrop" onMouseDown={dismiss}>
      <div ref={box} tabIndex={-1} className={`modal ${props.className ?? ""}`} role="dialog" aria-modal="true" aria-labelledby={id} onMouseDown={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h2 id={id}>{props.title}</h2>
          {props.actions}
          <button type="button" className="icon-btn" aria-label={tx("إغلاق", "Close")} onClick={dismiss}>
            <IconClose size={18} />
          </button>
        </header>
        {props.children}
      </div>
    </div>
  );
}
