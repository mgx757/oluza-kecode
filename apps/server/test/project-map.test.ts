import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseToolArgs } from "../src/delegation.js";
import { briefMap, projectFacts, projectFiles } from "../src/projectMap.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5 }); });
const folder = () => { const d = mkdtempSync(path.join(tmpdir(), "seework-map-")); dirs.push(d); return d; };
const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, stdio: "ignore" });

function repo() {
  const cwd = folder();
  const put = (f: string, t: string) => { mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true }); writeFileSync(path.join(cwd, f), t); };
  g(cwd, "init", "-q");
  put("package.json", JSON.stringify({ name: "root", scripts: { test: "vitest run", dev: "TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789 vite" } }));
  put("apps/web/package.json", JSON.stringify({ name: "@x/web", main: "./start.js" }));
  put("apps/web/start.js", "1");
  put("apps/web/src/main.tsx", "1");
  put("apps/bad/package.json", "{ broken");
  put("tsconfig.json", "{}");
  put("CLAUDE.md", "x");
  put(".gitignore", "dist\n");
  put("dist/main.py", "x");
  g(cwd, "add", "-A"); g(cwd, "commit", "-qm", "1");
  put("apps/web/src/main.tsx", "2");
  g(cwd, "commit", "-qam", "2");
  return cwd;
}

describe("خريطة المشروع", () => {
  it("التقنيات والحزم والأوامر ونقاط البداية والأكثر تغيّراً، بدون أسرار ولا المتجاهَل", async () => {
    const cwd = repo();
    const facts = await projectFacts(cwd, await projectFiles(cwd));
    expect(facts).toContain("Stack: TypeScript, Node.js");
    expect(facts).toContain("- apps/bad\n- apps/web (@x/web)");
    expect(facts).toContain("- test: vitest run");
    expect(facts).toContain("Likely entry points:\n- apps/web/start.js\n- apps/web/src/main.tsx");
    expect(facts).toContain("Project instructions: CLAUDE.md");
    expect(facts).toContain("- apps/web/src/main.tsx (2)");
    expect(facts).not.toContain("ghp_");
    expect(facts).not.toContain("dist");
  }, 30_000);

  it("المختصرة لها حد، ومجلد بدون git يرجع null", async () => {
    const cwd = repo();
    expect(await briefMap(cwd)).toMatch(/Stack:[\s\S]*\n\n\. \(\d+ files\)\napps\//);
    expect((await briefMap(cwd, 200))!.length).toBeLessThanOrEqual(260);
    expect(await briefMap(folder())).toBeNull();
  }, 30_000);
});

describe("شروط التفويض", () => {
  it("تنضاف لنص المهمة، فيشوفها المستخدم قبل ما يوافق", () => {
    expect(parseToolArgs({ engine: "codex", task: "أصلح السلة", done_when: ["الاختبارات\nتنجح", " "] }).task).toBe("أصلح السلة\n\nDone when:\n- الاختبارات تنجح");
    expect(parseToolArgs({ engine: "codex", task: "x" }).task).toBe("x");
    for (const done_when of ["نص", [1], Array(11).fill("a")]) expect(() => parseToolArgs({ engine: "codex", task: "x", done_when })).toThrow(/done_when/);
  });
});
