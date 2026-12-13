import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { parseExtraParentOrigin, securityHeaders } from "@kecode/shared";
import { kecodeDevToken } from "./dev-token";
import { pwaPlugin } from "./pwa-plugin";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

// أصل أب إضافي للتطوير فقط (يضيفه OLUZA Shell في نسخة debug)؛ القيمة غير الصحيحة تُتجاهل
const extraParent = parseExtraParentOrigin(process.env.KECODE_EXTRA_PARENT_ORIGIN);
const headers = securityHeaders(extraParent);

// منفذ ثابت يسهّل ربطه لاحقاً بنافذة Electron في وضع التطوير
export default defineConfig({
  plugins: [react(), kecodeDevToken(), pwaPlugin(version)],
  define: { __APP_VERSION__: JSON.stringify(version), __EXTRA_PARENT_ORIGIN__: JSON.stringify(extraParent) },
  // لا نضمّن الخطوط والصور كـ data: URI، فالنسخة المغلّفة بـ Electron ستكون بسياسة CSP صارمة
  build: { assetsInlineLimit: 0 },
  // frame-ancestors: لا أحد يضمّن الواجهة المحلية غير OLUZA Shell (نفس الترويسة في dev وpreview)
  server: { port: Number(process.env.KECODE_WEB_PORT ?? 5317), strictPort: true, host: "127.0.0.1", headers },
  preview: { headers },
  clearScreen: false,
});
