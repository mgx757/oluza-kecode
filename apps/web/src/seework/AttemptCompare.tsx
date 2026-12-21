/**
 * مقارنة محاولات المهمة جنب بعض: كل محرّك بعمود فيه حالته، ونتيجة آخر فحوص، والتكلفة والتوكنات،
 * والملفات اللي غيّرها (بعدد الأسطر، وعلامة على الملفات اللي ما لمستها غيرها). «احفظ وادمج» يفتح نافذة الدمج المعتادة.
 */
import { useEffect, useMemo } from "react";
import type { ClientCommand, ProjectTask, SessionInfo } from "@kecode/shared";
import { diffCounts } from "../DiffView";
import { Modal } from "../Modal";
import { costLabel } from "../cost";
import { EngineIcon } from "../icons";
import { engineLabel } from "../sidebarModel";
import { activeWorktree, num } from "../sessionUi";
import type { ChangesInfo } from "../useServer";
import { Ms } from "./Ms";
import { L } from "./strings";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const MAX_FILES = 12;

type FileStat = { path: string; status: string; added: number; removed: number };

/** ملفات كل محاولة بعدد الأسطر؛ undefined = التغييرات ما وصلت بعد */
export function attemptFiles(changes: ChangesInfo | undefined): FileStat[] | undefined {
  if (!changes) return undefined;
  return changes.files.map((f) => ({ path: f.path, status: f.status, ...(f.binary || f.truncated ? { added: 0, removed: 0 } : diffCounts(f.before, f.after)) }));
}

function stateLabel(s: SessionInfo): { text: string; tone: string } {
  if (s.workspace?.state === "merged") return { text: L.attemptMerged, tone: "bg-success-container text-on-success-container" };
  if (s.status === "awaiting-approval" || s.status === "awaiting-answer") return { text: L.waitingApproval, tone: "bg-warning-container text-on-warning-container" };
  if (s.status === "running") return { text: L.running, tone: "bg-light-primary/15 dark:bg-dark-primary/20 text-light-primary dark:text-dark-primary" };
  if (s.status === "error") return { text: L.attemptError, tone: "bg-light-error/10 dark:bg-dark-error/20 text-light-error dark:text-dark-error" };
  return { text: L.waitingForYou, tone: `bg-light-surface-container dark:bg-dark-surface-container ${TV}` };
}

function ChecksCell(props: { s: SessionInfo }) {
  const s = props.s;
  if (s.checks) return <span className={TV}>{L.checksRunningNow}</span>;
  const c = s.lastChecks;
  if (!c) return <span className={TV}>{L.checksNotRun}</span>;
  return c.ok
    ? <span className="inline-flex items-center gap-1 text-success"><Ms n="check_circle" className="text-[14px]" />{L.checksPassed}</span>
    : <span className="inline-flex items-center gap-1 text-light-error dark:text-dark-error"><Ms n="error" className="text-[14px]" />{L.checksFailedOf(c.failed, c.total)}</span>;
}

export function AttemptCompare(props: {
  task: ProjectTask;
  attempts: SessionInfo[];
  changes: Record<string, ChangesInfo | undefined>;
  send: (cmd: ClientCommand) => boolean | void;
  onOpen: (id: string) => void;
  onMerge: (s: SessionInfo) => void;
  onClose: () => void;
}) {
  // التغييرات تنجاب لما تنفتح المقارنة، ومن جديد لما تخلص محاولة دورها
  const states = props.attempts.map((s) => `${s.id}:${s.status}:${s.workspace?.state}`).join(",");
  useEffect(() => {
    for (const s of props.attempts) if (activeWorktree(s)) props.send({ type: "get-changes", sessionId: s.id });
  }, [states]); // eslint-disable-line react-hooks/exhaustive-deps

  const files = useMemo(() => Object.fromEntries(props.attempts.map((s) => [s.id, attemptFiles(props.changes[s.id])])), [props.attempts, props.changes]);
  // كم محاولة لمست كل ملف: الملف اللي بمحاولة وحدة بس ينعلَّم
  const touched = useMemo(() => {
    const m = new Map<string, number>();
    for (const list of Object.values(files)) for (const f of list ?? []) m.set(f.path, (m.get(f.path) ?? 0) + 1);
    return m;
  }, [files]);

  return (
    <Modal title={L.compareTitle(props.task.title)} onClose={props.onClose} className="attempt-compare">
      <div className="modal-body">
        <p className={`font-body text-body-sm ${TV}`}>{L.compareHint}</p>
        <div className="attempt-grid gap-gutter-md overflow-x-auto pb-1" style={{ "--attempts": props.attempts.length } as React.CSSProperties}>
          {props.attempts.map((s) => {
            const list = files[s.id];
            const err = props.changes[s.id]?.error;
            const added = list?.reduce((n, f) => n + f.added, 0) ?? 0;
            const removed = list?.reduce((n, f) => n + f.removed, 0) ?? 0;
            const st = stateLabel(s);
            const canMerge = activeWorktree(s) && s.status !== "running" && !s.workspaceOp && !!list?.length;
            return (
              <section key={s.id} aria-label={L.attemptOf(engineLabel(s))} className="min-w-0 rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low p-gutter-sm flex flex-col gap-gutter-sm">
                <header className="flex items-center gap-gutter-xs min-w-0">
                  <EngineIcon engine={s.engine} size={16} />
                  <h3 className={`font-title text-title-sm ${TS} truncate`}>{engineLabel(s)}</h3>
                  <span className={`ms-auto shrink-0 rounded-md px-1.5 py-0.5 font-label text-label-sm ${st.tone}`}>{st.text}</span>
                </header>
                {s.model && <p className={`font-mono text-mono-sm ${TV} truncate`} dir="ltr">{s.model}</p>}
                <dl className="grid grid-cols-[auto_1fr] gap-x-gutter-sm gap-y-1 font-label text-label-md">
                  <dt className={TV}>{L.checksLabel}</dt>
                  <dd><ChecksCell s={s} /></dd>
                  <dt className={TV}>{L.costLabel}</dt>
                  <dd className={TS} dir="ltr">{costLabel(s.usage.costUsd, s.engine)}</dd>
                  <dt className={TV}>{L.tokensLabel}</dt>
                  <dd className={TS} dir="ltr">{num(s.usage.inputTokens + s.usage.outputTokens)}</dd>
                  <dt className={TV}>{L.changedFiles}</dt>
                  <dd className={TS}>
                    {list === undefined ? (err ? <span className={TV}>{err}</span> : <span className={TV}>…</span>) : (
                      <span>
                        {num(list.length)}{" "}
                        <bdi dir="ltr" className="font-mono text-mono-sm"><span className="text-success">+{num(added)}</span> <span className="text-light-error dark:text-dark-error">−{num(removed)}</span></bdi>
                      </span>
                    )}
                  </dd>
                </dl>
                {!!list?.length && (
                  <ul aria-label={L.changedFiles} className="space-y-0.5 border-t border-light-outline-variant dark:border-dark-outline-variant pt-gutter-xs">
                    {list.slice(0, MAX_FILES).map((f) => (
                      <li key={f.path} className="flex items-center gap-gutter-xs min-w-0 font-mono text-mono-sm">
                        <span className={`truncate ${TS}`} dir="ltr" title={f.path}>{f.path}</span>
                        {(touched.get(f.path) ?? 0) === 1 && props.attempts.length > 1 && <span className={`shrink-0 rounded-sm bg-light-surface-container-high dark:bg-dark-surface-container-high px-1 font-label text-label-sm ${TV}`}>{L.onlyHere}</span>}
                        <bdi dir="ltr" className="ms-auto shrink-0"><span className="text-success">+{f.added}</span> <span className="text-light-error dark:text-dark-error">−{f.removed}</span></bdi>
                      </li>
                    ))}
                    {list.length > MAX_FILES && <li className={`font-label text-label-sm ${TV}`}>{L.moreFiles(list.length - MAX_FILES)}</li>}
                  </ul>
                )}
                <div className="mt-auto flex flex-wrap justify-end gap-gutter-xs pt-gutter-xs">
                  <button type="button" onClick={() => props.onOpen(s.id)} className={`h-7 inline-flex items-center gap-1 rounded-lg border border-light-outline-variant dark:border-dark-outline-variant px-gutter-sm font-label text-label-sm ${TS} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high`}>
                    <Ms n="open_in_new" className="text-[13px]" />
                    {L.openShort}
                  </button>
                  {activeWorktree(s) && (
                    <button type="button" aria-label={L.mergeAttemptOf(engineLabel(s))} disabled={!canMerge} onClick={() => props.onMerge(s)} className="h-7 inline-flex items-center gap-1 rounded-lg bg-light-primary dark:bg-dark-primary px-gutter-sm font-label text-label-sm text-light-on-primary dark:text-dark-on-primary hover:opacity-90 disabled:opacity-40">
                      <Ms n="commit" className="text-[13px]" />
                      {L.mergeAttempt}
                    </button>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}
