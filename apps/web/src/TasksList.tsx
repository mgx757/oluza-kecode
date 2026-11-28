import { useEffect, useRef, useState } from "react";
import { APPROVAL_MODE_LABEL, TASK_ENGINES, TASK_MAX_TITLE, TASK_STATUSES, TASK_STATUS_LABEL, type ApprovalMode, type Task, type TaskEngine, type TaskList } from "@seework/shared";
import { EngineLogo } from "./engineLogos";
import { IconCheck, IconChevron, IconChevronStart, IconClock, IconClose, IconCopy, IconLock, IconPencil, IconPlay, IconPlus, IconRetry, IconSearch, IconSliders, IconSparkle, IconTrash } from "./icons";
import { Modal } from "./Modal";
import { ItemMenu, KebabButton, useItemMenu, type MenuAction } from "./SessionMenu";
import { num } from "./sessionUi";
import { RUN_RESULT_LABEL, TASK_GROUP_LABEL, ago, engineLabel, lastRun, runMark, taskStatusLabel, taskTone, type TaskGroup } from "./tasksModel";

/** تخصيص العرض (المحرّك، الحالة، الوضع) */
export interface ViewFilter {
  engine: TaskEngine | "all";
  status: Task["status"] | "all";
  mode: ApprovalMode | "all";
}
export const EMPTY_VIEW_FILTER: ViewFilter = { engine: "all", status: "all", mode: "all" };
export const viewFilterActive = (f: ViewFilter) => f.engine !== "all" || f.status !== "all" || f.mode !== "all";

/** زر أيقونة 36×36 بتلميح */
export function ToolBtn(props: { label: string; onClick: () => void; disabled?: boolean; title?: string; on?: boolean; dot?: boolean; children: React.ReactNode; expanded?: boolean }) {
  return (
    <button type="button" className={`tk-tool ${props.on ? "on" : ""}`} aria-label={props.label} title={props.title ?? props.label} disabled={props.disabled} aria-expanded={props.expanded} onClick={props.onClick}>
      {props.children}
      {props.dot && <span className="tk-tool-dot" aria-hidden="true" />}
    </button>
  );
}

/** رأس القائمة (48px): الاسم والعدد، ثم بحث يتوسّع، تخصيص، ✦ خطة، ⏱ جدولة، ▶ تشغيل، و«+ مهمة» */
export function TasksHeader(props: {
  title: string;
  count: number;
  query: string;
  onQuery: (q: string) => void;
  filter: ViewFilter;
  onFilter: (f: ViewFilter) => void;
  connected: boolean;
  canProject: boolean;
  scheduleOn: boolean;
  scheduleTitle: string;
  runCount: number;
  runTitle: string;
  onPlan: () => void;
  onSchedule: () => void;
  onRun: () => void;
  onNew: () => void;
  /** أقصى عدد مهام متزامنة (لكل الخادم) */
  concurrency?: { value: number; active: number; onChange: (n: number) => void };
}) {
  const [searching, setSearching] = useState(!!props.query);
  const [custom, setCustom] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const customRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (searching) searchRef.current?.focus();
  }, [searching]);
  useEffect(() => {
    if (!custom) return;
    const onDown = (e: MouseEvent) => !customRef.current?.contains(e.target as Node) && setCustom(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setCustom(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [custom]);
  const f = props.filter;
  const active = viewFilterActive(f);
  return (
    <header className="tk-head">
      <h2 className="tk-head-title" dir="auto">
        {props.title}
        <span className="tk-head-count ui-count">{num(props.count)}</span>
      </h2>
      <div className="tk-head-tools" role="toolbar" aria-label="أدوات المهام">
        {searching ? (
          <label className="tk-search">
            <IconSearch size={14} />
            <input
              ref={searchRef}
              type="search"
              value={props.query}
              placeholder="بحث في المهام…"
              aria-label="بحث في المهام"
              dir="auto"
              onChange={(e) => props.onQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                e.preventDefault();
                e.stopPropagation();
                props.onQuery("");
                setSearching(false);
              }}
              onBlur={() => !props.query && setSearching(false)}
            />
            {props.query && (
              <button type="button" className="tk-search-x" aria-label="مسح البحث" onClick={() => props.onQuery("")}>
                <IconClose size={12} />
              </button>
            )}
          </label>
        ) : (
          <ToolBtn label="بحث" onClick={() => setSearching(true)}>
            <IconSearch size={16} />
          </ToolBtn>
        )}
        <div className="tk-custom" ref={customRef}>
          <ToolBtn label="تخصيص" title={active ? "تخصيص (فيه تصفية مفعّلة)" : "تخصيص: المحرّك والحالة والوضع"} on={custom} dot={active} expanded={custom} onClick={() => setCustom((v) => !v)}>
            <IconSliders size={16} />
          </ToolBtn>
          {custom && (
            <div className="tk-pop popover glass-strong" role="dialog" aria-label="تخصيص العرض">
              <label className="field">
                <span className="field-label">المحرّك</span>
                <select className="input" value={f.engine} onChange={(e) => props.onFilter({ ...f, engine: e.target.value as ViewFilter["engine"] })}>
                  <option value="all">الكل</option>
                  {TASK_ENGINES.map((e) => (
                    <option key={e} value={e}>
                      {engineLabel(e)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">الحالة</span>
                <select className="input" value={f.status} onChange={(e) => props.onFilter({ ...f, status: e.target.value as ViewFilter["status"] })}>
                  <option value="all">الكل</option>
                  {TASK_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {TASK_STATUS_LABEL[s]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">الوضع</span>
                <select className="input" value={f.mode} onChange={(e) => props.onFilter({ ...f, mode: e.target.value as ViewFilter["mode"] })}>
                  <option value="all">الكل</option>
                  <option value="protected">{APPROVAL_MODE_LABEL.protected}</option>
                  <option value="manual">{APPROVAL_MODE_LABEL.manual}</option>
                </select>
              </label>
              {props.concurrency && (
                <p className="field" title="أقصى عدد مهام تشتغل بنفس الوقت (لكل الخادم)؛ الزائد ينتظر في الطابور">
                  <span className="field-label">
                    متزامنة ({num(props.concurrency.active)}/{num(props.concurrency.value)})
                  </span>
                  <a href="#/settings/agents" className="link-btn">
                    تغيير السقف من الإعدادات
                  </a>
                </p>
              )}
              {active && (
                <button type="button" className="link-btn" onClick={() => props.onFilter({ engine: "all", status: "all", mode: "all" })}>
                  مسح التخصيص
                </button>
              )}
            </div>
          )}
        </div>
        <ToolBtn label="إنشاء خطة" title="إنشاء خطة: المخطّط يقرأ المشروع ويقترح مهاماً بمسودة تعدّلها قبل الحفظ" disabled={!props.connected || !props.canProject} onClick={props.onPlan}>
          <IconSparkle size={16} />
        </ToolBtn>
        <ToolBtn label="الجدولة" title={props.scheduleTitle} disabled={!props.connected || !props.canProject} dot={props.scheduleOn} onClick={props.onSchedule}>
          <IconClock size={16} />
        </ToolBtn>
        <ToolBtn label={`تشغيل القائمة${props.runCount ? ` (${num(props.runCount)})` : ""}`} title={props.runTitle} disabled={!props.connected || !props.runCount} onClick={props.onRun}>
          <IconPlay size={14} />
        </ToolBtn>
        <button type="button" className="ov-btn pri sm tk-new" disabled={!props.connected || !props.canProject} onClick={props.onNew}>
          <IconPlus size={14} />
          مهمة
        </button>
      </div>
    </header>
  );
}

/** «+ أضف مهمة…»: Enter ينشئ مهمة جديدة في القائمة الحالية، Esc يلغي */
export function QuickAdd(props: { inputRef: React.RefObject<HTMLInputElement>; disabled: boolean; listName?: string; onAdd: (title: string) => void }) {
  const [v, setV] = useState("");
  return (
    <div className="tk-quick">
      <IconPlus size={14} />
      <input
        ref={props.inputRef}
        value={v}
        maxLength={TASK_MAX_TITLE}
        disabled={props.disabled}
        placeholder={props.listName ? `أضف مهمة في «${props.listName}»…` : "أضف مهمة…"}
        aria-label="أضف مهمة"
        aria-keyshortcuts="N"
        dir="auto"
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            const t = v.replace(/\s+/g, " ").trim();
            if (!t) return;
            props.onAdd(t);
            setV("");
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            setV("");
            (e.target as HTMLInputElement).blur();
          }
        }}
      />
      {v.trim() && <kbd className="tk-quick-kbd">Enter</kbd>}
    </div>
  );
}

/** أيقونة الحالة: 🔒 بانتظار مهمة أخرى، نبض أثناء التنفيذ، ✓ مكتملة، ونقطة بلون الحالة لغيرها */
function StatusIcon({ task, mine }: { task: Task; mine: boolean }) {
  const label = mine && task.status === "running" ? "تنتظرك" : taskStatusLabel(task);
  if (task.status === "blocked")
    return (
      <span className="tk-st tk-st-lock" role="img" aria-label={label} title={label}>
        <IconLock size={13} />
      </span>
    );
  if (task.status === "done")
    return (
      <span className="tk-st tk-st-done" role="img" aria-label={label} title={label}>
        <IconCheck size={13} />
      </span>
    );
  return <span className={`tk-st tk-dot tone-${mine ? "warning" : taskTone(task)} ${task.status === "running" && !mine ? "pulse" : ""}`} role="img" aria-label={label} title={label} />;
}

export interface RowMenuHandlers {
  onOpen: () => void;
  onPrimary?: () => void;
  primaryLabel?: string;
  onDuplicate?: () => void;
  onMove?: () => void;
  onDelete?: () => void;
}

/** صف مهمة (40px): الحالة، العنوان، «بانتظار: …»، المشروع (العروض الذكية)، المحرّك، الوضع، آخر تشغيل، و⋮ */
export function TaskRowItem(props: { task: Task; mine: boolean; blockedOn?: string; project?: string; selected: boolean; menu: RowMenuHandlers; onFocusMove: (dir: 1 | -1 | "first" | "last", from: HTMLElement) => void }) {
  const t = props.task;
  const run = lastRun(t);
  const mark = runMark(run);
  const menu = useItemMenu();
  const actions: MenuAction[] = [
    { id: "edit", label: "تعديل", icon: <IconPencil size={15} />, onSelect: props.menu.onOpen },
    ...(props.menu.onPrimary && props.menu.primaryLabel
      ? [{ id: "primary", label: props.menu.primaryLabel, icon: props.menu.primaryLabel === "تشغيل" ? <IconPlay size={13} /> : <IconRetry size={15} />, onSelect: props.menu.onPrimary }]
      : []),
    ...(props.menu.onDuplicate ? [{ id: "dup", label: "تكرار", icon: <IconCopy size={15} />, onSelect: props.menu.onDuplicate }] : []),
    ...(props.menu.onMove ? [{ id: "move", label: "نقل إلى قائمة…", icon: <IconChevronStart size={15} />, onSelect: props.menu.onMove }] : []),
    ...(props.menu.onDelete ? [{ id: "delete", label: "حذف", icon: <IconTrash size={15} />, danger: true, divider: true, onSelect: props.menu.onDelete }] : []),
  ];
  return (
    <li className={`tk-row ${props.selected ? "selected" : ""}`} role="listitem" onContextMenu={menu.handlers.onContextMenu}>
      <button
        type="button"
        className="tk-row-btn"
        data-task={t.id}
        aria-current={props.selected ? "true" : undefined}
        aria-label={`${t.title} · ${props.mine ? "تنتظرك" : taskStatusLabel(t)}`}
        onClick={props.menu.onOpen}
        onKeyDown={(e) => {
          if (menu.handlers.onKeyDown(e)) return;
          const k = e.key;
          if (k === "ArrowDown" || k === "ArrowUp" || k === "Home" || k === "End") {
            e.preventDefault();
            props.onFocusMove(k === "ArrowDown" ? 1 : k === "ArrowUp" ? -1 : k === "Home" ? "first" : "last", e.currentTarget);
          }
        }}
      >
        <StatusIcon task={t} mine={props.mine} />
        <span className="tk-row-title" dir="auto">
          {t.title}
        </span>
        {props.blockedOn && (
          <span className="tk-row-wait" dir="auto" title={props.blockedOn}>
            {props.blockedOn}
          </span>
        )}
        {props.project && (
          <bdi dir="ltr" className="tk-row-project mono">
            {props.project}
          </bdi>
        )}
        <span className="tk-row-engine" title={engineLabel(t.engine)}>
          <EngineLogo engine={t.engine} size={13} />
        </span>
        <span className={`tk-row-mode ${t.approvalMode}`} title={`وضع الموافقة: ${APPROVAL_MODE_LABEL[t.approvalMode]}`}>
          {APPROVAL_MODE_LABEL[t.approvalMode]}
        </span>
        <span className="tk-row-run" title={run ? `${RUN_RESULT_LABEL[run.result ?? "running"]} · ${new Date(run.endedAt ?? run.startedAt).toLocaleString("ar")}` : "ما اشتغلت بعد"}>
          {run ? (
            <>
              <span className="muted">{ago(run.endedAt ?? run.startedAt)}</span>
              <span className={`tk-mark ${mark}`} aria-label={RUN_RESULT_LABEL[run.result ?? "running"]}>
                {mark === "ok" ? "✓" : mark === "bad" ? "✗" : "•"}
              </span>
            </>
          ) : (
            <span className="muted">—</span>
          )}
        </span>
      </button>
      <KebabButton menu={menu} label={`خيارات المهمة ${t.title}`} />
      <ItemMenu menu={menu} label={`خيارات المهمة ${t.title}`} actions={actions} />
    </li>
  );
}

/** مجموعة حالة قابلة للطي: عنوان وعدد، ثم الصفوف */
export function TaskGroupSection(props: { group: TaskGroup; count: number; collapsed: boolean; onToggle: () => void; children: React.ReactNode }) {
  const id = `tk-g-${props.group}`;
  return (
    <section className={`tk-group g-${props.group}`} aria-labelledby={id}>
      <h3 className="tk-group-head" id={id}>
        <button type="button" className="tk-group-btn" aria-expanded={!props.collapsed} onClick={props.onToggle}>
          {props.collapsed ? <IconChevronStart size={13} /> : <IconChevron size={13} />}
          <span>{TASK_GROUP_LABEL[props.group]}</span>
          <span className="tk-group-count">{num(props.count)}</span>
        </button>
      </h3>
      {!props.collapsed && (
        <ul className="tk-rows" role="list">
          {props.children}
        </ul>
      )}
    </section>
  );
}

/** «نقل إلى قائمة»: اختيار قائمة من قوائم مشروع المهمة */
export function MoveDialog(props: { task: Task; lists: TaskList[]; onMove: (listId: string) => void; onClose: () => void }) {
  const others = props.lists.filter((l) => l.id !== props.task.listId);
  const [to, setTo] = useState(others[0]?.id ?? "");
  return (
    <Modal title={`نقل «${props.task.title}»`} onClose={props.onClose} className="task-dialog">
      <form
        className="task-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (to) props.onMove(to);
        }}
      >
        {others.length ? (
          <label className="field">
            <span>إلى القائمة</span>
            <select value={to} onChange={(e) => setTo(e.target.value)} autoFocus>
              {others.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="muted small-text">ما فيه قائمة ثانية في هذا المشروع. أضف قائمة من الشريط أولاً.</p>
        )}
        <div className="modal-actions">
          <button type="button" className="btn small push" onClick={props.onClose}>
            إلغاء
          </button>
          <button type="submit" className="btn primary small" disabled={!to}>
            نقل
          </button>
        </div>
      </form>
    </Modal>
  );
}


const SMART_EMPTY: Record<string, { title: string; text: string; icon: React.ReactNode }> = {
  mine: { title: "ما فيه شي ينتظرك", text: "المهام اللي بانتظار مراجعتك أو جلستها تنتظر موافقة أو إجابة تظهر هنا من كل المشاريع.", icon: <IconCheck size={20} /> },
  running: { title: "ما فيه مهام شغّالة الحين", text: "شغّل مهمة أو قائمة، وتتابعها هنا من كل المشاريع.", icon: <IconPlay size={18} /> },
  failed: { title: "ما فيه مهام فشلت", text: "المهام الفاشلة من كل المشاريع تظهر هنا مع سبب الفشل وإعادة المحاولة.", icon: <IconCheck size={20} /> },
};

/** حالة فاضية لكل عرض ذكي وقائمة، أو «ما فيه تطابق» لما فيه بحث أو تخصيص: أيقونة + سطر + زر أساسي واحد */
export function EmptyView(props: { sel: { kind: "smart" | "list"; id: string }; listName?: string; filtered: boolean; hasAny: boolean; connected: boolean; onClear: () => void; onQuick: () => void; onPlan: () => void }) {
  if (props.filtered && props.hasAny)
    return (
      <div className="tk-empty empty-state" role="status">
        <span className="empty-state-ico" aria-hidden="true">
          <IconSearch size={20} />
        </span>
        <strong className="empty-state-line">ما فيه مهام تطابق البحث أو التخصيص</strong>
        <button type="button" className="ov-btn pri" onClick={props.onClear}>
          مسح البحث والتخصيص
        </button>
      </div>
    );
  if (props.sel.kind === "smart") {
    const e = SMART_EMPTY[props.sel.id];
    return (
      <div className="tk-empty empty-state" role="status">
        <span className="empty-state-ico" aria-hidden="true">
          {e.icon}
        </span>
        <strong className="empty-state-line" title={e.text}>
          {e.title}
        </strong>
        <span className="sr-only">{e.text}</span>
      </div>
    );
  }
  return (
    <div className="tk-empty empty-state" role="status">
      <span className="empty-state-ico" aria-hidden="true">
        <IconPlus size={20} />
      </span>
      <strong className="empty-state-line">{props.listName ? `«${props.listName}» فاضية` : "ما فيه مهام بعد"}</strong>
      <button type="button" className="ov-btn pri" disabled={!props.connected} onClick={props.onQuick} aria-keyshortcuts="N" title="أو اضغط N">
        <IconPlus size={14} />
        أضف مهمة
      </button>
      <button type="button" className="empty-state-alt" disabled={!props.connected} onClick={props.onPlan}>
        <IconSparkle size={13} />
        أو خلّ المخطّط يقترح خطة
      </button>
    </div>
  );
}
