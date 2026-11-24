import { useEffect, useRef } from "react";
import type { MenuCommand } from "./commands";

/** معرّف عنصر في القائمة (لـ aria-activedescendant في المربع) */
export const commandOptionId = (menuId: string, i: number) => `${menuId}-opt-${i}`;

/** عنوان كل مجموعة في القائمة */
export const groupTitle = (group: MenuCommand["group"], engineLabel: string) => (group === "seework" ? "أوامر SeeWork" : group === "skills" ? "المهارات" : `أوامر وسكلز ${engineLabel}`);

/**
 * قائمة الأوامر فوق مربع الكتابة: الاسم (LTR) والوصف والـ argument-hint.
 * التنقل بالأسهم وEnter/Tab والإغلاق بـ Esc يديره المربع (الفوكس يبقى في الـ textarea)؛ القائمة listbox والعنصر الحالي بـ aria-activedescendant.
 */
export function CommandMenu(props: { id: string; items: MenuCommand[]; active: number; engineLabel: string; loading: boolean; error?: string | null; onPick: (c: MenuCommand) => void; onHover: (i: number) => void }) {
  const activeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [props.active]);

  let lastGroup: MenuCommand["group"] | null = null;
  return (
    <div className="cmd-menu" id={props.id} role="listbox" aria-label="الأوامر">
      {props.items.length === 0 && !props.loading && <p className="cmd-empty muted">ما فيه أمر يطابق.</p>}
      {props.items.map((c, i) => {
        const header = c.group !== lastGroup;
        lastGroup = c.group;
        const on = i === props.active;
        return (
          <div key={`${c.group}:${c.name}`} role="presentation">
            {header && <div className="cmd-group">{groupTitle(c.group, props.engineLabel)}</div>}
            <button
              ref={on ? activeRef : undefined}
              id={commandOptionId(props.id, i)}
              type="button"
              role="option"
              aria-selected={on}
              className={`cmd-item ${on ? "active" : ""}`}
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
              {c.argumentHint && (
                <bdi dir="ltr" className="cmd-hint mono muted">
                  {c.argumentHint}
                </bdi>
              )}
              <span className="cmd-desc muted" dir="auto">
                {c.description}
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

