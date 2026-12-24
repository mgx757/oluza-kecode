/**
 * مقارنة محاولات المهمة جنب بعض: كل محرّك بعمود فيه حالته، ونتيجة آخر فحوص، والوقت والتكلفة والتوكنات،
 * والملفات اللي غيّرها (بعدد الأسطر، وعلامة على الملفات اللي ما لمستها غيرها). «احفظ وادمج» يفتح نافذة الدمج المعتادة.
 * - الضغط على ملف يفتح فرقه تحته.
 * - لما تخلص المحاولات كلها: اقتراح الأفضل بسببه (bestAttempt.ts).
 * - بعد ما تندمج محاولة: شريط «احذف المحاولات الباقية» بتأكيد داخل النافذة (يحذف نسخها وتغييراتها اللي ما اندمجت).
 */
import { useEffect, useMemo, useState } from "react";
import { ENGINES, type ClientCommand, type Engine, type ProjectTask, type SessionInfo, type TaskVerdict } from "@kecode/shared";
import { DiffView, diffCounts } from "../DiffView";
import { Modal } from "../Modal";
import { costLabel } from "../cost";
import { formatElapsed } from "../turnTimer";
import { isEnglish, serverText } from "../composerLocale";
import { EngineIcon } from "../icons";
import { engineLabel } from "../sidebarModel";
import { activeWorktree, num } from "../sessionUi";
import type { ChangesInfo } from "../useServer";
import { Ms } from "./Ms";
import { L } from "./strings";
import { bestAttempt, type BestAttempt } from "./bestAttempt";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const MAX_FILES = 12;

type FileStat = { path: string; status: string; added: number; removed: number; before: string; after: string; plain: boolean };

/** ملفات كل محاولة بعدد الأسطر؛ undefined = التغييرات ما وصلت بعد */
export function attemptFiles(changes: ChangesInfo | undefined): FileStat[] | undefined {
  if (!changes) return undefined;
  return changes.files.map((f) => {
    const plain = !f.binary && !f.truncated;
    return { path: f.path, status: f.status, before: f.before, after: f.after, plain, ...(plain ? diffCounts(f.before, f.after) : { added: 0, removed: 0 }) };
  });
}

/** المحاولات اللي تنحذف بعد الدمج: كل محاولة ما اندمجت ونسختها شغّالة وما عليها عملية */
export function leftoverAttempts(attempts: SessionInfo[]): SessionInfo[] {
  if (!attempts.some((s) => s.workspace?.state === "merged")) return [];
  return attempts.filter((s) => activeWorktree(s) && s.status !== "running" && !s.workspaceOp);
}

function stateLabel(s: SessionInfo): { text: string; tone: string } {
  if (s.workspace?.state === "merged") return { text: L.attemptMerged, tone: "bg-success-container text-on-success-container" };
  if (s.status === "awaiting-approval" || s.status === "awaiting-answer") return { text: L.waitingApproval, tone: "bg-warning-container text-on-warning-container" };
  if (s.status === "running") return { text: L.running, tone: "bg-light-primary/15 dark:bg-dark-primary/20 text-light-primary dark:text-dark-primary" };
  if (s.status === "error") return { text: L.attemptError, tone: "bg-light-error/10 dark:bg-dark-error/20 text-light-error dark:text-dark-error" };
  return { text: L.waitingForYou, tone: `bg-light-surface-container dark:bg-dark-surface-container ${TV}` };
}

/** سبب الاقتراح بجملة وحدة */
export function bestText(best: BestAttempt, attempts: readonly SessionInfo[]): string {
  const name = (id: string) => engineLabel(attempts.find((s) => s.id === id)!);
  if (best.kind === "none") return best.why === "all-failed" ? L.noPickFailed : L.noPickNotChecked;
  if (best.kind === "close") return L.attemptsClose(best.ids.map(name).join(L.listSep));
  const reasons = [
    best.onlyPassed ? L.reasonOnlyPassed : L.reasonPassed,
    ...(best.keptTests ? [L.reasonKeptTests] : []),
    ...(best.smallest && best.lines !== null ? [L.reasonSmallest(best.lines)] : []),
    ...(best.cheapest ? [L.reasonCheapest] : []),
  ];
  return L.suggestedPick(name(best.id), reasons.join(L.listSep));
}

/** رأي الحَكَم لو كل المحاولات اللي قارنها موجودة؛ stale = تغيّرت محاولة أو انضافت بعده (الدمج ما ينحسب) */
export function currentVerdict(task: Pick<ProjectTask, "verdict">, attempts: readonly SessionInfo[]): (TaskVerdict & { stale: boolean }) | null {
  const v = task.verdict;
  if (!v || !v.attempts.every((id) => attempts.some((s) => s.id === id))) return null;
  const merged = attempts.some((s) => s.workspace?.state === "merged");
  return { ...v, stale: !merged && attempts.some((s) => !v.attempts.includes(s.id) || s.lastActivity > v.at) };
}

const nameOf = (engine: Engine) => ENGINES.find((e) => e.id === engine)?.label ?? engine;

/** زر سؤال الحَكَم وآخر رأي له. رأي بس: الدمج يبقى بيد المستخدم */
function JudgeBox(props: { judge?: JudgeProps | undefined; verdict: ReturnType<typeof currentVerdict>; attempts: SessionInfo[]; canAsk: boolean }) {
  const { judge, verdict: v } = props;
  const pick = v?.pick ? props.attempts.find((s) => s.id === v.pick) : undefined;
  return (
    <div role="status" className={`flex items-start gap-gutter-sm rounded-md px-gutter-sm py-gutter-xs font-label text-label-md bg-light-surface-container dark:bg-dark-surface-container ${TS}`}>
      <Ms n="rate_review" className="text-[16px] mt-0.5" />
      <div className="flex-1 min-w-0 space-y-0.5">
        {v && (
          <>
            <p className="m-0">{pick ? L.judgePick(nameOf(v.engine), v.attempts.indexOf(pick.id) + 1, engineLabel(pick)) : L.judgeNoPick(nameOf(v.engine))}</p>
            <p className="m-0 font-body text-body-sm" dir="auto">{v.reason}</p>
            {v.stale && <p className={`m-0 text-label-sm ${TV}`}>{L.judgeStale}</p>}
          </>
        )}
        {judge?.error && !judge.running && <p role="alert" className="m-0 text-light-error dark:text-dark-error">{serverText(judge.error)}</p>}
        {judge && (judge.running ? <p className="m-0">{L.judgeRunning(nameOf(judge.engine))}</p> : !v && <p className={`m-0 font-body text-body-sm ${TV}`}>{props.canAsk ? L.judgeAskHint : L.judgeWait}</p>)}
      </div>
      {judge && !judge.running && (!v || v.stale || judge.error) && (
        <button type="button" disabled={!props.canAsk} onClick={judge.onAsk} className="shrink-0 h-7 inline-flex items-center rounded-lg border border-current/30 px-gutter-sm hover:bg-black/5 disabled:opacity-40">{L.judgeAsk(nameOf(judge.engine))}</button>
      )}
    </div>
  );
}

export type JudgeProps = { engine: Engine; running: boolean; error?: string; onAsk: () => void };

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
  /** الحَكَم المختار من الإعدادات؛ بدونه = مطفّي */
  judge?: JudgeProps | undefined;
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
  const best = useMemo(() => bestAttempt(props.attempts, files), [props.attempts, files]);
  const verdict = currentVerdict(props.task, props.attempts);
  const canAsk = props.attempts.every((s) => !["running", "awaiting-approval", "awaiting-answer"].includes(s.status) && !s.checks && !s.fix && !s.workspaceOp)
    && props.attempts.filter((s) => activeWorktree(s) && files[s.id]?.length).length > 1;
  /** الملف المفتوح فرقه: محاولة + مسار */
  const [open, setOpen] = useState<{ id: string; path: string } | null>(null);
  const leftover = leftoverAttempts(props.attempts);
  const merged = props.attempts.find((s) => s.workspace?.state === "merged");
  const [confirming, setConfirming] = useState(false);
  // الحذف بعدد الملفات اللي شافها المستخدم: لو الخادم لقى عدد غير، يرد بطلب تأكيد ونافذة الحذف المعتادة تطلع.
  // confirmFiles موجود دائماً = ما ينكتب ملخص ذاكرة لمحاولة انرمت
  const lostFiles = leftover.reduce((n, s) => n + (files[s.id]?.length ?? 0), 0);
  const countsReady = leftover.every((s) => files[s.id] !== undefined);
  const removeLeftover = () => {
    for (const s of leftover) props.send({ type: "delete-session", sessionId: s.id, confirmFiles: files[s.id]?.length ?? 0 });
    setConfirming(false);
  };

  return (
    <Modal title={L.compareTitle(props.task.title)} onClose={props.onClose} className="attempt-compare">
      <div className="modal-body">
        <p className={`font-body text-body-sm ${TV}`}>{L.compareHint}</p>
        {merged && leftover.length > 0 && (
          <div role="status" className="flex flex-wrap items-center gap-gutter-sm rounded-md bg-success-container text-on-success-container px-gutter-sm py-gutter-xs font-label text-label-md">
            <Ms n="check_circle" className="text-[16px]" />
            <span className="flex-1 min-w-0">{confirming ? L.removeLeftoverConfirm(leftover.length, lostFiles) : L.mergedPickCleanup(engineLabel(merged), leftover.length)}</span>
            {confirming ? (
              <>
                <button type="button" onClick={() => setConfirming(false)} className="h-7 rounded-lg px-gutter-sm hover:bg-black/5">{L.cancel}</button>
                <button type="button" onClick={removeLeftover} className="h-7 rounded-lg bg-light-error dark:bg-dark-error px-gutter-sm text-light-on-error dark:text-dark-on-error hover:opacity-90">{L.removeLeftoverYes(leftover.length)}</button>
              </>
            ) : (
              <button type="button" disabled={!countsReady} onClick={() => setConfirming(true)} className="h-7 inline-flex items-center gap-1 rounded-lg border border-current/30 px-gutter-sm hover:bg-black/5 disabled:opacity-40">
                <Ms n="delete" className="text-[14px]" />
                {L.removeLeftover(leftover.length)}
              </button>
            )}
          </div>
        )}
        {best && (
          <div role="status" className={`flex items-start gap-gutter-sm rounded-md px-gutter-sm py-gutter-xs font-label text-label-md ${best.kind === "pick" ? "bg-success-container text-on-success-container" : `bg-light-surface-container dark:bg-dark-surface-container ${TS}`}`}>
            <Ms n={best.kind === "pick" ? "check_circle" : "info"} className="text-[16px] mt-0.5" />
            <span className="flex-1 min-w-0">
              {bestText(best, props.attempts)}
              {best.kind !== "none" && <span className="block text-label-sm opacity-80">{L.suggestHint}</span>}
            </span>
          </div>
        )}
        {(verdict || (props.judge && !merged)) && <JudgeBox judge={merged ? undefined : props.judge} verdict={verdict} attempts={props.attempts} canAsk={canAsk} />}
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
                  {best?.kind === "pick" && best.id === s.id && <span className="shrink-0 rounded-md bg-success-container text-on-success-container px-1.5 py-0.5 font-label text-label-sm">{L.suggested}</span>}
                  {verdict?.pick === s.id && <span className={`shrink-0 rounded-md bg-light-surface-container-highest dark:bg-dark-surface-container-highest ${TS} px-1.5 py-0.5 font-label text-label-sm`}>{L.judgePicked}</span>}
                  <span className={`ms-auto shrink-0 rounded-md px-1.5 py-0.5 font-label text-label-sm ${st.tone}`}>{st.text}</span>
                </header>
                {s.model && <p className={`font-mono text-mono-sm ${TV} truncate`} dir="ltr">{s.model}</p>}
                <dl className="grid grid-cols-[auto_1fr] gap-x-gutter-sm gap-y-1 font-label text-label-md">
                  <dt className={TV}>{L.checksLabel}</dt>
                  <dd><ChecksCell s={s} /></dd>
                  <dt className={TV}>{L.workTimeLabel}</dt>
                  <dd className={TS} dir="ltr" title={L.workTimeHint}>{s.status === "running" ? "…" : s.workMs ? formatElapsed(s.workMs) : "—"}</dd>
                  <dt className={TV}>{L.costLabel}</dt>
                  <dd className={TS} dir="ltr">{costLabel(s.usage.costUsd, s.engine)}</dd>
                  <dt className={TV}>{L.tokensLabel}</dt>
                  <dd className={TS} dir="ltr">{num(s.usage.inputTokens + s.usage.outputTokens)}</dd>
                  <dt className={TV}>{L.changedFiles}</dt>
                  <dd className={TS}>
                    {list === undefined ? (err ? <span className={TV}>{err}</span> : <span className={TV}>{activeWorktree(s) ? "…" : "—"}</span>) : (
                      <span>
                        {num(list.length)}{" "}
                        <bdi dir="ltr" className="font-mono text-mono-sm"><span className="text-success">+{num(added)}</span> <span className="text-light-error dark:text-dark-error">−{num(removed)}</span></bdi>
                      </span>
                    )}
                  </dd>
                </dl>
                {verdict?.attempts.includes(s.id) && (
                  <p className={`m-0 font-body text-body-sm ${TV}`}>
                    <span className={TS}>{L.attemptNo(verdict.attempts.indexOf(s.id) + 1)}</span>
                    {verdict.notes[s.id] && <>{". "}<bdi>{verdict.notes[s.id]}</bdi></>}
                  </p>
                )}
                {!!list?.length && (
                  <ul aria-label={L.changedFiles} className="space-y-0.5 border-t border-light-outline-variant dark:border-dark-outline-variant pt-gutter-xs">
                    {list.slice(0, MAX_FILES).map((f) => {
                      const shown = open?.id === s.id && open.path === f.path;
                      return (
                        <li key={f.path} className="min-w-0">
                          <button type="button" aria-expanded={shown} aria-label={L.showFileDiff(f.path)} disabled={!f.plain} onClick={() => setOpen(shown ? null : { id: s.id, path: f.path })} className={`w-full flex items-center gap-gutter-xs min-w-0 rounded-sm px-0.5 font-mono text-mono-sm text-start hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high disabled:hover:bg-transparent`}>
                            <Ms n={shown ? "expand_less" : "expand_more"} className={`text-[14px] shrink-0 ${TV}`} />
                            <span className={`truncate ${TS}`} dir="ltr" title={f.path}>{f.path}</span>
                            {(touched.get(f.path) ?? 0) === 1 && props.attempts.length > 1 && <span className={`shrink-0 rounded-sm bg-light-surface-container-high dark:bg-dark-surface-container-high px-1 font-label text-label-sm ${TV}`}>{L.onlyHere}</span>}
                            <bdi dir="ltr" className="ms-auto shrink-0"><span className="text-success">+{f.added}</span> <span className="text-light-error dark:text-dark-error">−{f.removed}</span></bdi>
                          </button>
                          {shown && (
                            <div className="attempt-diff mt-1 max-h-72 overflow-auto rounded-sm border border-light-outline-variant dark:border-dark-outline-variant" dir="ltr">
                              <DiffView before={f.before} after={f.after} />
                            </div>
                          )}
                        </li>
                      );
                    })}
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
