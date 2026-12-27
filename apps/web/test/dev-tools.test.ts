import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { installDevConnectionTools } from "../src/devConnection";

const require = createRequire(import.meta.url);
const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("أدوات تجربة إعادة الاتصال (وضع التطوير)", () => {
  it("dropConnection يقطع، وoffline يمنع إعادة الاتصال للمدة ثم يقطع، والتنظيف يشيلهم", () => {
    const calls: string[] = [];
    const target: { __seework?: Record<string, unknown> } = { __seework: { other: 1 } };
    const remove = installDevConnectionTools(target as never, { drop: () => calls.push("drop"), block: (ms) => calls.push(`block:${ms}`) });
    const tools = target.__seework as unknown as { dropConnection(): string; offline(s: number): string; other: number };
    tools.dropConnection();
    tools.offline(5);
    expect(calls).toEqual(["drop", "block:5000", "drop"]);
    for (const bad of [0, -1, Number.NaN, Infinity, "5" as unknown as number]) expect(() => tools.offline(bad)).toThrow(TypeError);
    expect(tools.other).toBe(1);
    remove();
    expect(target.__seework).toEqual({ other: 1 });
  });

  it("ما تنعرض في build الإنتاج", async () => {
    const outDir = mkdtempSync(path.join(os.tmpdir(), "seework-web-prod-"));
    try {
      // عملية منفصلة بـ NODE_ENV=production مثل «pnpm build» (vitest يحط NODE_ENV=test فيطلع build تطوير)
      const viteBin = path.join(path.dirname(require.resolve("vite/package.json", { paths: [webRoot] })), "bin", "vite.js");
      execFileSync(process.execPath, [viteBin, "build", "--outDir", outDir, "--emptyOutDir", "--logLevel", "error"], { cwd: webRoot, env: { ...process.env, NODE_ENV: "production" }, stdio: "pipe" });
      // sw.js (الـ service worker) فيه قائمة المسارات اللي ما تنكاش (منها /__seework)، فينفحص لحاله تحت
      const files = readdirSync(outDir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && /\.(js|html)$/.test(f.name) && f.name !== "sw.js");
      const code = files.map((f) => readFileSync(path.join(f.parentPath, f.name), "utf8")).join("\n");
      // البناء فعلاً فيه كود الاتصال
      expect(code).toContain("resume");
      // نسخة إنتاج فعلاً (React بدون تحذيرات التطوير)
      expect(code).not.toContain("Each child in a list should have a unique");
      // «/__seework/token» مسار التوكن الموجود؛ الأداة نفسها (window.__seework) ما تنعرض
      expect(code.replaceAll("/__seework/token", "")).not.toContain("__seework");
      for (const needle of ["dropConnection", "offline(seconds)", "انقطع الاتصال فجأة"]) expect(code).not.toContain(needle);
      // معاينة نظام التصميم (/__design) للتطوير بس
      for (const needle of ["seework-design-preview", "/__design", "dp-swatch"]) expect(code).not.toContain(needle);
      // الخطوط داخل التطبيق: ولا رابط لخوادم خطوط أو CDN في أي ملف من البناء
      const assets = readdirSync(outDir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && /\.(js|html|css)$/.test(f.name));
      const all = assets.map((f) => readFileSync(path.join(f.parentPath, f.name), "utf8")).join("\n");
      for (const host of ["fonts.googleapis.com", "fonts.gstatic.com", "cdn.tailwindcss.com", "cdn.jsdelivr.net", "unpkg.com"]) expect(all).not.toContain(host);
      expect(readdirSync(outDir, { recursive: true }).some((f) => /red-hat-mono.*\.woff2$/.test(String(f)))).toBe(true);
      // الـ service worker ينبني مع الإنتاج: يكاش واجهة التطبيق بس، بإصدار، وما فيه أدوات التطوير
      const sw = readFileSync(path.join(outDir, "sw.js"), "utf8");
      expect(sw).toMatch(/\d+\.\d+\.\d+(?:-(?:beta|rc)\.\d+)?-[0-9a-f]{10}/);
      expect(sw).toContain('"/index.html"');
      expect(sw).toContain('"/manifest.webmanifest"');
      // مسار الـ API الوحيد فيه: طلب زر الإشعار (POST، ما ينكاش)
      expect(sw.replace('"/api/push-action"', "")).not.toContain('"/api');
      expect(sw).not.toContain("dropConnection");
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 180_000);
});
