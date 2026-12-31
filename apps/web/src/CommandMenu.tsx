import { useEffect, useRef } from "react";
import type { Engine } from "@seework/shared";
import { COMMAND_GROUPS, skillLabels, type MenuCommand } from "./commands";
import { composerText as tx } from "./composerLocale";
import { EngineErrorMessage } from "./EngineErrorMessage";

/** معرّف عنصر في القائمة (لـ aria-activedescendant في المربع) */
export const commandOptionId = (menuId: string, i: number) => `${menuId}-opt-${i}`;

/** عنوان كل مجموعة في القائمة */
export function groupTitle(group: MenuCommand["group"], engineLabel: string) {
  if (group === "seework") return tx("أوامر SeeWork", "SeeWork commands");
  return group === "engine" ? tx(`أوامر ${engineLabel}`, `${engineLabel} commands`) : tx("المهارات", "Skills");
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
export function CommandMenu(props: { id: string; items: MenuCommand[]; active: number; engine: Engine; engineLabel: string; loading: boolean; error: string | null; onPick: (c: MenuCommand) => void; onHover: (i: number) => void }) {
  const activeRef = useRef<HTMLButtonElement>(null);
  const activeName = props.items[props.active]?.name;
  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [props.active, activeName]);

  const indexed = props.items.map((command, index) => ({ command, index }));
  return (
    <div className="composer-popover composer-slash" data-command-ui>
      <div className="composer-menu-list" id={props.id} role="listbox" aria-label={tx("الأوامر", "Slash commands")} aria-busy={props.loading}>
      {props.items.length === 0 && !props.loading && props.error === null && <p className="cmd-empty muted" role="status">{tx("لا يوجد أمر مطابق.", "No matching commands.")}</p>}
      {COMMAND_GROUPS.map((group) => {
        const rows = indexed.filter(({ command }) => command.group === group);
        if (!rows.length) return null;
        const heading = `${props.id}-${group}`;
        return (
          <div className="cmd-section" key={group} role="group" aria-labelledby={heading}>
            <div className="composer-menu-title" id={heading}>{tx(groupTitle(group, props.engineLabel), group === "seework" ? "SeeWork commands" : group === "engine" ? `${props.engineLabel} commands` : "Skills")}</div>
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
                  <span className={`cmd-desc muted ${c.group === "skill" ? "skill-description" : ""}`} dir="auto">{c.description}</span>
                  {c.skill && <SkillOrigin skill={c.skill} />}
                </button>
              );
            })}
          </div>
        );
      })}
      {props.loading && <p className="cmd-foot muted" role="status">{tx(`جارٍ جلب أوامر ${props.engineLabel}…`, `Loading ${props.engineLabel} commands…`)}</p>}
      </div>
      {props.error !== null && <div className="cmd-foot muted" role="status">
        <EngineErrorMessage message={props.error} engine={props.engine} context={tx("تعذّر تحميل قائمة الأوامر.", "Couldn’t load the command list.")} />
      </div>}
    </div>
  );
}

