/**
 * فهرس رسائلك على طرف المحادثة: شرطة لكل رسالة، والحالية أوضح. تمرير الماوس يفتح القائمة بنصوصها، والضغط ينقلك لها.
 * الشرطات هي الأزرار الفعلية (لوحة المفاتيح وقارئ الشاشة)، والقائمة المفتوحة للماوس.
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import { composerText as tx } from "./composerLocale";

export interface RailItem { key: string; text: string }

/** الرسالة اللي وصل لها التمرير: آخر وحدة عدّت أعلى الشاشة، وفي آخر المحادثة الأخيرة */
export function currentMessage(tops: ReadonlyArray<{ key: string; top: number }>, atEnd: boolean): string | null {
  if (atEnd) return tops.at(-1)?.key ?? null;
  let on = tops[0]?.key ?? null;
  for (const t of tops) if (t.top <= 96) on = t.key;
  return on;
}

export function MessageRail({ items, view, onJump }: { items: RailItem[]; view: RefObject<HTMLElement | null>; onJump: (key: string) => void }) {
  const [on, setOn] = useState<string | null>(null);
  const rail = useRef<HTMLOListElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const last = items.at(-1)?.key;
  useEffect(() => {
    const el = view.current;
    if (!el) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const top = el.getBoundingClientRect().top;
      const tops = [...el.querySelectorAll<HTMLElement>("[data-user-msg]")].map((m) => ({ key: m.dataset.userMsg!, top: m.getBoundingClientRect().top - top }));
      setOn(currentMessage(tops, el.scrollTop + el.clientHeight >= el.scrollHeight - 4));
    };
    const soon = () => { frame ||= requestAnimationFrame(read); };
    soon();
    el.addEventListener("scroll", soon, { passive: true });
    return () => {
      el.removeEventListener("scroll", soon);
      cancelAnimationFrame(frame);
    };
  }, [view, last]);
  // الحالية تبقى ظاهرة في الفهرس الطويل، بدون ما تتحرك المحادثة نفسها
  useEffect(() => {
    for (const box of [rail.current, list.current]) {
      const row = box?.querySelector<HTMLElement>("[data-on]");
      if (!box || !row) continue;
      if (row.offsetTop < box.scrollTop || row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = row.offsetTop - box.clientHeight / 2;
    }
  }, [on]);
  if (items.length < 2) return null;
  const label = (it: RailItem) => it.text.replace(/\s+/g, " ").trim().slice(0, 140);
  return (
    <div className="msg-rail-slot">
      <nav className="msg-rail" aria-label={tx("فهرس رسائلك", "Your messages")}>
        <ol ref={rail} className="msg-rail-dashes">
          {items.map((it) => (
            <li key={it.key} data-on={it.key === on || undefined}>
              <button type="button" aria-label={label(it)} aria-current={it.key === on ? "true" : undefined} onClick={() => onJump(it.key)}><span aria-hidden="true" /></button>
            </li>
          ))}
        </ol>
        <ul ref={list} className="msg-rail-list" aria-hidden="true">
          {items.map((it) => (
            <li key={it.key} data-on={it.key === on || undefined}>
              <button type="button" tabIndex={-1} onClick={() => onJump(it.key)}><bdi>{label(it)}</bdi></button>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
