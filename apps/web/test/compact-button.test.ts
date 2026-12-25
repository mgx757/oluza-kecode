import { describe, expect, it } from "vitest";
import { canCompact } from "../src/commands";

describe("زر ضغط السياق", () => {
  it("Claude وCodex دائماً، والباقي لو أعلن الأمر", () => {
    expect(canCompact("claude-code")).toBe(true);
    expect(canCompact("codex")).toBe(true);
    expect(canCompact("opencode")).toBe(false);
    expect(canCompact("opencode", [{ name: "compact", description: "" }])).toBe(true);
  });
});
