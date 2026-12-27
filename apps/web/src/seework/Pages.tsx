import type { SwPage } from "./Shell";
import { L } from "./strings";

const TITLES: Record<SwPage, string> = {
  get overview() { return L.overview; },
  get chats() { return L.allChats; },
  get toolkit() { return L.toolkit; },
  get projects() { return L.projects; },
  get project() { return L.projects; },
  get chat() { return L.chats; },
  get workspace() { return L.workspace; },
  get tasks() { return L.tasks; },
  get git() { return L.reviewGit; },
  get agents() { return L.agents; },
  get usage() { return L.usage; },
  get settings() { return L.settings; },
  get activity() { return L.activityLog; },
  get about() { return L.about; },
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
