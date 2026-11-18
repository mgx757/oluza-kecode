import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const src = path.join(__dirname, "..", "src");
const files = readdirSync(src).filter((f) => /\.tsx?$/.test(f));
const read = (f: string) => readFileSync(path.join(src, f), "utf8");

describe("ما فيه نقطة دخول تدمج أو تدفع إلا من لوحة المراجعة", () => {
  it("ما في أي إشارة للأوامر القديمة (merge-workspace / create-pr) ولا لنوافذها", () => {
    for (const f of files) {
      const text = read(f);
      expect(text, f).not.toMatch(/merge-workspace|create-pr|MergeDialog|PullRequestDialog/);
    }
  });

  it("أوامر الدمج وPR والحذف بعده ما تنرسل إلا من MergePanel", () => {
    const sends = /type:\s*"(merge-(start|resolve|approve|complete|abort|run-checks)|review-pr|review-cleanup)"/;
    for (const f of files) {
      if (f === "MergePanel.tsx") continue;
      expect(read(f), f).not.toMatch(sends);
    }
    expect(read("MergePanel.tsx")).toMatch(sends);
  });

  it("المحادثة والمحرر والمهام وحذف الجلسة توجّه لصفحة المراجعة", () => {
    expect(read("App.tsx")).toContain('hashFor({ page: "review", session: session.id })');
    expect(read("App.tsx")).toContain('navigate({ page: "review", session: deleteFor.id })');
    expect(read("EditorWorkspace.tsx")).toContain('page: "review"');
    expect(read("Tasks.tsx")).toContain('hashFor({ page: "review", session: r.sessionId })');
  });
});
