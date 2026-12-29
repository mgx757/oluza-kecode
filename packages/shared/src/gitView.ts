import type { ChangedFile } from "./session.ts";

/** تبويب Git في صفحة المشروع: قراءة بس، من مجلد المشروع الأصلي (مو نسخ المحادثات) */

export interface GitCommitRow {
  sha: string;
  subject: string;
  author: string;
  /** ملي ثانية */
  at: number;
  /** فروع ووسوم على هذا الـ commit، كما يسميها git */
  refs?: string[];
  /** ما هو في أي فرع بعيد نعرفه */
  unpushed?: true;
}

export interface GitOverview {
  /** null = HEAD منفصل */
  branch: string | null;
  /** الفرع البعيد اللي يتابعه، وكم commit بينهم حسب آخر جلب */
  upstream?: string;
  ahead?: number;
  behind?: number;
  /** ما انحفظ في commit (أول MAX_GIT_FILES)، وعددهم كلهم */
  files: Pick<ChangedFile, "path" | "status">[];
  fileCount: number;
  commits: GitCommitRow[];
  /** فيه أقدم منها */
  more: boolean;
  /** owner/name من رابط origin على GitHub */
  repo?: string;
}

export interface GitPull {
  number: number;
  title: string;
  url: string;
  author: string;
  /** الفرع اللي فيه التغيير، والفرع اللي بيندمج فيه */
  head: string;
  base: string;
  state: "open" | "draft" | "merged" | "closed";
  updatedAt: string;
  checks?: "passed" | "failed" | "pending";
  review?: "approved" | "changes" | "waiting";
  conflicts?: true;
}

export const MAX_GIT_FILES = 300;
/** أسطر السجل في كل صفحة، وأقصى طلبات دمج نجيبها */
export const GIT_PAGE = 30;
