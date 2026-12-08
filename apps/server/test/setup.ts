import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setDefaultKeyStore, setDefaultSettingsResolver } from "../src/claudeAuth.js";
import { setDefaultEngineCli } from "../src/engineLogin.js";

// كل ملف اختبار له مجلد بيانات مستقل: الجلسات المحفوظة في ملف ما تظهر في خادم ملف ثاني يشتغل بالتوازي
process.env.KECODE_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), "kecode-test-"));

// الاختبارات ما تلمس مخزن كلمات المرور الحقيقي أبداً: مخزن في الذاكرة فيه مفتاح وهمي بصيغة صحيحة،
// فلو اختبار حوّل لطريقة المفتاح تبقى الجلسة جاهزة (اختبارات المفتاح نفسها تمرّر مخزنها)
setDefaultKeyStore(() => {
  let value: string | null = "sk-ant-test-" + "0".repeat(40);
  return {
    get: () => value,
    set: (v) => void (value = v),
    delete: () => void (value = null),
  };
});

// ولا تقرأ إعدادات Claude الحقيقية على الجهاز (فحص عنوان API): بدون أي طبقة إعدادات
setDefaultSettingsResolver(async () => []);

// ولا تشغّل Claude أو Codex الحقيقيين (حالة تسجيل الدخول وقت بدء الخادم): أمر وهمي يقول «غير مسجّل»
setDefaultEngineCli(() => spawn(process.execPath, ["-e", "process.stdout.write(JSON.stringify({ loggedIn: false }))"]));
