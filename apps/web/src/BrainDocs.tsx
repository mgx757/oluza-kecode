import { useState } from "react";
import type { BrainDoc, BrainImport } from "@seework/shared";
import { IconCopy, IconFile, IconPencil, IconPlus, IconTrash } from "./icons";
import { BRAIN_TEMPLATES, docBytes, kb } from "./brainModel";
import { agoLabel } from "./projectsModel";
import { ItemMenu, KebabButton, useItemMenu, type MenuAction } from "./SessionMenu";

/** وجهة «نقل إلى»: العامة أو مشروع آخر */
export interface MoveTarget {
  id: string;
  label: string;
}

/**
 * عمود الوثائق (300px): «وثائق <النطاق>» و«+»، وصفوف بمقبض سحب والعنوان والحجم ووقت التعديل وشارة «لم تُحقن»؛
 * السحب (أو Alt+↑/↓) = ترتيب الحقن. تحت القائمة: قوالب، واستيراد CLAUDE.md / AGENTS.md لو موجودة.
 */
export function BrainDocs(props: {
  title: string;
  docs: BrainDoc[];
  saved: BrainDoc[];
  sel: string | null;
  dropped: ReadonlySet<string>;
  canAdd: boolean;
  imports: BrainImport[];
  moveTargets: MoveTarget[];
  onSel: (id: string) => void;
  onOpen: (id: string) => void;
  onAdd: () => void;
  onTemplate: (t: (typeof BRAIN_TEMPLATES)[number]) => void;
  onImport: (i: BrainImport) => void;
  onReorder: (id: string, to: number) => void;
  onRename: (id: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (d: BrainDoc) => void;
  onMove: (d: BrainDoc, target: MoveTarget) => void;
}) {
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; after: boolean } | null>(null);
  const savedById = new Map(props.saved.map((d) => [d.id, d]));
  /** صف واحد يدخله Tab (المختار، وإلا الأول) */
  const selIn = props.docs.some((d) => d.id === props.sel);

  const focusRow = (id: string) => requestAnimationFrame(() => document.querySelector<HTMLElement>(`.br-doc[data-id="${CSS.escape(id)}"]`)?.focus());
  const onKey = (e: React.KeyboardEvent, d: BrainDoc, i: number) => {
    const n = props.docs.length;
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      const to = e.key === "ArrowUp" ? i - 1 : i + 1;
      if (to < 0 || to >= n) return;
      props.onReorder(d.id, to);
      focusRow(d.id);
      return;
    }
    const go = (j: number) => {
      const t = props.docs[Math.max(0, Math.min(n - 1, j))];
      if (!t) return;
      props.onSel(t.id);
      focusRow(t.id);
    };
    if (e.key === "ArrowDown") (e.preventDefault(), go(i + 1));
    else if (e.key === "ArrowUp") (e.preventDefault(), go(i - 1));
    else if (e.key === "Home") (e.preventDefault(), go(0));
    else if (e.key === "End") (e.preventDefault(), go(n - 1));
    else if (e.key === "Enter") (e.preventDefault(), props.onOpen(d.id));
  };

  const drop = (target: BrainDoc) => {
    if (!drag || drag === target.id || !over) return;
    const without = props.docs.filter((x) => x.id !== drag);
    const at = without.findIndex((x) => x.id === target.id);
    props.onReorder(drag, at + (over.after ? 1 : 0));
  };

  return (
    <section className="br-docs" aria-labelledby="br-docs-h">
      <header className="br-docs-head">
        <h2 id="br-docs-h" className="br-docs-title" dir="auto">
          {props.title}
        </h2>
        <button type="button" className="tk-tool" aria-label="وثيقة جديدة" title="وثيقة جديدة" disabled={!props.canAdd} onClick={props.onAdd}>
          <IconPlus size={16} />
        </button>
      </header>
      <div className="br-docs-scroll">
        {props.docs.length ? (
          <ul className="br-doc-list" role="listbox" aria-label="الوثائق بترتيب الحقن" aria-describedby="br-docs-hint">
            {props.docs.map((d, i) => {
              const old = savedById.get(d.id);
              const changed = !old || old.title !== d.title || old.content !== d.content || props.saved.indexOf(old) !== i;
              return (
                <DocRow
                  key={d.id}
                  doc={d}
                  index={i}
                  selected={d.id === props.sel}
                  focusable={d.id === props.sel || (!selIn && i === 0)}
                  changed={changed}
                  dropped={props.dropped.has(d.id)}
                  dragging={drag === d.id}
                  over={over?.id === d.id ? (over.after ? "after" : "before") : null}
                  onClick={() => props.onSel(d.id)}
                  onKeyDown={(e) => onKey(e, d, i)}
                  onDragStart={(e) => {
                    setDrag(d.id);
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", d.id);
                  }}
                  onDragOver={(e) => {
                    if (!drag) return;
                    e.preventDefault();
                    const r = e.currentTarget.getBoundingClientRect();
                    setOver({ id: d.id, after: e.clientY > r.top + r.height / 2 });
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    drop(d);
                    setDrag(null);
                    setOver(null);
                  }}
                  onDragEnd={() => {
                    setDrag(null);
                    setOver(null);
                  }}
                  actions={[
                    { id: "rename", label: "إعادة تسمية", icon: <IconPencil size={15} />, onSelect: () => props.onRename(d.id) },
                    { id: "dup", label: "تكرار", icon: <IconCopy size={15} />, onSelect: () => props.onDuplicate(d.id) },
                    ...props.moveTargets.map((t, k) => ({ id: `move:${t.id}`, label: `نقل إلى ${t.label}`, icon: <IconFile size={15} />, divider: k === 0, onSelect: () => props.onMove(d, t) })),
                    { id: "delete", label: "حذف", icon: <IconTrash size={15} />, danger: true, divider: true, onSelect: () => props.onDelete(d) },
                  ]}
                />
              );
            })}
          </ul>
        ) : (
          <p className="muted br-docs-empty">ما فيه وثائق هنا بعد. ابدأ بقالب أو وثيقة فاضية.</p>
        )}
        <p id="br-docs-hint" className="sr-only">
          الترتيب = ترتيب الحقن. ↑↓ للتنقل، Enter للفتح، Alt+↑/↓ لتحريك الوثيقة.
        </p>

        <div className="br-templates" role="group" aria-label="قوالب">
          <span className="br-templates-label">قوالب</span>
          <div className="br-chips">
            {BRAIN_TEMPLATES.map((t) => (
              <button key={t.id} type="button" className="chip-btn" disabled={!props.canAdd} title={`وثيقة جديدة: ${t.title}`} onClick={() => props.onTemplate(t)}>
                + {t.title}
              </button>
            ))}
          </div>
        </div>
        {props.imports.length > 0 && (
          <div className="br-templates" role="group" aria-label="استيراد">
            <span className="br-templates-label">استيراد (نسخة للقراءة، المستودع ما يتغيّر)</span>
            <div className="br-chips">
              {props.imports.map((im) => (
                <button key={im.name} type="button" className="chip-btn" disabled={!props.canAdd} title={`وثيقة جديدة بمحتوى ${im.name} (${kb(new TextEncoder().encode(im.content).length)})`} onClick={() => props.onImport(im)}>
                  استيراد من <bdi dir="ltr">{im.name}</bdi>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function DocRow(props: {
  doc: BrainDoc;
  index: number;
  selected: boolean;
  focusable: boolean;
  changed: boolean;
  dropped: boolean;
  dragging: boolean;
  over: "before" | "after" | null;
  actions: MenuAction[];
  onClick: () => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
  onDragStart: (e: React.DragEvent) => void;
  onDragOver: (e: React.DragEvent) => void;
  onDrop: (e: React.DragEvent) => void;
  onDragEnd: () => void;
}) {
  const menu = useItemMenu();
  const d = props.doc;
  return (
    <li
      className={`br-doc-row ${props.dragging ? "dragging" : ""} ${props.over ? `over-${props.over}` : ""}`}
      draggable
      onDragStart={props.onDragStart}
      onDragOver={props.onDragOver}
      onDrop={props.onDrop}
      onDragEnd={props.onDragEnd}
      onContextMenu={menu.handlers.onContextMenu}
    >
      <span className="br-handle" aria-hidden="true" title="اسحب لتغيير ترتيب الحقن">
        ⋮⋮
      </span>
      <button
        type="button"
        role="option"
        aria-selected={props.selected}
        className="br-doc"
        data-id={d.id}
        tabIndex={props.focusable ? 0 : -1}
        onClick={props.onClick}
        onKeyDown={(e) => {
          if (menu.handlers.onKeyDown(e)) return;
          props.onKeyDown(e);
        }}
      >
        <span className="br-doc-top">
          <span className="br-doc-title" dir="auto">
            {d.title || "بدون عنوان"}
          </span>
          {props.changed && <span className="br-dirty" role="img" aria-label="غير محفوظ" title="غير محفوظ" />}
        </span>
        <span className="br-doc-meta">
          <span dir="ltr">{kb(docBytes(d))}</span>
          <span>·</span>
          <span>{agoLabel(d.updatedAt)}</span>
          {props.dropped && <span className="badge tone-danger br-dropped">لم تُحقن</span>}
        </span>
      </button>
      <KebabButton menu={menu} label={`خيارات ${d.title}`} />
      <ItemMenu menu={menu} label={`خيارات ${d.title}`} actions={props.actions} />
    </li>
  );
}
