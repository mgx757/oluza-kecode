/** آخر جزء من المخرجات يكفي للأخطاء المعروفة */
export const PROBLEM_OUTPUT_CHARS = 8_000;

/** نص من رد أداة بأي شكل (نص، أو قائمة أجزاء، أو كائن فيه output/content/message)، آخر جزء منه */
export function outputText(value: unknown, depth = 0): string {
  if (typeof value === "string") return value.slice(-PROBLEM_OUTPUT_CHARS);
  if (!value || typeof value !== "object" || depth > 4) return "";
  if (Array.isArray(value)) return value.slice(-50).map((v) => outputText(v, depth + 1)).filter(Boolean).join("\n").slice(-PROBLEM_OUTPUT_CHARS);
  const o = value as Record<string, unknown>;
  return ["text", "output", "content", "message", "error"].map((k) => outputText(o[k], depth + 1)).filter(Boolean).join("\n").slice(-PROBLEM_OUTPUT_CHARS);
}
