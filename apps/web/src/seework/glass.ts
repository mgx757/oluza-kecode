import { useEffect, useState } from "react";

/**
 * شفافية نافذة SeeWork (Mica/Acrylic) في تطبيق سطح المكتب. العملية الرئيسية (apps/desktop/glass.cjs) تقرر الحالة الفعلية
 * وترسلها؛ هنا نكتب data-glass على الجذر لما تكون فعّالة، وCSS (glass.css) يرسم الطبقات الشفافة.
 * في المتصفح والجوال ما فيه جسر (bridge)، فما يتغيّر شي.
 */
export type GlassMode = "off" | "mica" | "acrylic";
export interface GlassState {
  mode: GlassMode;
  supported: boolean;
  /** سبب عدم الدعم: النظام مو ويندوز 11 22H2+ */
  reason: "platform" | "windows10" | null;
  material: "none" | "mica" | "acrylic";
  /** الواجهة ترسم الطبقات الشفافة */
  effective: boolean;
  /** اختار المستخدم تأثير لكن رجعنا صلب: ليش */
  fallback: "unsupported" | "reduced-transparency" | "forced-colors" | null;
}

interface GlassBridge {
  get: () => Promise<GlassState | null>;
  set: (mode: GlassMode) => Promise<GlassState | null>;
  onState: (callback: (state: GlassState) => void) => () => void;
}

const bridge = (): GlassBridge | undefined => (typeof window === "undefined" ? undefined : (window as { kecode?: { frameless?: boolean; transparency?: GlassBridge } }).kecode?.transparency);

/** الجذر يعلّم الشفافية الفعّالة؛ بدونها (أو مطفية) الواجهة صلبة مثل قبل */
export function applyGlassAttribute(state: Pick<GlassState, "effective" | "material"> | null, root: { dataset: DOMStringMap } = document.documentElement): void {
  if (state?.effective && state.material !== "none") root.dataset.glass = state.material;
  else delete root.dataset.glass;
}

/** حالة الشفافية للتطبيق (null = ما فيه جسر: متصفح، فالإعداد ما ينعرض). يعلّم الجذر ويتابع تغيّرات النظام */
export function useGlass(): { state: GlassState | null; set: (mode: GlassMode) => void } {
  const [state, setState] = useState<GlassState | null>(null);
  useEffect(() => {
    const api = bridge();
    if (!api) return;
    let alive = true;
    const take = (next: GlassState | null) => {
      if (!alive || !next) return;
      setState(next);
      applyGlassAttribute(next);
    };
    void api.get().then(take).catch(() => {});
    const off = api.onState(take);
    return () => {
      alive = false;
      off();
    };
  }, []);
  return { state, set: (mode) => void bridge()?.set(mode).then((next) => next && (setState(next), applyGlassAttribute(next))).catch(() => {}) };
}
