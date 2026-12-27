import { isMerged, type SessionInfo } from "@seework/shared";
import { activeWorktree, isBusy } from "../sessionUi";

/**
 * اقتراح أفضل محاولة في شاشة المقارنة. قواعد بسيطة يشوف المستخدم سببها، مو تقييم لجودة الكود:
 * نجاح الفحوص شرط، وبعده ما نفضّل محاولة حذفت اختبارات، ثم التعديل الأصغر بفرق واضح، ثم الأرخص لو كل التكاليف معروفة.
 * لو المحاولات متقاربة نقول كذا وما نختار.
 */
export type AttemptFile = { path: string; status: string; added: number; removed: number; plain: boolean };

export type BestAttempt =
  | { kind: "pick"; id: string; passed: number; onlyPassed: boolean; keptTests: boolean; smallest: boolean; cheapest: boolean; lines: number | null }
  | { kind: "close"; ids: string[] }
  | { kind: "none"; why: "not-checked" | "all-failed" };

const TEST_FILE = /(^|[\\/])(tests?|__tests__|specs?)[\\/]|[._-](test|spec)\.[a-z]+$/i;
const deletedTests = (files: readonly AttemptFile[]) => files.some((f) => f.status === "deleted" && TEST_FILE.test(f.path));
/** فرق أقل من كذا ما نعتبره سبب للتفضيل */
const CLEAR = 0.8;

/** null = لسا بدري: محاولة تشتغل، أو التغييرات ما وصلت، أو وحدة اندمجت */
export function bestAttempt(attempts: readonly SessionInfo[], files: Record<string, readonly AttemptFile[] | undefined>): BestAttempt | null {
  if (attempts.length < 2 || attempts.some((s) => isMerged(s.workspace))) return null;
  if (attempts.some((s) => isBusy(s.status) || s.checks || s.fix || s.workspaceOp)) return null;
  const live = attempts.filter(activeWorktree);
  if (live.length < 2 || live.some((s) => files[s.id] === undefined)) return null;
  const changed = live.filter((s) => s.status !== "error" && files[s.id]!.length > 0);
  const passed = changed.filter((s) => s.lastChecks?.ok);
  if (!passed.length) return { kind: "none", why: changed.some((s) => s.lastChecks) ? "all-failed" : "not-checked" };

  const kept = passed.filter((s) => !deletedTests(files[s.id]!));
  const pool = kept.length ? kept : passed;
  const keptTests = pool.length < passed.length;
  // الملف الثنائي أو الكبير بدون عدد أسطر، فما نقارن الحجم
  const size = (s: SessionInfo) => (files[s.id]!.every((f) => f.plain) ? files[s.id]!.reduce((n, f) => n + f.added + f.removed, 0) : null);
  const pick = (s: SessionInfo, by: { smallest?: boolean; cheapest?: boolean } = {}): BestAttempt => ({
    kind: "pick", id: s.id, passed: passed.length, onlyPassed: passed.length === 1, keptTests, smallest: !!by.smallest, cheapest: !!by.cheapest, lines: size(s),
  });
  if (pool.length === 1) return pick(pool[0]!);

  /** الأقل بفرق واضح عن اللي بعده، أو null */
  const clearlyLowest = (value: (s: SessionInfo) => number | null | undefined): SessionInfo | null => {
    const rows = pool.map((s) => ({ s, v: value(s) }));
    if (rows.some((r) => r.v == null)) return null;
    rows.sort((a, b) => a.v! - b.v!);
    return rows[0]!.v! < rows[1]!.v! * CLEAR ? rows[0]!.s : null;
  };
  const smallest = clearlyLowest(size);
  if (smallest) return pick(smallest, { smallest: true });
  // تكلفة صفر معناها غالباً اشتراك أو نموذج مجاني، فما تنقارن بمحرّك يحسب بالدولار
  const cheapest = clearlyLowest((s) => s.usage.costUsd || null);
  if (cheapest) return pick(cheapest, { cheapest: true });
  return { kind: "close", ids: pool.map((s) => s.id) };
}
