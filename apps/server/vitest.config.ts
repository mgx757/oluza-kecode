import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

// الاختبارات لا تكتب في مجلد بيانات المستخدم الحقيقي ولا تطبع سجلات في الطرفية
// الاختبارات اللي تشغّل أدوات حقيقية أو node-pty تفشل (مهلة أو AttachConsole failed) على ويندوز لما تتوازى، فتشتغل ملف ورا ملف
const serial = ["codex", "claude-trust", "procs", "opencode", "terminal", "merge-guard", "checks", "delegation", "claude-delegate", "delegate-endpoint", "ws-resume", "ws-backpressure", "ws-dedupe", "remote-access"].map((n) => `test/${n}.test.ts`);

export default defineConfig({
  test: {
    projects: [
      { extends: true, test: { name: "parallel", maxWorkers: "50%", exclude: [...configDefaults.exclude, ...serial] } },
      { extends: true, test: { name: "serial", include: serial, fileParallelism: false, sequence: { groupOrder: 1 } } },
    ],
    env: {
      KECODE_DATA_DIR: mkdtempSync(path.join(os.tmpdir(), "kecode-test-")),
      KECODE_LOG_CONSOLE: "0",
      // لا تحقق تلقائي من التحديثات (طلبات حقيقية لـ GitHub) في خوادم الاختبار
      KECODE_UPDATE_CHECK: "0",
    },
    setupFiles: ["test/setup.ts"],
    // اختبارات git وworktree تأخذ 1-3 ثواني لحالها على ويندوز، وتتضاعف لما تشتغل ملفات الاختبار بالتوازي؛ 5 ثواني الافتراضية تقطّعها عشوائياً
    testTimeout: 20_000,
  },
});
