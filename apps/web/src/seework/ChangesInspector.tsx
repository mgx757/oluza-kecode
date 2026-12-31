/**
 * «تعديلات الوكيل» (seework_1: changes-inspector): صندوق عائم فوق يسار المحادثة، بتغييرات الجلسة الحقيقية.
 */
import { useMemo, useState } from "react";
import type { SessionInfo } from "@seework/shared";
import { diffCounts, diffText } from "../DiffView";
import type { ChangesInfo } from "../useServer";
import { serverText } from "../composerLocale";
import { Ms } from "./Ms";
import { L } from "./strings";

/** معاينة سريعة بس: الصندوق ضيق، والملف كاملاً في نافذة المراجعة */
const MAX_LINES = 40;

export function SwChangesInspector(props: { session: SessionInfo; changes?: ChangesInfo; loading: boolean; onClose: () => void; onReview?: () => void; /** نافذة المراجعة الكاملة */ onOpenFull?: () => void; docked?: boolean; /** سطر تحت العنوان (تبديل المحرّك) */ note?: string | undefined }) {
  const files = props.changes?.files ?? [];
  const stats = useMemo(() => files.map((f) => (f.binary || f.truncated ? null : diffCounts(f.before, f.after))), [files]);
  const [open, setOpen] = useState<string | null>(null);
  const openPath = open ?? files[0]?.path ?? null;
  const ready = !!props.changes && !props.changes.error && !props.loading;
  const local = props.session.workspace?.mode !== "worktree";
  return (
    <aside aria-label={L.agentEdits} data-empty={files.length || props.changes?.error ? undefined : ""} className={props.docked ? "env-changes w-full flex flex-col gap-gutter-sm" : "absolute top-4 end-4 z-raised w-60 rounded shadow-lg border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low flex flex-col overflow-hidden"}>
      {props.docked ? (
        // ARTK1 (stitch_/_1 changes): العنوان وعدد الملفات بالأخضر، وكل ملف بطاقة
        <>
          <div className="shrink-0 pt-gutter-sm px-gutter-xs border-t border-light-outline-variant/60 dark:border-dark-outline-variant/60 flex items-center justify-between">
            <span className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface">{L.envChanges}</span>
            {(files.length > 0 || props.changes?.error) && <span className={`font-label text-label-md tabular-nums ${ready ? "text-success" : "text-light-on-surface-variant dark:text-dark-on-surface-variant"}`}>{props.changes?.error ? L.changesFailed : !props.changes || props.loading ? "…" : L.envFiles(files.length)}</span>}
          </div>
          {props.note && <p className="m-0 shrink-0 px-gutter-xs font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{props.note}</p>}
        </>
      ) : (
      <header className="h-9 shrink-0 border-b border-light-outline-variant dark:border-dark-outline-variant px-gutter-sm flex items-center justify-between gap-gutter-xs">
        <div className="flex items-center gap-gutter-xs min-w-0">
          <Ms n="analytics" className="text-icon-sm text-light-on-surface-variant dark:text-dark-on-surface-variant" />
          <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface truncate">{L.agentEdits}</h2>
          <span className="rounded-sm bg-light-surface-container dark:bg-dark-surface-container px-gutter-xs py-gutter-xs font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{local ? L.local : L.isolatedCopy}</span>
        </div>
        <button type="button" title={L.hideAgentEdits} aria-label={L.hideAgentEdits} onClick={props.onClose} className="inline-flex items-center gap-gutter-xs rounded-sm px-gutter-xs py-gutter-xs font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container hover:text-light-on-surface dark:hover:text-dark-on-surface">
          <Ms n="visibility_off" className="text-icon-sm" />
          <span>{L.hide}</span>
        </button>
      </header>
      )}
      <div className={props.docked ? "env-scroll space-y-gutter-sm" : "p-gutter-sm space-y-gutter-sm max-h-80 overflow-y-auto"}>
        <div className={props.docked ? "hidden" : "flex items-center justify-between gap-gutter-sm px-gutter-xs"}>
          <div className="flex items-center gap-gutter-xs">
            <Ms n={ready ? "check_circle" : "pending"} className={`text-icon-sm ${ready ? "text-success" : "text-light-on-surface-variant dark:text-dark-on-surface-variant"}`} />
            <span className="font-label text-label-sm text-light-on-surface dark:text-dark-on-surface">
              {props.changes?.error ? L.changesFailed : !props.changes || props.loading ? L.updating : files.length ? L.filesReady(files.length) : L.noEditsYet}
            </span>
          </div>
          <span className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums" dir="ltr">{ready ? "100%" : "…"}</span>
        </div>
        <div className={props.docked ? "hidden" : "h-1 w-full rounded-full bg-light-surface-container dark:bg-dark-surface-container overflow-hidden"}>
          <div className={`h-full rounded-full bg-success ${ready ? "w-full" : "w-1/3"}`} />
        </div>
        {props.changes?.error && <p className="font-body text-body-sm text-light-error dark:text-dark-error px-gutter-xs">{serverText(props.changes.error)}</p>}
        <div className="space-y-gutter-xs">
          {files.map((f, i) => {
            const expanded = f.path === openPath;
            const s = stats[i];
            const name = f.path.split(/[\\/]/).pop() ?? f.path;
            const all = expanded && !f.binary && !f.truncated ? diffText(f.before, f.after).split("\n").filter((l) => l.startsWith("+") || l.startsWith("-")) : [];
            const lines = all.slice(0, MAX_LINES);
            const rest = all.length - lines.length;
            return (
              <div key={f.path} className={props.docked ? "rounded-lg border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface shadow-sm overflow-hidden" : "rounded-sm border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest overflow-hidden"}>
                <button type="button" aria-expanded={expanded} title={f.path} onClick={() => setOpen(expanded ? "" : f.path)} className="w-full px-gutter-sm py-gutter-xs flex items-center justify-between gap-gutter-xs text-start hover:bg-light-surface-container dark:hover:bg-dark-surface-container" dir="ltr">
                  <div className="flex items-center gap-gutter-xs min-w-0">
                    <Ms n={expanded ? "expand_more" : "chevron_right"} className="text-icon-sm text-light-on-surface-variant dark:text-dark-on-surface-variant" />
                    <span className="font-mono text-mono-sm text-light-on-surface dark:text-dark-on-surface truncate">{name}</span>
                  </div>
                  {s && (
                    <div className="flex items-center gap-gutter-xs shrink-0 font-mono text-mono-sm tabular-nums">
                      <span className="text-success">+{s.added}</span>
                      <span className="text-light-error dark:text-dark-error">−{s.removed}</span>
                    </div>
                  )}
                </button>
                {expanded && lines.length > 0 && (
                  <div dir="ltr" className="border-t border-light-outline-variant dark:border-dark-outline-variant font-mono text-mono-sm">
                    {lines.map((l, j) => (
                      <pre key={j} className={l.startsWith("+") ? "bg-success-container text-on-success-container px-gutter-sm py-gutter-xs whitespace-pre-wrap break-all" : "bg-light-error-container dark:bg-dark-error-container text-light-on-error-container dark:text-dark-on-error-container px-gutter-sm py-gutter-xs whitespace-pre-wrap break-all"}>{l}</pre>
                    ))}
                    {rest > 0 && (
                      <button type="button" data-diff-rest={rest} disabled={!props.onOpenFull} onClick={props.onOpenFull} className="w-full px-gutter-sm py-gutter-xs text-start font-label text-label-sm text-light-on-surface dark:text-dark-on-surface underline hover:bg-light-surface-container dark:hover:bg-dark-surface-container" dir="auto">
                        {L.restInReview(rest)}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {(props.onReview || props.onOpenFull) && (!props.docked || files.length > 0) && (
        <footer className={props.docked ? "shrink-0 space-y-gutter-xs" : "space-y-gutter-xs p-gutter-sm border-t border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container"}>
          {props.onOpenFull && (
            <button type="button" onClick={props.onOpenFull} disabled={!files.length} className="w-full h-7 inline-flex items-center justify-center gap-gutter-xs rounded-lg bg-light-primary dark:bg-dark-primary px-gutter-sm font-label text-label-sm text-light-on-primary dark:text-dark-on-primary transition-opacity duration-state-change hover:opacity-90 disabled:opacity-40">
              <Ms n="rate_review" className="text-icon-sm" />
              <span>{L.fullReview}</span>
            </button>
          )}
          {props.onReview && (
            <button type="button" onClick={props.onReview} disabled={!files.length} className="w-full h-7 inline-flex items-center justify-center rounded-lg border border-light-outline-variant dark:border-dark-outline-variant px-gutter-sm font-label text-label-sm text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container disabled:opacity-40">
              {L.sendForReview}
            </button>
          )}
        </footer>
      )}
    </aside>
  );
}
