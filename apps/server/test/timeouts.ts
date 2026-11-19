/**
 * مهلة موحّدة لكل اختبار يشغّل git (init/commit/worktree/merge). ملفات git تشتغل بالتسلسل (مشروع «git» في
 * vitest.config.ts) فما تتنافس على القرص، و30 ثانية تكفي أبطأ اختبار منها على ويندوز بهامش واسع.
 */
export const GIT_TEST_TIMEOUT = 30_000;
