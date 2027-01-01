import { mkdtempSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { configDefaults, defineConfig } from "vitest/config";
// @ts-expect-error سكربت بدون أنواع
import { warnBrokenNode } from "../../scripts/node-check.cjs";

warnBrokenNode();

// مجلد المؤقت بصيغته الطويلة: على أجهزة GitHub لويندوز TEMP قصير (C:\Users\RUNNER~1\…)، وgit وويندوز يرجّعون المسار الطويل،
// فتفشل مقارنات المسارات في الاختبارات. نضبطه هنا قبل ما تنشأ مجلدات الاختبار، والعمّال يرثونه
if (process.platform === "win32") {
  const long = realpathSync.native(os.tmpdir());
  process.env.TEMP = long;
  process.env.TMP = long;
}

// الاختبارات لا تكتب في مجلد بيانات المستخدم الحقيقي ولا تطبع سجلات في الطرفية
// الاختبارات اللي تشغّل أدوات حقيقية أو node-pty تفشل (مهلة أو AttachConsole failed) على ويندوز لما تتوازى، فتشتغل ملف ورا ملف
const serial = ["codex", "merge-notes", "agent-preview-steps", "session-browser", "agent-browser", "browser-compare", "seework-code-tools", "claude-trust", "claude-hooks", "procs", "opencode", "terminal", "merge-guard", "checks", "delegation", "claude-delegate", "delegate-endpoint", "ws-resume", "ws-backpressure", "ws-dedupe", "remote-access", "claude-auth"].map((n) => `test/${n}.test.ts`);

export default defineConfig({
  test: {
    projects: [
      { extends: true, test: { name: "parallel", maxWorkers: "50%", exclude: [...configDefaults.exclude, ...serial] } },
      { extends: true, test: { name: "serial", include: serial, fileParallelism: false, sequence: { groupOrder: 1 } } },
    ],
    env: {
      SEEWORK_DATA_DIR: mkdtempSync(path.join(os.tmpdir(), "seework-test-")),
      SEEWORK_LOG_CONSOLE: "0",
      // لا تحقق تلقائي من التحديثات (طلبات حقيقية لـ GitHub) في خوادم الاختبار
      SEEWORK_UPDATE_CHECK: "0",
    },
    setupFiles: ["test/setup.ts"],
    // اختبارات git وworktree تأخذ 1-3 ثواني لحالها على ويندوز، وتتضاعف لما تشتغل ملفات الاختبار بالتوازي؛ 5 ثواني الافتراضية تقطّعها عشوائياً
    testTimeout: 20_000,
    // التنظيف بعد الاختبار يقفل عمليات ويحذف مجلدات: على جهاز CI بطيء تجاوز 10 ثواني الافتراضية
    hookTimeout: 20_000,
  },
});
