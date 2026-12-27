/**
 * صفحة «المحادثات»: كل محادثاتك من كل المشاريع، الأحدث أولاً ومقسومة بالأيام، مع بحث وتصفية (ينتظرك، يعمل).
 * الصف نفسه حق صفحة المشروع (ProjectChatRow)، ومعه اسم المشروع وسبب الانتظار.
 */
import { useContext, useState } from "react";
import { isMerged, type SessionInfo } from "@seework/shared";
import { num } from "../sessionUi";
import { bucketByDay, bucketLabel, isScratch, projectDir } from "../sidebarModel";
import { ArtkUi } from "./design";
import { Ms } from "./Ms";
import { ProjectChatRow } from "./ProjectPage";
import { L } from "./strings";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
/** أكثر من كذا يبطّئ الصفحة؛ الباقي بزر «عرض المزيد» */
const PAGE = 100;

export type ChatFilter = "all" | "needs" | "running";

/** ليش تنتظر المستخدم؛ null = ما تنتظره */
export function needsWhy(s: SessionInfo): string | null {
  if (s.status === "awaiting-approval") return L.todayApproval;
  if (s.status === "awaiting-answer") return L.todayAnswer;
  if (isMerged(s.workspace)) return null;
  if (s.limitHit) return s.limitHit === "cost" ? L.limitHitCost : L.limitHitTime;
  if (s.status === "error" || s.turnFailed) return L.todayError;
  if (s.pendingPlan) return L.todayPlan;
  const pr = s.workspace?.pr?.status;
  if (pr?.state === "open" && pr.failed) return L.todayPrFailed;
  if (pr?.state === "open" && pr.conflicts) return L.todayPrConflicts;
  return null;
}

const isRunning = (s: SessionInfo) => s.status === "running" || !!s.checks || !!s.fix;

export function filterChats(sessions: readonly SessionInfo[], filter: ChatFilter, term: string, text: (s: SessionInfo) => string): SessionInfo[] {
  const q = term.trim().toLowerCase();
  return [...sessions]
    .sort((a, b) => b.lastActivity - a.lastActivity)
    .filter((s) => (filter === "all" || (filter === "needs" ? !isRunning(s) && !!needsWhy(s) : isRunning(s))) && (!q || text(s).toLowerCase().includes(q)));
}

export function SwChats(props: {
  sessions: SessionInfo[];
  activeId?: string | null;
  lost: Record<string, boolean | undefined>;
  titleOf: (s: SessionInfo) => string;
  projectName: (dir: string) => string;
  chatPinned: (s: SessionInfo) => boolean;
  onOpen: (id: string) => void;
  onNew: () => void;
  onPin: (s: SessionInfo) => void;
  onRename: (s: SessionInfo, name: string) => void;
  onDelete: (s: SessionInfo) => void;
  phone?: boolean;
}) {
  const artk = useContext(ArtkUi);
  const phone = !!props.phone;
  const [filter, setFilter] = useState<ChatFilter>("all");
  const [term, setTerm] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const where = (s: SessionInfo) => (isScratch(s) ? L.chat : props.projectName(projectDir(s)));
  const text = (s: SessionInfo) => `${props.titleOf(s)} ${where(s)}`;
  const count = (f: ChatFilter) => filterChats(props.sessions, f, "", text).length;
  const list = filterChats(props.sessions, filter, term, text);
  const shown = list.slice(0, limit);
  const round = artk ? "rounded-lg" : "rounded-sm";
  const card = artk ? "rounded-xl" : "rounded-md";
  const filters: Array<[ChatFilter, string]> = [["all", L.all], ["needs", L.waitingForYou], ["running", L.running]];
  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div className={`mx-auto w-full max-w-[880px] space-y-gutter-md ${phone ? "p-gutter-md" : "px-gutter-xl py-gutter-lg"}`}>
        <header className="flex items-center justify-between gap-gutter-md">
          <h1 className={`m-0 font-headline text-headline-md ${TS}`}>{L.chats}</h1>
          <button type="button" title={L.newChat} aria-label={L.newChat} onClick={props.onNew} className={`inline-flex shrink-0 items-center justify-center ${phone ? "size-11" : "size-9"} ${round} bg-light-primary dark:bg-dark-primary font-label text-label-lg text-light-on-primary dark:text-dark-on-primary hover:opacity-90`}>
            <Ms n="add" className="text-[20px]" />
          </button>
        </header>
        <div className="flex flex-wrap items-center gap-gutter-sm">
          <label className={`flex min-w-[12rem] flex-1 items-center gap-gutter-sm ${phone ? "h-11" : "h-9"} px-gutter-sm ${round} border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low`}>
            <Ms n="search" className={`text-[16px] shrink-0 ${TV}`} />
            <input type="search" value={term} onChange={(e) => { setTerm(e.target.value); setLimit(PAGE); }} placeholder={L.searchChats} aria-label={L.searchChats} className={`min-w-0 flex-1 border-0 bg-transparent p-0 font-body text-body-md ${TS} focus:outline-none`} style={{ outline: "none" }} />
          </label>
          <div role="group" aria-label={L.filterChats} className="flex items-center gap-1">
            {filters.map(([f, label]) => {
              const n = f === "all" ? 0 : count(f);
              return (
                <button key={f} type="button" aria-pressed={filter === f} onClick={() => { setFilter(f); setLimit(PAGE); }} className={`${phone ? "h-11" : "h-9"} px-gutter-md ${round} border font-label text-label-md transition-colors ${filter === f ? `border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-high dark:bg-dark-surface-container-high ${TS}` : `border-transparent ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high`}`}>
                  {label}{n > 0 && <span className="ms-1 tabular-nums">{num(n)}</span>}
                </button>
              );
            })}
          </div>
        </div>
        {shown.length === 0 && (
          <p className={`m-0 ${card} border border-dashed border-light-outline-variant dark:border-dark-outline-variant p-gutter-lg text-center font-body text-body-md ${TV}`}>
            {term.trim() ? L.noResults : filter === "needs" ? L.todayNoNeeds : filter === "running" ? L.todayNoRunning : L.noChatsYet}
          </p>
        )}
        {bucketByDay(shown).map((g) => (
          <section key={g.bucket} aria-label={bucketLabel(g.bucket)} className="space-y-gutter-xs">
            <h2 className={`m-0 px-gutter-xs font-label text-label-md ${TV}`}>{bucketLabel(g.bucket)}</h2>
            <ul className={`m-0 list-none p-0 ${card} border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low divide-y divide-light-outline-variant dark:divide-dark-outline-variant`} data-sw-glass="tint">
              {g.items.map((s) => (
                <ProjectChatRow
                  key={s.id}
                  session={s}
                  title={props.titleOf(s)}
                  sub={where(s)}
                  note={isRunning(s) ? null : needsWhy(s)}
                  pinned={props.chatPinned(s)}
                  lost={!!props.lost[s.id]}
                  active={s.id === props.activeId}
                  phone={phone}
                  onOpen={() => props.onOpen(s.id)}
                  onPin={() => props.onPin(s)}
                  onRename={(n) => props.onRename(s, n)}
                  onDelete={() => props.onDelete(s)}
                />
              ))}
            </ul>
          </section>
        ))}
        {list.length > shown.length && (
          <button type="button" onClick={() => setLimit((n) => n + PAGE)} className={`mx-auto block ${phone ? "h-11" : "h-9"} px-gutter-md ${round} border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-md ${TS}`}>
            {L.showMoreChats(num(list.length - shown.length))}
          </button>
        )}
      </div>
    </div>
  );
}
