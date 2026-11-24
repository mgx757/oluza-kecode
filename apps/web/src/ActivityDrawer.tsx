import { useEffect } from "react";
import { ACTIVITY_ACTOR_LABEL, ACTIVITY_CATEGORIES, ENGINES, HOLD_LABEL, activityActor, activityCategory, activityDetails, activitySummary, type ActivityFilter } from "@seework/shared";
import { activitySentence, type ActivityRow } from "./activityModel";
import { ActorBadge } from "./ActivityTimeline";
import { CopyButton } from "./EngineUi";
import { IconClose } from "./icons";
import { hashFor } from "./nav";

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** لوحة التفاصيل (380px): العنوان والوقت الدقيق والفاعل والمحرّك والروابط والحقول المنظّمة و«البيانات الخام» */
export function ActivityDrawer(props: { row: ActivityRow; projects: Record<string, { name: string; dir: string }>; onClose: () => void; onFilter: (patch: Partial<ActivityFilter>) => void }) {
  const { rec } = props.row;
  const { onClose } = props;
  // Esc يقفل (خارج الحقول والنوافذ)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, select, [role='dialog'], [role='menu']")) return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const d = new Date(rec.at);
  const local = d.toLocaleString("ar", { year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const project = str(rec.project);
  const session = str(rec.sessionId);
  const task = str(rec.taskId);
  const engine = str(rec.engine);
  const cat = activityCategory(rec);
  const catLabel = ACTIVITY_CATEGORIES.find((c) => c.id === cat);
  const approval = rec.type === "auto-approved" || rec.type === "approval-decided";
  // داخل نسخة الجلسة: التلقائي داخلها دائماً (سياسة «محمي»)، واليدوي حسب تصنيفه
  const inside = rec.type === "auto-approved" ? true : rec.type === "approval-decided" ? (rec.hold === "outside" ? false : rec.hold ? true : null) : null;
  const url = str(rec.url);
  const raw = JSON.stringify(rec, null, 2);

  return (
    <aside className="act-drawer" aria-label="تفاصيل الحدث">
      <header className="act-dr-head">
        <ActorBadge rec={rec} />
        <h2 className="act-dr-title" dir="auto">
          {activitySentence(rec, activitySummary)}
        </h2>
        <button type="button" className="icon-btn small" aria-label="إغلاق (Esc)" title="إغلاق (Esc)" onClick={onClose}>
          <IconClose size={14} />
        </button>
      </header>

      <dl className="act-dr-kv">
        <div>
          <dt>الوقت</dt>
          <dd title={`UTC: ${d.toISOString()}`}>
            <time dateTime={d.toISOString()}>{local}</time>
          </dd>
        </div>
        <div>
          <dt>الفاعل</dt>
          <dd>{ACTIVITY_ACTOR_LABEL[activityActor(rec)]}</dd>
        </div>
        {engine && (
          <div>
            <dt>المحرّك</dt>
            <dd>{ENGINES.find((e) => e.id === engine)?.label ?? engine}</dd>
          </div>
        )}
        {catLabel && (
          <div>
            <dt>الفئة</dt>
            <dd>{catLabel.parent ? `الموافقات · ${catLabel.label}` : catLabel.label}</dd>
          </div>
        )}
        <div>
          <dt>النوع</dt>
          <dd dir="ltr" className="mono">
            {rec.type}
          </dd>
        </div>
      </dl>

      {(project || session || task) && (
        <section className="act-dr-links" aria-label="مرتبط بـ">
          {project && (
            <button type="button" className="chip-btn" title="تصفية بهذا المشروع" onClick={() => props.onFilter({ projects: [project] })}>
              المشروع: <bdi dir="ltr">{props.projects[project]?.name ?? project.slice(0, 8)}</bdi>
            </button>
          )}
          {session && (
            <>
              <button type="button" className="chip-btn" title="تصفية بهذي الجلسة" onClick={() => props.onFilter({ session })}>
                الجلسة: <bdi dir="ltr">{session.slice(0, 8)}</bdi>
              </button>
              <a className="link-btn" href={hashFor({ page: "review", session })}>
                فتح المراجعة
              </a>
            </>
          )}
          {task && (
            <button type="button" className="chip-btn" title="تصفية بهذي المهمة" onClick={() => props.onFilter({ task })}>
              المهمة: <bdi dir="ltr">{task.slice(0, 8)}</bdi>
            </button>
          )}
        </section>
      )}

      <section aria-labelledby="act-dr-fields">
        <h3 id="act-dr-fields" className="act-dr-h">
          التفاصيل
        </h3>
        <dl className="act-dr-kv">
          {approval && (
            <>
              <div>
                <dt>داخل نسخة الجلسة</dt>
                <dd>{inside === true ? "✓ نعم" : inside === false ? "✗ لا" : "—"}</dd>
              </div>
              {rec.type === "approval-decided" && (
                <div>
                  <dt>تصنيف الخطر</dt>
                  <dd>{rec.hold ? (HOLD_LABEL[str(rec.hold)] ?? str(rec.hold)) : "—"}</dd>
                </div>
              )}
            </>
          )}
          {activityDetails(rec)
            .filter((x) => !(approval && x.label === "تصنيف «محمي»"))
            .map((x, i) => (
              <div key={i}>
                <dt>{x.label}</dt>
                <dd dir={x.ltr ? "ltr" : "auto"} className={x.ltr ? "mono" : undefined}>
                  {x.label === "الرابط" && url ? (
                    <a href={url} target="_blank" rel="noreferrer">
                      {x.value}
                    </a>
                  ) : (
                    x.value
                  )}
                </dd>
              </div>
            ))}
        </dl>
      </section>

      <details className="act-dr-raw">
        <summary>البيانات الخام</summary>
        <div className="act-dr-rawbox">
          <div className="act-dr-copy">
            <CopyButton text={raw} />
          </div>
          <pre dir="ltr" tabIndex={0} aria-label="الحدث بصيغة JSON">
            {raw}
          </pre>
        </div>
      </details>
    </aside>
  );
}
