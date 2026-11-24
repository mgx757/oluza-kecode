import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineConfig } from "vitest/config";
import { GIT_TEST_TIMEOUT } from "./test/timeouts";

/**
 * ملفات تشغّل git فعلياً (init/commit/worktree/merge/لقطات). على ويندوز كل عملية git تأخذ مئات الملّي ثانية
 * وتتباطأ أضعافاً لما ملفين يشتغلون بنفس الوقت، فكانت تتجاوز المهلة عشوائياً. تشتغل بالتسلسل في مشروع «git»
 * بعد ما يخلص مشروع «unit» (الباقي) بالتوازي. أي ملف جديد يشغّل git ينضاف هنا.
 */
export const GIT_TEST_FILES = [
  "brain",
  "brain-ws",
  "fs-api",
  "fs-ws",
  "github-ws",
  "managed-git",
  "merge",
  "merge-ws",
  "overview-ws",
  "projects-ws",
  "pull-request",
  "review-ws",
  "schedule-ws",
  "session-commands",
  "tasks-ws",
  "terminal",
  "workspace",
  "workspace-extras",
].map((n) => `test/${n}.test.ts`);

// الاختبارات لا تكتب في مجلد بيانات المستخدم الحقيقي ولا تطبع سجلات في الطرفية
export default defineConfig({
  test: {
    env: {
      SEEWORK_DATA_DIR: mkdtempSync(path.join(os.tmpdir(), "seework-test-")),
      SEEWORK_LOG_CONSOLE: "0",
    },
    setupFiles: ["test/setup.ts"],
    projects: [
      {
        extends: true,
        test: { name: "unit", include: ["test/**/*.test.ts"], exclude: GIT_TEST_FILES, sequence: { groupOrder: 0 } },
      },
      {
        extends: true,
        test: {
          name: "git",
          include: GIT_TEST_FILES,
          testTimeout: GIT_TEST_TIMEOUT,
          hookTimeout: GIT_TEST_TIMEOUT,
          // بعد مشروع unit، وملف واحد في كل مرة
          sequence: { groupOrder: 1 },
          poolOptions: { forks: { singleFork: true }, threads: { singleThread: true } },
        },
      },
    ],
  },
});
