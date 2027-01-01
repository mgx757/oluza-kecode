import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setDefaultKeyStore, setDefaultSettingsResolver } from "../src/claudeAuth.js";
import { setMcpSecretStore } from "../src/mcpServers.js";
import { setOpenCodeKeyStore } from "../src/openCodeKey.js";
import { setProviderBackends } from "../src/providers.js";
import { setCodexKeyStore } from "../src/codexAuth.js";
import { setProjectSecretStore } from "../src/projectSecrets.js";
import { setDefaultSharedClaudeDir } from "../src/claudeConfig.js";
import { setReapOnExit } from "../src/procs.js";
import { setAdvisoryFetch } from "../src/npmAdvisories.js";
import { setDefaultEngineCli } from "../src/engineLogin.js";

// منظّف الأبناء اليتامى بعد خروج عملية محرّك يقرأ جدول عمليات ويندوز بـ PowerShell (ثانية لحاله، وفوق 10 ثواني والاختبارات متوازية)،
// وSession.close ينتظره: كان يطلّع مهلات في اختبارات المحرّكات الوهمية (handoff-switch، acp) اللي ما لها أبناء أصلاً.
// مطفّي لكل الاختبارات، ومختبر بالحقيقي في procs-orphans.test اللي يشغّله لنفسه
setReapOnExit(false);

// فحص ثغرات الحزم ما يطلع للشبكة في الاختبارات
setAdvisoryFetch(async () => ({}));

// كل ملف اختبار له مجلد بيانات مستقل: الجلسات المحفوظة في ملف ما تظهر في خادم ملف ثاني يشتغل بالتوازي
process.env.SEEWORK_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), "seework-test-"));

// الاختبارات ما تلمس مخزن كلمات المرور الحقيقي أبداً: مخزن في الذاكرة فيه مفتاح وهمي بصيغة صحيحة،
// فلو اختبار حوّل لطريقة المفتاح تبقى الجلسة جاهزة (اختبارات المفتاح نفسها تمرّر مخزنها)
const mcpSecrets = new Map<string, string>();
setMcpSecretStore((name) => ({ get: () => mcpSecrets.get(name) ?? null, set: (v) => void mcpSecrets.set(name, v), delete: () => void mcpSecrets.delete(name) }));
let goKey: string | null = null;
setOpenCodeKeyStore({ get: () => goKey, set: (v) => void (goKey = v), delete: () => void (goKey = null) });
// مزوّدو النماذج: لا مخزن حقيقي ولا شبكة (ولا الخوادم المحلية الشغّالة على جهاز المطوّر)
const providerKeys = new Map<string, string>();
setProviderBackends({
  store: (id) => ({ get: () => providerKeys.get(id) ?? null, set: (v) => void providerKeys.set(id, v), delete: () => void providerKeys.delete(id) }),
  fetch: async () => {
    throw new TypeError("no network in tests");
  },
});
const projectSecrets = new Map<string, string>();
setProjectSecretStore((scope, name) => {
  const id = `${scope}:${name}`;
  return { get: () => projectSecrets.get(id) ?? null, set: (v) => void projectSecrets.set(id, v), delete: () => void projectSecrets.delete(id) };
});
let openAiKey: string | null = null;
setCodexKeyStore({ get: () => openAiKey, set: (v) => void (openAiKey = v), delete: () => void (openAiKey = null) });
setDefaultKeyStore(() => {
  let value: string | null = "sk-ant-test-" + "0".repeat(40);
  return {
    get: () => value,
    set: (v) => void (value = v),
    delete: () => void (value = null),
  };
});

// ولا تنسخ سكلز المستخدم وجلساته من ~/.claude الحقيقي: مجلد فاضي
setDefaultSharedClaudeDir(mkdtempSync(path.join(os.tmpdir(), "seework-shared-claude-")));

// ولا تقرأ إعدادات Claude الحقيقية على الجهاز (فحص عنوان API): بدون أي طبقة إعدادات
setDefaultSettingsResolver(async () => []);

// ولا تشغّل Claude أو Codex الحقيقيين (حالة تسجيل الدخول وقت بدء الخادم): أمر وهمي يقول «غير مسجّل»
setDefaultEngineCli(() => spawn(process.execPath, ["-e", "process.stdout.write(JSON.stringify({ loggedIn: false }))"]));
