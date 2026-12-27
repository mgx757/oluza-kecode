import { APPROVAL_MODES, ENGINES } from "@seework/shared";
import { modeText } from "./ApprovalModeUi";
import { plural } from "./chatModel";
import { composerText as tx } from "./composerLocale";
import { repeatText } from "./seework/SchedulesPanel";
import { openTasks } from "./settingsNav";
import type { FeedItem } from "./useServer";

/** بطاقة في المحادثة: وش أضاف الوكيل في صفحة المهام بطلبك، وزر يفتحها للتعديل أو الحذف */
export function TasksAddedCard({ item }: { item: Extract<FeedItem, { kind: "tasks-added" }> }) {
  const s = item.schedule;
  const title = s ? (s.remind ? tx("انضاف تذكير", "Reminder set") : tx("انضافت مهمة مجدولة", "Scheduled task added")) : item.tasks.length === 1 ? tx("انضافت مهمة", "Task added") : tx(`انضافت ${plural(item.tasks.length, "مهمة", "مهمتين", "مهام", "مهمة")}`, `${item.tasks.length} tasks added`);
  return (
    <article className="edit-card tasks-added approved" aria-label={title}>
      <header className="edit-head">
        <strong className="edit-path">{title}</strong>
        <button type="button" className="btn small tasks-added-open" onClick={openTasks}>{tx("افتح المهام", "Open Tasks")}</button>
      </header>
      <ul className="tasks-added-list">
        {item.tasks.map((t) => <li key={t.id}><bdi>{t.title}</bdi></li>)}
        {s && (
          <li>
            <bdi>{s.title}</bdi>
            <span className="muted small-text tasks-added-when">
              {repeatText(s)} · <bdi className="mono" dir="ltr">{s.time}</bdi>
              {!s.remind && <> · <bdi>{ENGINES.find((e) => e.id === s.engine)?.label ?? s.engine}</bdi> · {tx(APPROVAL_MODES.find((m) => m.id === s.approvalMode)?.label ?? "", modeText(s.approvalMode).label)}</>}
            </span>
          </li>
        )}
      </ul>
      <p className="muted small-text tasks-added-note">{s?.remind ? tx("يطلع لك إشعار في ويندوز في وقته. عدّله أو احذفه من صفحة المهام.", "You'll get a Windows notification at that time. Edit or delete it on the Tasks page.") : s ? tx("تشتغل لحالها في وقتها لو SeeWork مفتوح. عدّلها أو أوقفها أو احذفها من صفحة المهام.", "Runs by itself at that time if SeeWork is open. Edit, pause or delete it on the Tasks page.") : tx("ما تبدأ لحالها. عدّلها أو احذفها أو ابدأها من صفحة المهام.", "Not started. Edit, delete or start it from the Tasks page.")}</p>
    </article>
  );
}
