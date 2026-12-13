import { createContext, useContext, useEffect, useReducer, useRef } from "react";

/**
 * أزرار القرار (موافقة/رفض/موافقة على الكل/تنفيذ الخطة) واختصاراتها تتعطل أول 500ms بعد ما تطلع البطاقة:
 * لو طلعت تحت إصبعك أو وأنت تكتب، الضغطة أو المفتاح ما يتحوّل لقرار بالغلط. في كل الأحجام.
 */
export const ARM_DELAY_MS = 500;

/** ينفّذ القرار بس لو الزر/البطاقة متسلّحة؛ يرجّع هل انفّذ (للضغطة والاختصار نفس القاعدة) */
export function guardDecision(armed: boolean, decide: () => void): boolean {
  if (!armed) return false;
  decide();
  return true;
}

/** مدة التعطيل لكل ما تحته؛ 0 = بدون تعطيل (للاختبارات اللي تفحص البطاقة وهي جاهزة) */
export const ArmDelay = createContext(ARM_DELAY_MS);

const NONE = Symbol("none");

type Timers = { setTimeout: (fn: () => void, ms: number) => unknown; clearTimeout: (id: unknown) => void };

/**
 * المنطق بدون React: show(key) يبدأ العدّ لمفتاح، وarmed(key) يصير true بعد ms.
 * مفتاح جديد (طلب انضاف) يعيد العدّ؛ نفس المفتاح ما يعيده. hide() يرجّع كل شي للبداية.
 */
export function createArmGate(ms = ARM_DELAY_MS, timers: Timers = { setTimeout: (fn, t) => setTimeout(fn, t), clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>) }) {
  let shown: unknown = NONE;
  let armedKey: unknown = NONE;
  let timer: unknown = null;
  const clear = () => {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  };
  return {
    show(key: unknown, onArmed: () => void = () => {}) {
      if (Object.is(key, shown)) return;
      clear();
      shown = key;
      armedKey = NONE;
      timer = timers.setTimeout(() => {
        timer = null;
        armedKey = key;
        onArmed();
      }, ms);
    },
    hide() {
      clear();
      shown = NONE;
      armedKey = NONE;
    },
    armed(key: unknown) {
      return Object.is(armedKey, key);
    },
  };
}

/**
 * false أول ms بعد ما يصير active، أو بعد ما يتغيّر resetKey (مثلاً طلب جديد انضاف للشريط).
 * غير active = true (ما فيه شي ينتظر قرار).
 */
export function useArmed(active: boolean, resetKey: unknown = null): boolean {
  const ms = useContext(ArmDelay);
  const gate = useRef<ReturnType<typeof createArmGate> | null>(null);
  gate.current ??= createArmGate(ms);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (active) gate.current!.show(resetKey, rerender);
    else gate.current!.hide();
  }, [active, resetKey]);
  useEffect(() => () => gate.current?.hide(), []);
  return !active || ms <= 0 || gate.current.armed(resetKey);
}
