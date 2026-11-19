import { useEffect, type RefObject } from "react";

/** يغلق نافذة منبثقة عند النقر خارجها أو Escape (ويرجع التركيز للزر) */
export function useDismiss(open: boolean, close: (focusBack: boolean) => void, refs: RefObject<HTMLElement>[], ignore?: string) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element;
      if (ignore && t.closest?.(ignore)) return;
      if (!refs.some((r) => r.current?.contains(t))) close(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close(true);
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
}
