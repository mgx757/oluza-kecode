/** أقسام KeyCode وتنقّلها. الرابط (hash) يتغيّر مع الصفحة: #/workspace/parallel */

export type PageId = "overview" | "projects" | "workspace" | "chats" | "tasks" | "review" | "brain" | "agents" | "activity" | "settings";

export const NAV: { group: string; items: { id: PageId; label: string }[] }[] = [
  {
    group: "العمل",
    items: [
      { id: "overview", label: "نظرة عامة" },
      { id: "projects", label: "المشاريع" },
      { id: "workspace", label: "مساحة العمل" },
      { id: "chats", label: "المحادثات" },
      { id: "tasks", label: "المهام" },
    ],
  },
  {
    group: "الكود",
    items: [
      { id: "review", label: "المراجعة وGit" },
      { id: "brain", label: "عقل المشروع" },
    ],
  },
  {
    group: "النظام",
    items: [
      { id: "agents", label: "الوكلاء" },
      { id: "activity", label: "النشاط" },
      { id: "settings", label: "الإعدادات" },
    ],
  },
];

export const PAGES: PageId[] = NAV.flatMap((g) => g.items.map((i) => i.id));
export const PAGE_LABEL = Object.fromEntries(NAV.flatMap((g) => g.items.map((i) => [i.id, i.label]))) as Record<PageId, string>;
export const DEFAULT_PAGE: PageId = "overview";

/** تبويبات مساحة العمل */
export type WorkspaceTab = "parallel" | "editor";
export const WORKSPACE_TABS: { id: WorkspaceTab; label: string }[] = [
  { id: "parallel", label: "الجلسات المتوازية" },
  { id: "editor", label: "المحرر" },
];

export interface Route {
  page: PageId;
  /** تبويب مساحة العمل (للصفحات الباقية يبقى undefined) */
  tab?: WorkspaceTab;
}

/** يحلّل الـ hash. أي شي مجهول يرجع للصفحة الافتراضية (بدون رمي خطأ) */
export function parseHash(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const page = (PAGES as string[]).includes(parts[0] ?? "") ? (parts[0] as PageId) : DEFAULT_PAGE;
  if (page === "workspace") return { page, tab: parts[1] === "editor" ? "editor" : "parallel" };
  return { page };
}

/** الرابط الكامل للمسار؛ مساحة العمل دائماً مع تبويبها */
export function hashFor(route: Route): string {
  if (route.page === "workspace") return `#/workspace/${route.tab ?? "parallel"}`;
  return `#/${route.page}`;
}

/** مسار الصفحة (breadcrumb): المشروع ثم القسم ثم التبويب/الجلسة */
export function breadcrumbs(route: Route, opts: { project?: string; session?: string }): string[] {
  const trail = [opts.project ?? "بدون مشروع", PAGE_LABEL[route.page]];
  if (route.page === "workspace") trail.push(WORKSPACE_TABS.find((t) => t.id === route.tab)?.label ?? "");
  else if ((route.page === "chats" || route.page === "review") && opts.session) trail.push(opts.session);
  return trail.filter(Boolean);
}
