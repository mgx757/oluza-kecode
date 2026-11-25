import { useEffect, useRef } from "react";
import type { MenuCommand } from "./commands";

/** معرّف عنصر في القائمة (لـ aria-activedescendant في المربع) */
export const commandOptionId = (menuId: string, i: number) => `${menuId}-opt-${i}`;

/** وصف بسطر واحد: أول سطر بدون Markdown، ومقصوص عند نهاية أول جملة لو طويل (الكامل في التلميح) */
export function oneLine(text: string | undefined, max = 80): string {
  const first = (text ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !/^(-{3,}|#{1,6}\s*$)/.test(l)) ?? "";
  let t = first
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[`*_~>#]+/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (t.length > max) {
    const cut = t.slice(0, max).search(/[.!؟?:؛](\s|$)(?!.*[.!؟?:؛](\s|$))/);
    t = cut > 24 ? t.slice(0, cut + 1) : t.slice(0, max - 1).trimEnd() + "…";
  }
  return t;
}

/** عنوان كل مجموعة في القائمة */
export const groupTitle = (group: MenuCommand["group"] | "basic", engineLabel: string) => (group === "basic" ? "الأساسية" : group === "seework" ? "أوامر SeeWork" : group === "skills" ? "المهارات" : `أوامر وسكلز ${engineLabel}`);

/**
 * قائمة الأوامر فوق مربع الكتابة: الاسم (LTR) والوصف والـ argument-hint.
 * التنقل بالأسهم وEnter/Tab والإغلاق بـ Esc يديره المربع (الفوكس يبقى في الـ textarea)؛ القائمة listbox والعنصر الحالي بـ aria-activedescendant.
 */
export function CommandMenu(props: { id: string; items: MenuCommand[]; active: number; engineLabel: string; loading: boolean; error?: string | null; onPick: (c: MenuCommand) => void; onHover: (i: number) => void }) {
  const activeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [props.active]);

  let lastGroup: MenuCommand["group"] | "basic" | null = null;
  return (
    <div className="cmd-menu" id={props.id} role="listbox" aria-label="الأوامر">
      {props.items.length === 0 && !props.loading && <p className="cmd-empty muted">ما فيه أمر يطابق.</p>}
      {props.items.map((c, i) => {
        const g = c.basic ? "basic" : c.group;
        const header = g !== lastGroup;
        lastGroup = g;
        const on = i === props.active;
        return (
          <div key={`${c.group}:${c.name}`} role="presentation">
            {header && <div className="cmd-group">{groupTitle(g, props.engineLabel)}</div>}
            <button
              ref={on ? activeRef : undefined}
              id={commandOptionId(props.id, i)}
              type="button"
              role="option"
              aria-selected={on}
              className={`cmd-item ${on ? "active" : ""}`}
              title={[c.invoke ?? `/${c.name}`, c.argumentHint, c.description].filter(Boolean).join(" ")}
              tabIndex={-1}
              // mousedown بدل click: ما نخلي الفوكس يطلع من مربع الكتابة
              onMouseDown={(e) => {
                e.preventDefault();
                props.onPick(c);
              }}
              onMouseEnter={() => props.onHover(i)}
            >
              <bdi dir="ltr" className="cmd-name mono">
                {c.invoke ?? `/${c.name}`}
              </bdi>
              <span className="cmd-desc muted" dir="auto">
                {oneLine(c.description)}
              </span>
            </button>
          </div>
        );
      })}
      {props.loading && <p className="cmd-foot muted">جاري جلب أوامر {props.engineLabel}…</p>}
      {props.error && <p className="cmd-foot muted">{props.error}</p>}
    </div>
  );
}

