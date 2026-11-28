import { useState } from "react";
import { TASK_MAX_TITLE, type TaskList } from "@seework/shared";
import { IconPencil, IconPlus, IconSidebarCollapse, IconSidebarExpand, IconTrash } from "./icons";
import { InlineRename, ItemMenu, KebabButton, useItemMenu } from "./SessionMenu";
import { num } from "./sessionUi";
import { SMART_VIEWS, SMART_VIEW_LABEL, type SmartView } from "./tasksModel";

/** المختار في الشريط: عرض ذكي (كل المشاريع) أو قائمة في المشروع الحالي (all = كل القوائم) */
export type TasksSel = { kind: "smart"; id: SmartView } | { kind: "list"; id: string };

const SMART_TONE: Record<SmartView, string> = { mine: "warning", running: "accent", failed: "danger" };

/** شريط القوائم (بداية السطر، ينطوي): مبدّل المشروع، العروض الذكية عبر كل المشاريع، ثم قوائم المشروع مع «+ قائمة» و⋮ */
export function TasksRail(props: {
  open: boolean;
  onToggle: () => void;
  projects: { key: string; dir: string; name: string }[];
  current: string;
  onProject: (dir: string) => void;
  smartCounts: Record<SmartView, number>;
  lists: TaskList[];
  listCounts: Map<string, number>;
  total: number;
  sel: TasksSel;
  onSel: (s: TasksSel) => void;
  connected: boolean;
  onNewList: (name: string) => void;
  onRenameList: (l: TaskList, name: string) => void;
  onDeleteList: (l: TaskList) => void;
}) {
  const [adding, setAdding] = useState(false);
  const isSel = (s: TasksSel) => props.sel.kind === s.kind && props.sel.id === s.id;
  return (
    <nav className={`tk-rail ui-panel ${props.open ? "" : "closed"}`} aria-label="قوائم المهام">
      <div className="tk-rail-head">
        {props.open && (
          <label className="tk-project">
            <span className="sr-only">المشروع</span>
            <select value={props.current} onChange={(e) => props.onProject(e.target.value)} aria-label="المشروع">
              {props.projects.map((p) => (
                <option key={p.key} value={p.dir}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <button type="button" className="icon-btn small" aria-expanded={props.open} aria-label={props.open ? "طي شريط القوائم" : "فتح شريط القوائم"} title={props.open ? "طي الشريط" : "فتح الشريط"} onClick={props.onToggle}>
          {props.open ? <IconSidebarCollapse size={15} /> : <IconSidebarExpand size={15} />}
        </button>
      </div>

      <section className="tk-rail-sec" aria-labelledby="tk-smart-h">
        {props.open && (
          <h3 id="tk-smart-h" className="tk-rail-title">
            عروض ذكية
          </h3>
        )}
        <ul className="tk-rail-list" role="list">
          {SMART_VIEWS.map((v) => (
            <li key={v}>
              <button type="button" className="tk-rail-item" aria-current={isSel({ kind: "smart", id: v }) ? "true" : undefined} title={`${SMART_VIEW_LABEL[v]} (كل المشاريع)`} onClick={() => props.onSel({ kind: "smart", id: v })}>
                <span className={`tk-smart-dot tone-${SMART_TONE[v]} ${v === "running" && props.smartCounts[v] ? "pulse" : ""}`} aria-hidden="true" />
                {props.open ? <span className="tk-rail-name">{SMART_VIEW_LABEL[v]}</span> : <span className="sr-only">{SMART_VIEW_LABEL[v]}</span>}
                {props.smartCounts[v] > 0 && <span className={`tk-count ${v === "mine" ? "hot" : ""}`}>{num(props.smartCounts[v])}</span>}
              </button>
            </li>
          ))}
        </ul>
      </section>

      {props.open && (
        <section className="tk-rail-sec tk-rail-lists" aria-labelledby="tk-lists-h">
          <h3 id="tk-lists-h" className="tk-rail-title">
            القوائم
          </h3>
          <ul className="tk-rail-list" role="list">
            <li>
              <button type="button" className="tk-rail-item" aria-current={isSel({ kind: "list", id: "all" }) ? "true" : undefined} onClick={() => props.onSel({ kind: "list", id: "all" })}>
                <span className="tk-rail-name">كل القوائم</span>
                <span className="tk-count">{num(props.total)}</span>
              </button>
            </li>
            {props.lists.map((l) => (
              <ListItem key={l.id} list={l} count={props.listCounts.get(l.id) ?? 0} active={isSel({ kind: "list", id: l.id })} connected={props.connected} onPick={() => props.onSel({ kind: "list", id: l.id })} onRename={(n) => props.onRenameList(l, n)} onDelete={() => props.onDeleteList(l)} />
            ))}
            <li>
              {adding ? (
                <InlineRename
                  value=""
                  label="اسم القائمة الجديدة"
                  max={TASK_MAX_TITLE}
                  onSave={(n) => {
                    setAdding(false);
                    props.onNewList(n);
                  }}
                  onCancel={() => setAdding(false)}
                />
              ) : (
                <button type="button" className="tk-rail-item tk-rail-add" disabled={!props.connected} onClick={() => setAdding(true)}>
                  <IconPlus size={14} />
                  <span className="tk-rail-name">قائمة</span>
                </button>
              )}
            </li>
          </ul>
        </section>
      )}
    </nav>
  );
}

function ListItem(props: { list: TaskList; count: number; active: boolean; connected: boolean; onPick: () => void; onRename: (name: string) => void; onDelete: () => void }) {
  const menu = useItemMenu();
  const [renaming, setRenaming] = useState(false);
  const l = props.list;
  return (
    <li className="tk-rail-row" onContextMenu={menu.handlers.onContextMenu} onKeyDown={(e) => void menu.handlers.onKeyDown(e)}>
      {renaming ? (
        <InlineRename
          value={l.name}
          label="اسم القائمة"
          max={TASK_MAX_TITLE}
          onSave={(n) => {
            setRenaming(false);
            props.onRename(n);
          }}
          onCancel={() => setRenaming(false)}
        />
      ) : (
        <button type="button" className="tk-rail-item" aria-current={props.active ? "true" : undefined} onClick={props.onPick} onDoubleClick={() => props.connected && setRenaming(true)}>
          <span className="tk-rail-name" dir="auto">
            {l.name}
          </span>
          <span className="tk-count">{num(props.count)}</span>
        </button>
      )}
      {!renaming && props.connected && <KebabButton menu={menu} label={`خيارات القائمة ${l.name}`} />}
      <ItemMenu
        menu={menu}
        label={`خيارات القائمة ${l.name}`}
        actions={[
          { id: "rename", label: "إعادة تسمية", icon: <IconPencil size={15} />, onSelect: () => setRenaming(true) },
          { id: "delete", label: "حذف", icon: <IconTrash size={15} />, danger: true, divider: true, onSelect: props.onDelete },
        ]}
      />
    </li>
  );
}
