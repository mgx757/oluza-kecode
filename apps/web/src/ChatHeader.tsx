import { useEffect, useRef, useState } from "react";
import { APPROVAL_MODE_LABEL, ENGINES, modelLabel, type ModelChoice, type SessionInfo, type UsageTotals } from "@kecode/shared";
import { costLabel, usdFull } from "./cost";
import { EngineLogo } from "./engineLogos";
import { IconBranch, IconFolder, IconInfo, IconMerge, IconMore, IconPencil, IconTerminal, IconTrash, IconUsage } from "./icons";
import { InlineRename, ItemMenu, useItemMenu, type MenuAction } from "./SessionMenu";
import { engineName, num } from "./sessionUi";
import type { StatusKind } from "./sessionUi";

/**
 * رأس المحادثة النحيف (48px): العنوان (نقرتان لإعادة التسمية) وشريحة المشروع، ثم عند نهاية السطر
 * «مراجعة التغييرات» (لما فيه تغييرات بس)، وⓘ للتفاصيل، و⋮ للإجراءات (الطرفية والتسمية والاستهلاك والحذف).
 */
export function ChatHeader(props: {
  session: SessionInfo;
  title: string;
  project: string;
  status: { label: string; kind: StatusKind };
  models: ModelChoice[];
  /** عدد الملفات المتغيّرة؛ 0 = بدون زر المراجعة */
  changed: number;
  reviewHref: string;
  onRename: (title: string) => void;
  terminal: { open: boolean; blocked: string | null; unavailable: boolean; toggle: () => void };
  onUsage: () => void;
  onDelete?: () => void;
}) {
  const { session } = props;
  const [renaming, setRenaming] = useState(false);
  const menu = useItemMenu();
  const actions: MenuAction[] = [
    {
      id: "terminal",
      label: props.terminal.open ? "إخفاء الطرفية (Ctrl+`)" : props.terminal.unavailable ? `الطرفية غير متاحة` : "الطرفية (Ctrl+`)",
      icon: <IconTerminal size={15} />,
      onSelect: () => !(props.terminal.unavailable && !props.terminal.open) && props.terminal.toggle(),
    },
    { id: "rename", label: "إعادة تسمية", icon: <IconPencil size={15} />, onSelect: () => setRenaming(true) },
    { id: "usage", label: "الاستهلاك", icon: <IconUsage size={15} />, onSelect: props.onUsage },
    ...(props.onDelete ? [{ id: "delete", label: "حذف", icon: <IconTrash size={15} />, danger: true, divider: true, onSelect: props.onDelete }] : []),
  ];
  return (
    <header className="ch-head">
      <div className="ch-head-where">
        {renaming ? (
          <InlineRename
            value={props.title}
            onSave={(t) => {
              setRenaming(false);
              props.onRename(t);
            }}
            onCancel={() => setRenaming(false)}
          />
        ) : (
          <h1 className="ch-head-title" dir="auto" title="نقرتان لإعادة التسمية" onDoubleClick={() => setRenaming(true)}>
            {props.title}
          </h1>
        )}
        <span className="ch-head-project" title={session.workspace?.originalDir ?? session.cwd}>
          <IconFolder size={13} />
          <bdi dir="ltr" className="mono">
            {props.project}
          </bdi>
        </span>
      </div>
      <div className="ch-head-end">
        {props.changed > 0 && (
          <a className="btn small ch-review" href={props.reviewHref} title="مراجعة التغييرات والدمج في صفحة المراجعة وGit">
            <IconMerge size={14} />
            مراجعة التغييرات
            <span className="ch-review-n">{num(props.changed)}</span>
          </a>
        )}
        <InfoPopover {...props} />
        <button
          ref={menu.kebab}
          type="button"
          className={`icon-btn ${props.terminal.open ? "on" : ""}`}
          aria-label="خيارات المحادثة"
          aria-haspopup="menu"
          aria-expanded={menu.open}
          onClick={() => (menu.open ? menu.close(true) : menu.openAtKebab())}
        >
          <IconMore size={16} />
        </button>
        <ItemMenu menu={menu} actions={actions} />
      </div>
    </header>
  );
}

/** ⓘ: الحالة، المحرّك والنموذج، الفرع، الوضع، التوكنات ↑↓، والتكلفة */
function InfoPopover(props: { session: SessionInfo; status: { label: string; kind: StatusKind }; models: ModelChoice[] }) {
  const { session } = props;
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const ws = session.workspace;
  const supportsModels = !!ENGINES.find((e) => e.id === session.engine)?.models;
  const mode = session.approvalMode ?? "manual";
  return (
    <div className="ch-info" ref={ref}>
      <button type="button" className={`icon-btn ${open ? "on" : ""}`} aria-label="تفاصيل المحادثة" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((v) => !v)}>
        <IconInfo size={16} />
        <span className={`ch-info-dot ${props.status.kind}`} aria-hidden="true" />
      </button>
      {open && (
        <div className="ch-pop glass-strong popover" role="dialog" aria-label="تفاصيل المحادثة">
          <dl>
            <dt>الحالة</dt>
            <dd>
              <span className={`pill status ${props.status.kind}`}>
                <i aria-hidden="true" />
                {props.status.label}
              </span>
            </dd>
            <dt>المحرّك</dt>
            <dd>
              <EngineLogo engine={session.engine} size={13} />
              {engineName(session.engine)}
              {supportsModels && <span className="muted"> · {modelLabel(session.model, props.models)}</span>}
            </dd>
            {ws?.mode === "worktree" && (
              <>
                <dt>الفرع</dt>
                <dd title={ws.originalDir}>
                  <IconBranch size={12} />
                  <bdi dir="ltr" className="mono">
                    {ws.branch}
                  </bdi>
                  <span className="muted">من</span>
                  <bdi dir="ltr" className="mono">
                    {ws.baseBranch ?? "HEAD منفصل"}
                  </bdi>
                </dd>
              </>
            )}
            <dt>الوضع</dt>
            <dd>{APPROVAL_MODE_LABEL[mode]}</dd>
            <dt>التوكنات</dt>
            <dd>
              <UsageBar usage={session.usage} />
            </dd>
            <dt>التكلفة</dt>
            <dd className="mono" dir="ltr" title={usdFull(session.usage.costUsd)}>
              {costLabel(session.usage.costUsd, session.engine)}
            </dd>
            {session.task && (
              <>
                <dt>المهمة</dt>
                <dd>
                  <a href="#/tasks" dir="auto">
                    {session.task.title}
                  </a>
                </dd>
              </>
            )}
          </dl>
          {session.restored && <p className="muted small-text">مستعادة: تلف ملف بيانات هذه الجلسة فأُعيد بناؤها من سجلها.</p>}
        </div>
      )}
    </div>
  );
}

/** مربع الاستهلاك: ↑ مدخلات ↓ مخرجات (التسميات لقارئ الشاشة فقط). التكلفة تبقى في الحالة وتظهر في /usage والإعدادات */
export function UsageBar({ usage }: { usage: UsageTotals }) {
  const compact = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  return (
    <dl className="usage" aria-label="استهلاك الجلسة" dir="ltr" title={`من الكاش: ${num(usage.cacheReadTokens)} · مدخلات: ${num(usage.inputTokens)} · مخرجات: ${num(usage.outputTokens)}`}>
      <div className="usage-tok">
        <dt className="sr-only">مدخلات</dt>
        <span aria-hidden="true">↑</span>
        <dd>{compact(usage.inputTokens)}</dd>
      </div>
      <div className="usage-tok">
        <dt className="sr-only">مخرجات</dt>
        <span aria-hidden="true">↓</span>
        <dd>{compact(usage.outputTokens)}</dd>
      </div>
    </dl>
  );
}
