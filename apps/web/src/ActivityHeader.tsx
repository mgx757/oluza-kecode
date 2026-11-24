import { useEffect, useRef, useState } from "react";
import { ACTIVITY_ACTOR_LABEL, ENGINES, type ActivityActor, type ActivityCounts, type ActivityFilter } from "@seework/shared";
import { dateToMs, msToDate } from "./activityModel";
import { IconDownload, IconMore, IconSearch, IconSliders } from "./icons";
import type { ActivityRange } from "./nav";
import { num } from "./sessionUi";
import { ToolBtn } from "./TasksList";

const RANGE_LABEL: Record<ActivityRange, string> = { today: "اليوم", "7d": "7 أيام", "30d": "30 يوم", custom: "مخصص" };

/** نافذة منبثقة صغيرة تنقفل بالنقر برا أو Esc */
function usePop() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      ref.current?.querySelector<HTMLElement>(".tk-tool")?.focus();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  return { open, setOpen, ref };
}

/**
 * رأس النشاط (48px): العنوان، والفترة (اليوم / 7 أيام / 30 يوم / مخصص)، وبحث يتوسّع، وتخصيص (الفاعل والمحرّك والجلسة/المهمة)،
 * و⏸/▶ للبث الحي (بعدد المنتظر)، و⤓ تصدير (JSON، CSV، تقرير تدقيق)، و⋮ (الاحتفاظ والأرشيف).
 */
export function ActivityHeader(props: {
  title: string;
  total?: number;
  range: ActivityRange;
  onRange: (r: ActivityRange) => void;
  filter: ActivityFilter;
  onFilter: (patch: Partial<ActivityFilter>) => void;
  q: string;
  onQ: (q: string) => void;
  paused: boolean;
  buffered: number;
  onPause: () => void;
  onExport: (k: "json" | "csv" | "audit") => void;
  onRetention: () => void;
  connected: boolean;
}) {
  const f = props.filter;
  const custom = usePop();
  const exp = usePop();
  const active = !!(f.actor || f.engine || f.session || f.task);
  return (
    <header className="act-head">
      <h1 className="act-head-title">
        {props.title}
        {props.total !== undefined && <span className="tk-head-count">{num(props.total)}</span>}
      </h1>
      <div className="seg act-range" role="radiogroup" aria-label="الفترة">
        {(Object.keys(RANGE_LABEL) as ActivityRange[]).map((r) => (
          <button key={r} type="button" role="radio" aria-checked={props.range === r} className={`seg-btn ${props.range === r ? "on" : ""}`} onClick={() => props.onRange(r)}>
            {RANGE_LABEL[r]}
          </button>
        ))}
      </div>
      {props.range === "custom" && (
        <div className="act-custom-range">
          <label>
            <span className="sr-only">من</span>
            <input type="date" value={msToDate(f.from)} aria-label="من" onChange={(e) => props.onFilter({ from: dateToMs(e.target.value, false) })} />
          </label>
          <span aria-hidden="true">←</span>
          <label>
            <span className="sr-only">إلى</span>
            <input type="date" value={msToDate(f.to)} aria-label="إلى" onChange={(e) => props.onFilter({ to: dateToMs(e.target.value, true) })} />
          </label>
        </div>
      )}
      <div className="tk-head-tools act-tools" role="toolbar" aria-label="أدوات النشاط">
        <label className={`sk-search ${props.q ? "has-value" : ""}`} title="بحث">
          <IconSearch size={15} />
          <input type="search" placeholder="بحث في الأحداث…" aria-label="بحث في الأحداث" value={props.q} dir="auto" onChange={(e) => props.onQ(e.target.value)} />
        </label>
        <div className="tk-custom" ref={custom.ref}>
          <ToolBtn label="تخصيص" title={active ? "تخصيص (فيه تصفية مفعّلة)" : "تخصيص: الفاعل والمحرّك والجلسة"} on={custom.open} dot={active} expanded={custom.open} onClick={() => custom.setOpen((v) => !v)}>
            <IconSliders size={16} />
          </ToolBtn>
          {custom.open && (
            <div className="tk-pop popover glass-strong" role="dialog" aria-label="تخصيص النشاط">
              <label className="field">
                <span className="field-label">الفاعل</span>
                <select className="input" value={f.actor ?? ""} onChange={(e) => props.onFilter({ actor: (e.target.value || undefined) as ActivityActor | undefined })}>
                  <option value="">الكل</option>
                  {(Object.keys(ACTIVITY_ACTOR_LABEL) as ActivityActor[]).map((a) => (
                    <option key={a} value={a}>
                      {ACTIVITY_ACTOR_LABEL[a]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">المحرّك</span>
                <select className="input" value={f.engine ?? ""} onChange={(e) => props.onFilter({ engine: e.target.value || undefined })}>
                  <option value="">الكل</option>
                  {ENGINES.filter((e) => e.available).map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.label}
                    </option>
                  ))}
                </select>
                <span className="muted small-text">الأحداث الأقدم بدون محرّك ما تظهر مع هذا المرشّح.</span>
              </label>
              {(f.session || f.task) && (
                <div className="field">
                  <span className="field-label">{f.session ? "الجلسة" : "المهمة"}</span>
                  <span className="act-chip-x">
                    <bdi dir="ltr" className="mono">
                      {(f.session ?? f.task ?? "").slice(0, 8)}
                    </bdi>
                    <button type="button" className="link-btn" onClick={() => props.onFilter({ session: undefined, task: undefined })}>
                      إزالة
                    </button>
                  </span>
                </div>
              )}
              {active && (
                <button type="button" className="link-btn" onClick={() => props.onFilter({ actor: undefined, engine: undefined, session: undefined, task: undefined })}>
                  مسح التخصيص
                </button>
              )}
            </div>
          )}
        </div>
        <ToolBtn label={props.paused ? "استئناف البث الحي" : "إيقاف البث الحي مؤقتاً"} on={props.paused} onClick={props.onPause}>
          <span aria-hidden="true" className="act-live-ico">
            {props.paused ? "▶" : "⏸"}
          </span>
          {props.paused && props.buffered > 0 && <span className="act-buffer">{props.buffered > 99 ? "99+" : props.buffered}</span>}
        </ToolBtn>
        <div className="tk-custom" ref={exp.ref}>
          <ToolBtn label="تصدير" on={exp.open} expanded={exp.open} disabled={!props.connected} onClick={() => exp.setOpen((v) => !v)}>
            <IconDownload size={16} />
          </ToolBtn>
          {exp.open && (
            <div className="tk-pop popover glass-strong act-export" role="menu" aria-label="تصدير">
              {(
                [
                  ["json", "JSON"],
                  ["csv", "CSV (Excel)"],
                  ["audit", "تقرير تدقيق (للطباعة)"],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  role="menuitem"
                  className="act-menu-item"
                  onClick={() => {
                    exp.setOpen(false);
                    props.onExport(k);
                  }}
                >
                  {label}
                </button>
              ))}
              <p className="muted small-text">للفترة والمرشّحات الحالية (سقف 20000 حدث).</p>
            </div>
          )}
        </div>
        <ToolBtn label="الاحتفاظ والأرشيف" onClick={props.onRetention}>
          <IconMore size={16} />
        </ToolBtn>
      </div>
    </header>
  );
}

/** شريط الملخص تحت الرأس: موافقات يدوية، تلقائية، رفض، دمج/PR — كل واحد مرشّح بنقرة */
export function ActivitySummary(props: { counts?: ActivityCounts; groups: string[]; onToggle: (id: string) => void }) {
  const s = props.counts?.summary;
  const items: { id: string; icon: string; label: string; n?: number; tone: string }[] = [
    { id: "approvals-manual", icon: "👤", label: "موافقات يدوية", n: s?.manual, tone: "user" },
    { id: "approvals-auto", icon: "⚙", label: "تلقائية", n: s?.auto, tone: "auto" },
    { id: "approvals-rejected", icon: "✗", label: "رفض", n: s?.rejected, tone: "danger" },
    { id: "merge", icon: "⑂", label: "دمج/PR", n: s?.merges, tone: "success" },
  ];
  return (
    <div className="act-summary" role="group" aria-label="ملخص الفترة">
      {items.map((it) => (
        <button key={it.id} type="button" className={`act-sum-btn ${it.tone}`} aria-pressed={props.groups.includes(it.id)} onClick={() => props.onToggle(it.id)}>
          <span className="act-sum-ico" aria-hidden="true">
            {it.icon}
          </span>
          <span className="act-sum-n" dir="ltr">
            {it.n === undefined ? "—" : num(it.n)}
          </span>
          <span className="act-sum-label">{it.label}</span>
        </button>
      ))}
    </div>
  );
}
