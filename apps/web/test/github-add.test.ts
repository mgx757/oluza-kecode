import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { validateRepoUrl } from "@seework/shared";
import { EngineIcon } from "../src/icons";
import { repoUrl } from "../src/seework/GithubAdd";

vi.stubGlobal("document", { documentElement: { lang: "ar", dir: "rtl", dataset: {} } });

describe("ربط GitHub من صفحة المشاريع", () => {
  it.each([
    ["github.com/owner/repo", "https://github.com/owner/repo"],
    ["http://www.github.com/owner/repo.js/", "https://github.com/owner/repo.js"],
    [" https://github.com/owner/repo/tree/main/src?tab=x ", "https://github.com/owner/repo"],
    ["https://github.com/owner/repo.git", "https://github.com/owner/repo.git"],
    ["git@github.com:owner/repo.git", "git@github.com:owner/repo.git"],
    ["https://gitlab.com/group/sub/repo", "https://gitlab.com/group/sub/repo"],
  ])("%s", (given, want) => {
    expect(repoUrl(given)).toBe(want);
    expect(validateRepoUrl(want).ok).toBe(true);
  });

  it("روابط ثانية ما تتحوّل لـ GitHub", () => {
    for (const bad of ["file:///github.com/a/b", "https://evil.com/github.com/a/b"]) expect(repoUrl(bad)).toBe(bad);
  });
});

it("لكل محرّك شعاره، مو أيقونة الطرفية", () => {
  const icon = (engine: string) => renderToStaticMarkup(createElement(EngineIcon, { engine }));
  for (const engine of ["claude-code", "codex", "opencode", "cursor", "gemini", "grok", "antigravity"]) expect(icon(engine)).not.toContain("<svg");
  expect(icon("custom")).toContain("<svg");
});
