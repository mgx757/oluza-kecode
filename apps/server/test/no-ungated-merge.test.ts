import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const src = path.join(__dirname, "..", "src");
const files = readdirSync(src).filter((f) => f.endsWith(".ts"));

describe("ما فيه دمج ولا دفع في الخادم إلا من محرّك الدمج وPR (وراء بوابة المراجعة)", () => {
  it("git merge وgit push وgh pr ما تنكتب إلا في merge.ts وpullRequest.ts", () => {
    for (const f of files) {
      if (f === "merge.ts" || f === "pullRequest.ts") continue;
      const text = readFileSync(path.join(src, f), "utf8");
      expect(text, f).not.toMatch(/\[\s*"(merge|push)"/);
      expect(text, f).not.toMatch(/\[\s*"pr"\s*,\s*"create"/);
      expect(text, f).not.toMatch(/\b(mergeWorktree|createPullRequest|removeMergedWorktree)\b/);
    }
  });

  it("محرّك الدمج وPR ما يُستدعيان إلا من review.ts (بعد mergeGate)", () => {
    const callers = (re: RegExp) => files.filter((f) => !["merge.ts", "pullRequest.ts"].includes(f) && re.test(readFileSync(path.join(src, f), "utf8")));
    expect(callers(/\bstartMerge\(|\bcompleteMerge\(/)).toEqual(["review.ts"]);
    expect(callers(/\bopenPullRequest\(/)).toEqual(["review.ts"]);
  });
});
