import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transformWithEsbuild, type Plugin } from "vite";

/** ملفات الواجهة اللي تنكاش: كل ما يطلع من البناء (بدون source maps)، وملفات public */
export function shellList(bundleFiles: readonly string[], publicFiles: readonly string[]): string[] {
  const keep = (f: string) => !f.endsWith(".map") && f !== "sw.js" && !f.startsWith(".");
  return [...new Set([...bundleFiles, ...publicFiles].filter(keep).map((f) => "/" + f.replace(/\\/g, "/")))].sort();
}

/**
 * يبني dist/sw.js من src/sw.ts وقت `vite build` بس (ما فيه service worker في وضع التطوير).
 * الإصدار = إصدار التطبيق + بصمة محتوى الملفات: أي تغيير في البناء = كاش جديد وشريط «تحديث متوفر».
 */
export function pwaPlugin(version: string): Plugin {
  const root = fileURLToPath(new URL(".", import.meta.url));
  return {
    name: "seework-pwa",
    apply: "build",
    async generateBundle(_options, bundle) {
      const publicDir = path.join(root, "public");
      const publicFiles = readdirSync(publicDir, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name);
      const shell = shellList(Object.keys(bundle), publicFiles);
      const hash = createHash("sha256");
      for (const name of Object.keys(bundle).sort()) {
        const item = bundle[name]!;
        hash.update(name).update(item.type === "chunk" ? item.code : typeof item.source === "string" ? item.source : Buffer.from(item.source));
      }
      for (const f of publicFiles.sort()) hash.update(f).update(readFileSync(path.join(publicDir, f)));
      const swVersion = `${version}-${hash.digest("hex").slice(0, 10)}`;
      const source = readFileSync(path.join(root, "src", "sw.ts"), "utf8");
      const out = await transformWithEsbuild(source, "sw.ts", {
        loader: "ts",
        format: "iife",
        target: "es2020",
        minify: true,
        define: { __SW_VERSION__: JSON.stringify(swVersion), __SW_SHELL__: JSON.stringify(shell) },
      });
      this.emitFile({ type: "asset", fileName: "sw.js", source: out.code });
    },
  };
}
