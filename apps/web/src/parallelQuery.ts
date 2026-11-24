import { ENGINES, type ApprovalMode, type Engine } from "@seework/shared";

/** استعلام رابط «الجلسات» (#/workspace/sessions?project=…&s=…): المرشّحات والجلسة المختارة. view وa وb من الروابط القديمة تُتجاهل */

export type CardStatus = "wait" | "run" | "idle" | "done" | "failed" | "stopped";
export const CARD_STATUSES: CardStatus[] = ["wait", "run", "idle", "done", "failed", "stopped"];
// ---------------------------------------------------------------- المرشّحات والرابط

export interface ParallelQuery {
  /** مفتاح المشروع */
  project?: string;
  engine?: Engine;
  status?: CardStatus;
  mode?: ApprovalMode;
  /** الجلسة المختارة */
  s?: string;
}

const KEYS = ["project", "engine", "status", "mode", "s"] as const;

export function parallelToQuery(p: ParallelQuery): string {
  const q = new URLSearchParams();
  for (const k of KEYS) {
    const v = p[k];
    if (v) q.set(k, v);
  }
  return q.toString();
}

export function queryToParallel(query: string): ParallelQuery {
  const q = new URLSearchParams(query);
  const out: ParallelQuery = {};
  const engine = q.get("engine");
  if (engine && ENGINES.some((e) => e.id === engine)) out.engine = engine as Engine;
  const status = q.get("status");
  if (status && (CARD_STATUSES as string[]).includes(status)) out.status = status as CardStatus;
  const mode = q.get("mode");
  if (mode === "manual" || mode === "protected") out.mode = mode;
  for (const k of ["project", "s"] as const) {
    const v = q.get(k);
    if (v) out[k] = v;
  }
  return out;
}

export const activeFilters = (p: ParallelQuery) => (["project", "engine", "status", "mode"] as const).filter((k) => !!p[k]).length;

