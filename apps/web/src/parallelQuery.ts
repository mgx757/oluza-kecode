import { ENGINES, type ApprovalMode, type Engine } from "@kecode/shared";

/** استعلام رابط «الجلسات المتوازية» (#/workspace/parallel?view=…&project=…): العرض والمرشّحات والجلسات المختارة */

export type ParallelView = "grid" | "focus" | "split";
export const PARALLEL_VIEWS: { id: ParallelView; label: string }[] = [
  { id: "grid", label: "شبكة" },
  { id: "focus", label: "تركيز" },
  { id: "split", label: "جنباً إلى جنب" },
];

export type CardStatus = "wait" | "run" | "idle" | "done" | "failed" | "stopped";
export const CARD_STATUSES: CardStatus[] = ["wait", "run", "idle", "done", "failed", "stopped"];
// ---------------------------------------------------------------- المرشّحات والرابط

export interface ParallelQuery {
  view?: ParallelView;
  /** مفتاح المشروع */
  project?: string;
  engine?: Engine;
  status?: CardStatus;
  mode?: ApprovalMode;
  /** التركيز: الجلسة المختارة */
  s?: string;
  /** جنباً إلى جنب: العمودان */
  a?: string;
  b?: string;
}

const KEYS = ["view", "project", "engine", "status", "mode", "s", "a", "b"] as const;

export function parallelToQuery(p: ParallelQuery): string {
  const q = new URLSearchParams();
  for (const k of KEYS) {
    const v = p[k];
    if (v && !(k === "view" && v === "grid")) q.set(k, v);
  }
  return q.toString();
}

export function queryToParallel(query: string): ParallelQuery {
  const q = new URLSearchParams(query);
  const out: ParallelQuery = {};
  const view = q.get("view");
  if (view && PARALLEL_VIEWS.some((v) => v.id === view)) out.view = view as ParallelView;
  const engine = q.get("engine");
  if (engine && ENGINES.some((e) => e.id === engine)) out.engine = engine as Engine;
  const status = q.get("status");
  if (status && (CARD_STATUSES as string[]).includes(status)) out.status = status as CardStatus;
  const mode = q.get("mode");
  if (mode === "manual" || mode === "protected") out.mode = mode;
  for (const k of ["project", "s", "a", "b"] as const) {
    const v = q.get(k);
    if (v) out[k] = v;
  }
  return out;
}

export const activeFilters = (p: ParallelQuery) => (["project", "engine", "status", "mode"] as const).filter((k) => !!p[k]).length;

