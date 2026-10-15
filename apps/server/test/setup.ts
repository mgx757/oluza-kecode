import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// كل ملف اختبار له مجلد بيانات مستقل: الجلسات المحفوظة في ملف ما تظهر في خادم ملف ثاني يشتغل بالتوازي
process.env.KECODE_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), "kecode-test-"));
