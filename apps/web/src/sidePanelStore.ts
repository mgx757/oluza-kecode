import { createContext } from "react";
import type { ServerEvent } from "@seework/shared";
import { lsGet, lsSet } from "./sessionUi";

/** صفحات القائمة اليسار في ARTK1، بترتيبها في الرئيسية */
export const PANEL_PAGES = ["env", "browser", "files", "diff", "pr", "linked", "device"] as const;
export type PanelPage = (typeof PANEL_PAGES)[number];
export interface PanelState {
  tabs: PanelPage[];
  active: "home" | PanelPage;
}

const KEY = "artk1.panel";
const START: PanelState = { tabs: ["browser"], active: "home" };
const isPage = (v: unknown): v is PanelPage => PANEL_PAGES.includes(v as PanelPage);

function saved(): PanelState {
  try {
    const v = JSON.parse(lsGet(KEY) ?? "null") as { tabs?: unknown; active?: unknown } | null;
    if (!v || !Array.isArray(v.tabs)) return START;
    const tabs = [...new Set(v.tabs.filter(isPage))];
    return { tabs, active: isPage(v.active) && tabs.includes(v.active) ? v.active : "home" };
  } catch {
    return START;
  }
}

/** الصفحات المفتوحة في القائمة اليسار: وحدة لكل المحادثات، فالتنقل بينها ما يغيّر مكانك */
class SidePanelStore {
  private state: PanelState | null = null;
  private listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  get = (): PanelState => (this.state ??= saved());
  private set(next: PanelState) {
    this.state = next;
    lsSet(KEY, JSON.stringify(next));
    for (const l of this.listeners) l();
  }
  open(page: "home" | PanelPage) {
    const { tabs } = this.get();
    this.set({ tabs: page === "home" || tabs.includes(page) ? tabs : [...tabs, page], active: page });
  }
  /** المفتوحة تنقفل: ننتقل للي جنبها */
  close(page: PanelPage) {
    const { tabs, active } = this.get();
    const at = tabs.indexOf(page);
    if (at < 0) return;
    const left = tabs.filter((t) => t !== page);
    this.set({ tabs: left, active: active === page ? left[Math.max(0, at - 1)] ?? "home" : active });
  }
}
export const sidePanelStore = new SidePanelStore();

/** الصفحة اللي ترسمها المحادثة في القائمة اليسار. null = تصميم بدون صفحات: لوحة البيئة والمتصفح كل واحد لحاله */
export const PanelPageContext = createContext<"home" | PanelPage | null>(null);

type Files = Extract<ServerEvent, { type: "session-files" }>;
/** آخر قائمة ملفات لكل محادثة */
class FilesStore {
  private all = new Map<string, Files>();
  private listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  get = (sessionId: string) => this.all.get(sessionId);
  handle(e: ServerEvent): boolean {
    if (e.type !== "session-files") return false;
    this.all.set(e.sessionId, e);
    for (const l of this.listeners) l();
    return true;
  }
}
export const filesStore = new FilesStore();

export interface TreeNode {
  name: string;
  path: string;
  dirs: TreeNode[];
  files: { name: string; path: string }[];
}
/** شجرة من مسارات مرتبة: المجلدات أول، وكل مستوى بترتيبه */
export function fileTree(paths: readonly string[]): TreeNode {
  const root: TreeNode = { name: "", path: "", dirs: [], files: [] };
  const known = new Map<string, TreeNode>([["", root]]);
  const dirOf = (path: string): TreeNode => {
    const have = known.get(path);
    if (have) return have;
    const at = path.lastIndexOf("/");
    const node: TreeNode = { name: path.slice(at + 1), path, dirs: [], files: [] };
    dirOf(at < 0 ? "" : path.slice(0, at)).dirs.push(node);
    known.set(path, node);
    return node;
  };
  for (const p of paths) {
    const at = p.lastIndexOf("/");
    dirOf(at < 0 ? "" : p.slice(0, at)).files.push({ name: p.slice(at + 1), path: p });
  }
  return root;
}
