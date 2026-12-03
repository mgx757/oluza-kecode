import { useEffect, useRef } from "react";
import { COMMAND_GROUPS, skillLabels, type MenuCommand } from "./commands";

/** معرّف عنصر في القائمة (لـ aria-activedescendant في المربع) */
export const commandOptionId = (menuId: string, i: number) => `${menuId}-opt-${i}`;

/** عنوان كل مجموعة في القائمة */
export function groupTitle(group: MenuCommand["group"], engineLabel: string) {
  if (group === "kecode") return "أوامر Kecode";
  return group === "engine" ? `أوامر ${engineLabel}` : "المهارات";
}

export function SkillOrigin({ skill }: { skill: NonNullable<MenuCommand["skill"]> }) {
  const { provider, source } = skillLabels(skill);
  return <span className="cmd-source">
    <bdi>{provider}</bdi> · <bdi>{source}</bdi>
  </span>;
}

/**
 * قائمة الأوامر فوق مربع الكتابة: الاسم (LTR) والوصف والـ argument-hint.
 * التنقل بالأسهم وEnter/Tab والإغلاق بـ Esc يديره المربع (الفوكس يبقى في الـ textarea)؛ القائمة listbox والعنصر الحالي بـ aria-activedescendant.
 */
export function CommandMenu(props: { id: string; items: MenuCommand[]; active: number; engineLabel: string; loading: boolean; error?: string | null; onPick: (c: MenuCommand) => void; onHover: (i: number) => void }) {
  const activeRef = useRef<HTMLButtonElement>(null);
  const activeName = props.items[props.active]?.name;
  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [props.active, activeName]);

  const indexed = props.items.map((command, index) => ({ command, index }));
  return (
    <div className="cmd-menu" id={props.id} role="listbox" aria-label="الأوامر" aria-busy={props.loading}>
      {props.items.length === 0 && !props.loading && !props.error && <p className="cmd-empty muted" role="status">ما فيه أمر يطابق.</p>}
      {COMMAND_GROUPS.map((group) => {
        const rows = indexed.filter(({ command }) => command.group === group);
        if (!rows.length) return null;
        const heading = `${props.id}-${group}`;
        return (
          <div className="cmd-section" key={group} role="group" aria-labelledby={heading}>
            <div className="cmd-group" id={heading}>{groupTitle(group, props.engineLabel)}</div>
            {rows.map(({ command: c, index }) => {
              const on = index === props.active;
              return (
                <button
                  key={c.name}
                  ref={on ? activeRef : undefined}
                  id={commandOptionId(props.id, index)}
                  type="button"
                  role="option"
                  aria-selected={on}
                  className={`cmd-item ${on ? "active" : ""}`}
                  tabIndex={-1}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => props.onPick(c)}
                  onPointerMove={(e) => { if (e.pointerType === "mouse") props.onHover(index); }}
                >
                  <span className="cmd-title">
                    <bdi dir="ltr" className="cmd-name mono">/{c.name}</bdi>
                    {c.argumentHint && <bdi dir="ltr" className="cmd-hint mono muted">{c.argumentHint}</bdi>}
                  </span>
                  <span className="cmd-desc muted" dir="auto">{c.description}</span>
                  {c.skill && <SkillOrigin skill={c.skill} />}
                </button>
              );
            })}
          </div>
        );
      })}
      {props.loading && <p className="cmd-foot muted" role="status">جاري جلب أوامر {props.engineLabel}…</p>}
      {props.error && <p className="cmd-foot muted" role="status">{props.error}</p>}
    </div>
  );
}

