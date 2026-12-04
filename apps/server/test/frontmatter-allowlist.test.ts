import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_KEYS, ALLOWLIST_SDK_VERSION, SKILL_KEYS } from "../src/engines/frontmatter-allowlist.js";

const require = createRequire(import.meta.url);

describe("قائمة مفاتيح الـ frontmatter المسموحة", () => {
  // لو فشل هذا: تحدّث الـ SDK. راجع مخططات الـ frontmatter في claude.exe الجديد (مفاتيح جديدة تعطي صلاحيات أو تشغّل أوامر؟)
  // وحدّث القائمة وALLOWLIST_SDK_VERSION في src/engines/frontmatter-allowlist.ts
  it("مستخرجة من نفس إصدار الـ SDK المثبّت", () => {
    const pkg = path.join(path.dirname(require.resolve("@anthropic-ai/claude-agent-sdk")), "package.json");
    const version = (JSON.parse(readFileSync(pkg, "utf8")) as { version: string }).version;
    expect(version, "تغيّر إصدار الـ SDK: راجع القائمة المسموحة").toBe(ALLOWLIST_SDK_VERSION);
  });

  it("ما فيها أي مفتاح يعطي صلاحيات أو يشغّل أوامر", () => {
    for (const k of ["allowed-tools", "hooks", "shell", "mcpServers", "lspServers", "agents", "settings", "monitors", "permissionMode", "initialPrompt", "isolation"]) {
      expect(SKILL_KEYS, k).not.toContain(k);
      expect(AGENT_KEYS, k).not.toContain(k);
    }
  });
});
