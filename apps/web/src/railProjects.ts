import { useSyncExternalStore } from "react";
import { lsGet, lsSet } from "./sessionUi";

/** مشاريع شريط الجلسات: المفاتيح اللي أضافها المستخدم (بالترتيب) والمشاريع المفتوحة، محفوظة محلياً */
export interface RailState {
  projects: string[];
  expanded: string[];
}

const PROJECTS = "seework.rail.projects";
const EXPANDED = "seework.rail.expanded";

function read(k: string): string[] {
  try {
    const v: unknown = JSON.parse(lsGet(k) ?? "[]");
    return Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string"))] : [];
  } catch {
    return [];
  }
}

let state: RailState | null = null;
const subs = new Set<() => void>();
const get = (): RailState => (state ??= { projects: read(PROJECTS), expanded: read(EXPANDED) });
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};

function set(patch: Partial<RailState>) {
  state = { ...get(), ...patch };
  // lsSet يبتلع منع التخزين
  if (patch.projects) lsSet(PROJECTS, JSON.stringify(patch.projects));
  if (patch.expanded) lsSet(EXPANDED, JSON.stringify(patch.expanded));
  subs.forEach((f) => f());
}

const without = (list: string[], key: string) => list.filter((k) => k !== key);

export const useRail = () => useSyncExternalStore(subscribe, get, get);

export function expandRailProject(key: string) {
  const { expanded } = get();
  if (!expanded.includes(key)) set({ expanded: [...expanded, key] });
}

export function toggleRailProject(key: string) {
  const { expanded } = get();
  set({ expanded: expanded.includes(key) ? without(expanded, key) : [...expanded, key] });
}

/** إضافة مشروع للشريط (بآخر القائمة) وفتحه */
export function addRailProject(key: string) {
  const { projects } = get();
  if (!projects.includes(key)) set({ projects: [...projects, key] });
  expandRailProject(key);
}

/** إزالة من الشريط فقط (الجلسات والمشروع ما يتأثرون) */
export function removeRailProject(key: string) {
  const { projects, expanded } = get();
  set({ projects: without(projects, key), expanded: without(expanded, key) });
}
