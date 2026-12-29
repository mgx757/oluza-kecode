/** ترتيب صفحة المحادثة: وش ينعرض برّا الرسائل، والرسالة الجديدة تبدأ من أعلى الشاشة. */
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { ENGINE_SWITCH_PREFIX, INTERRUPTED_NOTICE, MODEL_FALLBACK_TEXT } from "@seework/shared";
import type { FeedItem } from "./useServer";

type FailedItem = Extract<FeedItem, { kind: "error" }>;

/** تبديل المحرّك ونقل السياق: سطر في تغييرات لوحة «البيئة»، مو وسط الرسائل */
export const isEngineSwitch = (it: FeedItem) => it.kind === "handoff" || (it.kind === "notice" && !it.action && it.text.startsWith(ENGINE_SWITCH_PREFIX));

/** تبدّل المحرّك في هذي المحادثة (نقل المحادثة لمشروع ما هو تبديل) */
export const engineSwitched = (feed: readonly FeedItem[]) => feed.some((it) => isEngineSwitch(it) && (it.kind !== "handoff" || it.from !== it.to));

/** تنبيه من المحرّك (نموذج تبدّل، إعداد ما اشتغل). المحادثات القديمة محفوظة بدون العلامة، فنعرف تبديل النموذج من نصه */
const isWarning = (it: FeedItem): boolean => it.kind === "notice" && !it.action && !it.compact && (!!it.warn || it.text.includes(MODEL_FALLBACK_TEXT));

/**
 * رسالة فشل المحرّك قبل ما يسوي أي شي لها: الخطأ علامة جنبها بدل بطاقة كاملة.
 * لو بدأ الوكيل يشتغل ثم فشل، الخطأ يبقى مكانه في المحادثة.
 */
export function failedPrompts(feed: readonly FeedItem[]): { byUser: Map<string, FailedItem>; warnings: Map<string, string[]>; hidden: Set<string> } {
  const byUser = new Map<string, FailedItem>();
  const warnings = new Map<string, string[]>();
  let lastUser: string | null = null;
  const hidden = new Set<string>();
  let user: string | null = null;
  // انقطاع الدور علامة على آخر رسالة، وتروح أول ما يصير بعده شي (رسالة أو رد)
  let cut: string | null = null;
  for (const it of feed) {
    if (it.kind === "user") lastUser = it.key;
    if (it.kind === "notice" && it.text === INTERRUPTED_NOTICE) {
      if (lastUser) hidden.add(it.key);
      cut = lastUser;
      continue;
    }
    if (it.kind !== "notice" && it.kind !== "handoff") cut = null;
    if (it.kind === "notice" && isWarning(it)) {
      // تنبيه قبل أول رسالة يبقى سطر: ما فيه رسالة نعلّقه عليها
      if (!lastUser) continue;
      const list = warnings.get(lastUser) ?? [];
      if (!list.includes(it.text)) warnings.set(lastUser, [...list, it.text]);
      hidden.add(it.key);
    } else if (it.kind === "user") user = it.steered ? null : it.key;
    else if (it.kind === "error" && it.engineFailure) {
      if (!user) continue;
      byUser.set(user, it);
      hidden.add(it.key);
    } else if (it.kind !== "notice" && it.kind !== "handoff" && it.kind !== "turn") user = null;
  }
  if (cut) warnings.set(cut, [...(warnings.get(cut) ?? []), INTERRUPTED_NOTICE]);
  return { byUser, warnings, hidden };
}

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
/** بين أعلى الشاشة والرسالة الجديدة */
const TOP_GAP = 16;

/**
 * بعد ما ترسل، رسالتك تطلع لأعلى الشاشة والرد تحتها: مساحة فاضية آخر المحادثة تكمّل طول الشاشة، وتنقص مع طول الرد لين تختفي.
 * المحادثة اللي تنفتح من جديد بدون مساحة.
 * ترجّع دالة تضبط المساحة الحين: اللي ينزل لآخر المحادثة يناديها قبل، وإلا ينزل بطول الرد الجديد ورسالتك تتحرك.
 */
export function useFreshTurn(spacer: RefObject<HTMLElement | null>, mine: { count: number; key: string | undefined }): () => void {
  const seen = useRef<number | null>(null);
  const anchor = useRef<string | null>(null);
  const fit = useCallback(() => {
    const el = spacer.current;
    const view = el?.closest<HTMLElement>(".chat-scroll");
    const column = el?.closest<HTMLElement>(".chat-col");
    if (!el || !view || !column) return;
    const msg = anchor.current ? view.querySelector(`[data-user-msg="${CSS.escape(anchor.current)}"]`) : null;
    let height = 0;
    if (msg) {
      const box = el.getBoundingClientRect();
      const below = column.getBoundingClientRect().bottom - box.bottom + (parseFloat(getComputedStyle(view).paddingBottom) || 0);
      height = Math.max(0, view.clientHeight - TOP_GAP - below - (box.top - msg.getBoundingClientRect().top));
    }
    // بدون تقريب: بكسل زيادة أو ناقص مع كل سطر يبان رجفة
    if (Math.abs(height - (parseFloat(el.style.height) || 0)) > 0.01) el.style.height = `${height}px`;
  }, [spacer]);
  useIsoLayoutEffect(() => {
    const before = seen.current;
    seen.current = mine.count;
    // رسالة زادت على محادثة معروضة = انرسلت الحين. رجوع الاتصال يعيد بناء المحادثة بنفس العدد ومفاتيح جديدة
    if (mine.key && ((before && mine.count === before + 1) || (anchor.current && mine.count === before))) anchor.current = mine.key;
    fit();
  }, [mine.count, mine.key, fit]);
  useEffect(() => {
    const el = spacer.current;
    const view = el?.closest<HTMLElement>(".chat-scroll");
    const column = el?.closest<HTMLElement>(".chat-col");
    if (!column || !view || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(fit);
    watch.observe(column);
    watch.observe(view);
    return () => watch.disconnect();
  }, [spacer, fit]);
  return fit;
}
