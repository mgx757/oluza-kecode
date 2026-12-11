import { describe, expect, it } from "vitest";
import { filterLogLines, parseLogsArgs, type LogsOptions } from "../src/logs-cli.js";

const now = new Date("2026-12-12T10:00:00");
const line = (level: string, source: string, msg: string, engine?: string) => JSON.stringify({ ts: "2026-12-11T19:42:31.232Z", level, source, msg, ...(engine ? { engine } : {}) });

describe("pnpm logs", () => {
  it("الوسائط: اليوم افتراضياً، و--day و--yesterday و--warn و--engine و--last", () => {
    expect(parseLogsArgs([], now)).toMatchObject({ day: "2026-12-12", last: 100 });
    expect(parseLogsArgs(["--yesterday", "--warn"], now)).toMatchObject({ day: "2026-12-11", level: "warn" });
    expect(parseLogsArgs(["--day", "2026-12-01", "--engine", "grok", "--last", "5"], now)).toMatchObject({ day: "2026-12-01", engine: "grok", last: 5 });
    expect(parseLogsArgs(["--errors"], now)).toMatchObject({ level: "error" });
  });

  it("وسائط غلط ترجع رسالة واضحة بدل ما ترمي", () => {
    expect(parseLogsArgs(["--day", "12/11"], now)).toHaveProperty("error");
    expect(parseLogsArgs(["--engine", "../x"], now)).toHaveProperty("error");
    expect(parseLogsArgs(["--last", "0"], now)).toHaveProperty("error");
    expect(parseLogsArgs(["--what"], now)).toHaveProperty("error");
  });

  it("--warn يعرض التحذيرات والأخطاء، و--engine يفلتر بالمحرّك أو مصدره", () => {
    const lines = [
      line("info", "check", "نتيجة فحص المحرّك", "codex"),
      line("warn", "check", "نتيجة فحص المحرّك", "grok"),
      line("error", "engine:grok", "فشل Grok Build"),
      line("error", "session", "خطأ من المحوّل", "cursor"),
      "سطر تالف",
    ];
    const base: LogsOptions = { day: "2026-12-11", last: 100 };
    expect(filterLogLines(lines, base)).toHaveLength(5);
    expect(filterLogLines(lines, { ...base, level: "warn" })).toHaveLength(3);
    expect(filterLogLines(lines, { ...base, level: "error" })).toHaveLength(2);
    const grok = filterLogLines(lines, { ...base, engine: "grok" });
    expect(grok).toHaveLength(2);
    expect(grok.every((l) => /grok|Grok/.test(l))).toBe(true);
    expect(filterLogLines(lines, { ...base, last: 1 })).toEqual(["سطر تالف"]);
  });
});
