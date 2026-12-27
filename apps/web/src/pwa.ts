import { useEffect, useState } from "react";

/**
 * تسجيل الـ service worker (sw.ts) بشروط:
 * - نسخة الإنتاج بس: في وضع التطوير ما يتسجّل، عشان ما يكاش ملفات Vite ويخرّب HMR
 * - مو داخل Electron (window.seework) ولا داخل iframe (SeeWork Shell): هناك ما فيه تثبيت ولا فايدة
 * - http/https بس (seework:// حق Electron يعتبر secure، فنمنعه صراحة)
 */
export function shouldRegisterSW(env: { prod: boolean; supported: boolean; protocol: string; electron: boolean; framed: boolean }): boolean {
  return env.prod && env.supported && !env.electron && !env.framed && (env.protocol === "http:" || env.protocol === "https:");
}

function currentEnv() {
  let framed = false;
  try {
    framed = window.self !== window.top;
  } catch {
    framed = true;
  }
  return {
    prod: import.meta.env.PROD,
    supported: "serviceWorker" in navigator,
    protocol: window.location.protocol,
    electron: !!(window as { seework?: unknown }).seework,
    framed,
  };
}

type Listener = (waiting: ServiceWorker | null) => void;
let waitingWorker: ServiceWorker | null = null;
const listeners = new Set<Listener>();
const setWaiting = (w: ServiceWorker | null) => {
  waitingWorker = w;
  listeners.forEach((l) => l(w));
};

/** يسجّل sw.js لو الشروط تنطبق؛ يرجّع true لو بدأ التسجيل */
export function registerServiceWorker(env = currentEnv()): boolean {
  if (!shouldRegisterSW(env)) return false;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).then((reg) => {
      // إصدار جديد تثبّت وينتظر، وفيه إصدار قديم شغّال: نطلع شريط «تحديث متوفر»
      if (reg.waiting && navigator.serviceWorker.controller) setWaiting(reg.waiting);
      reg.addEventListener("updatefound", () => {
        const sw = reg.installing;
        sw?.addEventListener("statechange", () => {
          if (sw.state === "installed" && navigator.serviceWorker.controller) setWaiting(sw);
        });
      });
      // نتأكد من التحديثات لما يرجع المستخدم للتبويب
      document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && void reg.update().catch(() => {}));
    }).catch(() => {});
  });
  return true;
}

/** يفعّل الإصدار الجديد ويعيد التحميل لما يستلم التحكم */
export function applyUpdate() {
  const sw = waitingWorker;
  if (!sw) return;
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloaded) return;
    reloaded = true;
    window.location.reload();
  });
  sw.postMessage({ type: "SKIP_WAITING" });
}

/** true لو فيه إصدار جديد ينتظر */
export function useUpdateWaiting(): boolean {
  const [waiting, setW] = useState(!!waitingWorker);
  useEffect(() => {
    const l: Listener = (w) => setW(!!w);
    listeners.add(l);
    l(waitingWorker);
    return () => void listeners.delete(l);
  }, []);
  return waiting;
}

/**
 * هل إعادة التحميل الحين آمنة؟ صندوق الصادر (3.1) في ذاكرة التبويب بس ويضيع مع التحميل،
 * والدور الشغّال تنقطع متابعته. outbox = عدد العناصر، running = عدد الجلسات اللي فيها دور شغّال.
 */
export function updateBlockers(state: { outbox: number; running: number }): { safe: boolean; outbox: number; running: number } {
  return { safe: state.outbox === 0 && state.running === 0, outbox: state.outbox, running: state.running };
}

export type UpdateStage = "idle" | "confirm" | "deferred" | "dismissed";
export type UpdateAction = "update" | "force" | "defer" | "cancel" | "dismiss" | "tick";

/**
 * قرارات الشريط: update = ضغط «تحديث»، force = «حدّث الحين» بعد التحذير، defer = «حدّث لما تخلص»،
 * tick = تغيّرت حالة الصندوق/الأدوار. apply = أعد التحميل الحين.
 */
export function updateBarStep(stage: UpdateStage, action: UpdateAction, safe: boolean): { stage: UpdateStage; apply: boolean } {
  switch (action) {
    case "update":
      return safe ? { stage, apply: true } : { stage: "confirm", apply: false };
    case "force":
      return { stage, apply: true };
    case "defer":
      return safe ? { stage, apply: true } : { stage: "deferred", apply: false };
    case "cancel":
      return { stage: "idle", apply: false };
    case "dismiss":
      return { stage: "dismissed", apply: false };
    case "tick":
      return { stage, apply: stage === "deferred" && safe };
  }
}
