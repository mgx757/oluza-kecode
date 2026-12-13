import type { SwPage } from "./Shell";

const TITLES: Record<SwPage, string> = {
  overview: "نظرة عامة",
  projects: "المشاريع",
  chat: "المحادثات",
  workspace: "مساحة العمل",
  tasks: "المهام",
  git: "المراجعة وGit",
  agents: "الوكلاء",
  usage: "استهلاك خطط الوكلاء",
  settings: "الإعدادات",
  activity: "سجل النشاط",
};

/** صفحة ما انبنت بعد (مرحلة لاحقة من تطبيق التصميم) */
export function SwPagePending(props: { page: SwPage }) {
  return (
    <main className="flex-1 min-w-0 overflow-y-auto bg-light-surface dark:bg-dark-surface px-gutter-xl py-gutter-lg">
      <div className="mx-auto max-w-[1152px]">
        <h1 className="font-headline text-headline-md text-light-on-surface dark:text-dark-on-surface">{TITLES[props.page]}</h1>
      </div>
    </main>
  );
}
