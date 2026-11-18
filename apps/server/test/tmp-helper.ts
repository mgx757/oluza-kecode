import { rm } from "node:fs/promises";

/**
 * حذف مجلد مؤقت بعد الاختبار. ويندوز يرمي EPERM/EBUSY لو git أو مراقب ملفات ما زال ماسك المجلد لحظات،
 * فنعيد المحاولة. لازم الاختبار يقفل الخوادم والجلسات والعمليات (await stop/close) قبل ما يستدعيه.
 */
export const removeDir = (dir: string | undefined | null) =>
  dir ? rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) : Promise.resolve();

export async function removeDirs(dirs: Iterable<string | undefined | null>) {
  for (const d of dirs) await removeDir(d);
}
