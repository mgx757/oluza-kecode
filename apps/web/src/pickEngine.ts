import type { Engine, EngineStats, TaskKind } from "@seework/shared";

/**
 * اختيار المحرّك تلقائياً من نتائجه الفعلية. قاعدة بسيطة يشوف المستخدم سببها:
 * نقارن المحرّكات الجاهزة بنسبة نجاح الفحوص من أول مرة، وإلا بنسبة الأدوار اللي خلصت، في نفس نوع المهمة
 * ثم في كل الشغل. لو النتائج قليلة أو متقاربة نبقى على محرّكه المعتاد.
 */
export type AutoPick = {
  engine: Engine;
  /** checks/done = وش قارنّا؛ close = متقاربة مع المعتاد؛ few = النتائج ما تكفي */
  why: "checks" | "done" | "close" | "few";
  /** النوع اللي انقارنت نتائجه؛ بدونه = كل الشغل */
  kind?: TaskKind;
  n?: number;
  of?: number;
};

/** أقل من كذا ما نعتبرها نتيجة */
const MIN = 5;
/** فرق أقل من كذا عن المحرّك المعتاد ما يستاهل نغيّره */
const CLEAR = 0.1;

export type StatsByKind = { engines: readonly EngineStats[]; kinds?: Partial<Record<TaskKind, EngineStats[]>> };

export function pickEngine(stats: StatsByKind | null, kind: TaskKind | null, ready: readonly Engine[], usual: Engine): AutoPick {
  const scopes: Array<{ rows: readonly EngineStats[]; kind?: TaskKind }> = [
    ...(kind && stats?.kinds?.[kind] ? [{ rows: stats.kinds[kind]!, kind }] : []),
    { rows: stats?.engines ?? [] },
  ];
  for (const scope of scopes) {
    for (const why of ["checks", "done"] as const) {
      const rows = scope.rows
        .filter((e) => ready.includes(e.engine))
        .map((e) => (why === "checks" ? { engine: e.engine, n: e.checksPassed, of: e.checks } : { engine: e.engine, n: e.ok, of: e.ok + e.failed }))
        .filter((r) => r.of >= MIN)
        .sort((a, b) => b.n / b.of - a.n / a.of || b.of - a.of);
      if (rows.length < 2) continue;
      const best = rows[0]!;
      const mine = rows.find((r) => r.engine === usual);
      const from = scope.kind ? { kind: scope.kind } : {};
      if (mine && mine !== best && best.n / best.of - mine.n / mine.of < CLEAR) return { ...mine, why: "close", ...from };
      return { ...best, why, ...from };
    }
  }
  return { engine: usual, why: "few" };
}
