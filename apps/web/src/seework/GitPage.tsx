/**
 * المراجعة وGit (docs/seework-design/stitch/git_seework): تغييرات نسخة الجلسة المستقلة ببيانات Kecode الحقيقية.
 * - الجلسة: المفتوحة لو لها نسخة مستقلة (worktree)، وإلا آخر جلسة بنسخة مستقلة.
 * - «اعتماد الالتزام» = حفظ ودمج Kecode: commit لكل تغييرات النسخة في فرعها ثم دمجه في الفرع الأصلي.
 *   الدمج يشمل كل الملفات، فمربعات الاختيار معلّمة وما تنشال.
 * - «رفع التغييرات» يفتح نافذة طلب الدمج (PR)، و«تحديث» يعيد حساب التغييرات (Kecode ما يسحب من الخادم البعيد).
 * - «آخر الالتزامات»: جلسات المشروع اللي انحفظت واندمجت (Kecode ما يقرأ سجل git).
 */
import { useEffect, useMemo, useState } from "react";
import { ENGINES, type ClientCommand, type SessionInfo } from "@kecode/shared";
import { diffCounts, diffText } from "../DiffView";
import type { ChangesInfo, FeedItem } from "../useServer";
import { folderName, projectDir, projectKey, relTime } from "../sidebarModel";
import { activeWorktree } from "../sessionUi";
import { suggestMessage } from "../Workspace";
import { Ms } from "./Ms";
import { L } from "./strings";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const BOV = "border-light-outline-variant dark:border-dark-outline-variant";
const CARD = `rounded-md border ${BOV} bg-light-surface-container-low dark:bg-dark-surface-container-low`;
const HEAD = `px-gutter-md py-gutter-sm border-b ${BOV} flex items-center justify-between`;
const DIVIDE = "divide-y divide-light-outline-variant dark:divide-dark-outline-variant";
const engineLabel = (engine: string) => ENGINES.find((e) => e.id === engine)?.label ?? engine;

export function SwGit(props: {
  active?: SessionInfo;
  sessions: SessionInfo[];
  feeds: Record<string, FeedItem[]>;
  lost: Record<string, true>;
  changes: Record<string, ChangesInfo | undefined>;
  connected: boolean;
  titleOf: (s: SessionInfo) => string;
  send: (cmd: ClientCommand) => boolean | void;
  onCommit: (s: SessionInfo, message: string) => void;
  onPullRequest: (s: SessionInfo) => void;
}) {
  const usable = (s?: SessionInfo) => !!s && activeWorktree(s) && !props.lost[s.id];
  const s = usable(props.active) ? props.active : [...props.sessions].sort((a, b) => b.lastActivity - a.lastActivity).find(usable);
  const ws = s?.workspace;
  const refresh = () => s && props.send({ type: "get-changes", sessionId: s.id });
  useEffect(() => {
    if (s && props.connected) refresh();
  }, [s?.id, props.connected]); // eslint-disable-line react-hooks/exhaustive-deps

  const files = (s && props.changes[s.id]?.files) || [];
  const stats = useMemo(() => files.map((f) => (f.binary || f.truncated ? { added: 0, removed: 0 } : diffCounts(f.before, f.after))), [files]);
  const added = stats.reduce((n, x) => n + x.added, 0);
  const removed = stats.reduce((n, x) => n + x.removed, 0);
  const [selected, setSelected] = useState<string | null>(null);
  const sel = files.find((f) => f.path === selected) ?? files[0];
  const lines = sel && !sel.binary && !sel.truncated ? diffText(sel.before, sel.after).split("\n") : [];

  const [message, setMessage] = useState("");
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    setTouched(false);
  }, [s?.id]);
  useEffect(() => {
    if (!touched) setMessage(files.length ? suggestMessage(files) : "");
  }, [files, touched]);

  const feed = s ? props.feeds[s.id] ?? [] : [];
  const checks = [...feed].reverse().find((it): it is Extract<FeedItem, { kind: "checks" }> => it.kind === "checks");
  const project = s ? projectKey(projectDir(s)) : null;
  const merged = props.sessions
    .filter((x) => x.workspace?.state === "merged" && (!project || projectKey(projectDir(x)) === project))
    .sort((a, b) => b.lastActivity - a.lastActivity)
    .slice(0, 5);
  const canCommit = !!s && props.connected && files.length > 0 && !!message.trim() && s.status !== "running";

  return (
    <main className="flex-1 min-w-0 overflow-y-auto px-gutter-xl py-gutter-lg bg-light-surface dark:bg-dark-surface">
      <div className="max-w-6xl mx-auto space-y-gutter-md">
        <div className={`flex flex-wrap items-center justify-between gap-gutter-md border-b ${BOV} pb-gutter-sm`}>
          <div className="flex flex-wrap items-center gap-gutter-sm">
            {s && (
              <>
                <span className={`rounded-sm bg-light-surface-container-low dark:bg-dark-surface-container-low border ${BOV} px-gutter-sm py-gutter-xs font-label text-label-sm ${TS}`}>{folderName(projectDir(s))}</span>
                <span dir="ltr" className={`inline-flex items-center gap-gutter-xs rounded-sm bg-light-surface-container dark:bg-dark-surface-container px-gutter-sm py-gutter-xs font-mono text-mono-sm ${TV}`}>
                  <Ms n="commit" className="text-[13px]" /> {ws?.branch}{ws?.baseBranch ? ` → ${ws.baseBranch}` : ""}
                </span>
                <span className={`font-label text-label-sm ${TV}`}>{files.length} {L.modifiedFilesWord(files.length)}</span>
              </>
            )}
            {!s && <span className={`font-label text-label-sm ${TV}`}>{L.noIsolatedSession}</span>}
          </div>
          <div className="flex items-center gap-gutter-xs">
            <button type="button" title={L.refreshChanges} aria-label={L.refreshChanges} disabled={!s || !props.connected} onClick={refresh} className={`inline-flex size-8 items-center justify-center rounded ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface disabled:opacity-40`}>
              <Ms n="sync" className="text-[16px]" />
            </button>
            <button type="button" title={L.pushAndOpenPr} aria-label={L.pushChanges} disabled={!s || !props.connected} onClick={() => s && props.onPullRequest(s)} className="inline-flex size-8 items-center justify-center rounded text-light-primary dark:text-dark-primary hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high disabled:opacity-40">
              <Ms n="cloud_upload" className="text-[16px]" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-md">
          <div className="lg:col-span-5 space-y-gutter-md">
            <section aria-label={L.changedFiles} data-sw-glass="panel" className={CARD}>
              <div className={HEAD}>
                <h2 className={`font-title text-title-md ${TS}`}>{L.pendingChanges}</h2>
                <span dir="ltr" className="font-mono text-mono-sm text-on-success-container bg-success-container px-gutter-xs rounded-sm tabular-nums">+{added} / -{removed}</span>
              </div>
              <div className={DIVIDE}>
                {files.map((f, i) => {
                  const on = f.path === sel?.path;
                  return (
                    <button key={f.path} type="button" title={L.mergeIncludesAll} onClick={() => setSelected(f.path)} className={`w-full px-gutter-md py-gutter-sm flex items-center justify-between gap-gutter-sm text-start ${on ? "bg-light-surface-container dark:bg-dark-surface-container" : "hover:bg-light-surface-container dark:hover:bg-dark-surface-container"}`}>
                      <span className="flex items-center gap-gutter-sm min-w-0">
                        <input type="checkbox" checked readOnly tabIndex={-1} aria-hidden="true" className="pointer-events-none size-4 shrink-0 accent-current" />
                        <span dir="ltr" className={`font-mono text-mono-sm ${on ? TS : TV} truncate`}>{f.path}</span>
                      </span>
                      <span dir="ltr" className="font-mono text-mono-sm text-on-success-container shrink-0">+{stats[i]!.added} -{stats[i]!.removed}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            <section aria-label={L.commitMessage} data-sw-glass="panel" className={`${CARD} p-gutter-md space-y-gutter-sm`}>
              <textarea
                rows={2}
                dir="auto"
                aria-label={L.commitMessage}
                placeholder={L.commitPlaceholder}
                value={message}
                disabled={!s}
                onChange={(e) => {
                  setTouched(true);
                  setMessage(e.target.value);
                }}
                className={`w-full resize-none rounded-sm border ${BOV} bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest p-gutter-sm font-body text-body-sm ${TS} placeholder:text-light-on-surface-variant dark:placeholder:text-dark-on-surface-variant focus:outline-none focus:border-light-outline dark:focus:border-dark-outline`}
              />
              <div className="flex items-center justify-end gap-gutter-xs">
                <button
                  type="button"
                  title={s?.status === "running" ? L.waitForAgent : L.commitAndMergeInto(ws?.baseBranch)}
                  aria-label={L.approveCommit}
                  disabled={!canCommit}
                  onClick={() => s && props.onCommit(s, message.trim())}
                  className="inline-flex size-8 items-center justify-center rounded text-light-primary dark:text-dark-primary hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high transition-colors duration-state-change disabled:opacity-40"
                >
                  <Ms n="check" className="text-[16px]" />
                </button>
              </div>
            </section>

            <section aria-label={L.commitLog} data-sw-glass="panel" className={CARD}>
              <div className={`px-gutter-md py-gutter-sm border-b ${BOV}`}>
                <h2 className={`font-title text-title-md ${TS}`}>{L.latestCommits}</h2>
              </div>
              <div className={DIVIDE}>
                {merged.map((m) => (
                  <div key={m.id} className="px-gutter-md py-gutter-sm flex items-center justify-between gap-gutter-sm">
                    <div className="min-w-0">
                      <p className={`font-label text-label-lg ${TS} truncate`} dir="auto">{props.titleOf(m)}</p>
                      <p className={`font-body text-body-sm ${TV}`}>{engineLabel(m.engine)} · {relTime(m.lastActivity)}</p>
                    </div>
                    <span dir="ltr" className={`font-mono text-mono-sm ${TV} shrink-0`}>{m.workspace?.branch?.replace(/^kecode\//, "")}</span>
                  </div>
                ))}
              </div>
            </section>
          </div>

          <div className="lg:col-span-7">
            <section aria-label={L.diffPreview} data-sw-glass="panel" className={`${CARD} overflow-hidden`}>
              <div className={HEAD}>
                <span dir="ltr" className={`font-mono text-mono-sm ${TS} truncate`}>{sel?.path ?? ""}</span>
                {checks && (
                  <div className={`flex items-center gap-gutter-sm font-label text-label-sm ${TV} shrink-0`}>
                    <span className="inline-flex items-center gap-gutter-xs">
                      <Ms n={checks.ok ? "check_circle" : "error"} className={`text-[13px] ${checks.ok ? "text-success" : "text-light-error dark:text-dark-error"}`} /> {checks.ok ? L.checksPassed : L.checkFailed}
                    </span>
                  </div>
                )}
              </div>
              <div dir="ltr" className="bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest p-gutter-md font-mono text-mono-sm space-y-gutter-xs overflow-x-auto max-h-[70vh] overflow-y-auto">
                {sel?.binary && <p className={TV}>Binary file</p>}
                {sel?.truncated && <p className={TV}>File too large to show</p>}
                {lines.slice(0, 600).map((l, i) => {
                  if (l.startsWith("+")) return <p key={i} className="rounded-sm bg-success-container text-on-success-container px-gutter-xs whitespace-pre">{l}</p>;
                  if (l.startsWith("-")) return <p key={i} className="rounded-sm bg-light-error-container dark:bg-dark-error-container text-light-on-error-container dark:text-dark-on-error-container px-gutter-xs whitespace-pre">{l}</p>;
                  return <p key={i} className={`${TV} whitespace-pre`}>{l}</p>;
                })}
              </div>
            </section>
          </div>
        </div>
      </div>
    </main>
  );
}
