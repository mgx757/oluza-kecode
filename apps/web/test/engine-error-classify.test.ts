import { classifyEngineError } from "@seework/shared";
import { describe, expect, it } from "vitest";
import { engineErrorText } from "../src/EngineErrorMessage";

describe("Claude subscription access disabled by org", () => {
  it("classifies the SDK error code and message separately from file permissions", () => {
    expect(classifyEngineError("", "oauth_org_not_allowed")).toBe("subscription_access_disabled");
    expect(classifyEngineError("Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access"))
      .toBe("subscription_access_disabled");
    expect(classifyEngineError("EPERM: operation not permitted")).toBe("insufficient_permissions");
    expect(engineErrorText("subscription_access_disabled")).toMatch(/\/login|API/);
  });
});
