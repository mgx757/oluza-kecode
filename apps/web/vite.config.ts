import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { SECURITY_HEADERS } from "@kecode/shared";
import { kecodeDevToken } from "./dev-token";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

// منفذ ثابت يسهّل ربطه لاحقاً بنافذة Electron في وضع التطوير
export default defineConfig({
  plugins: [react(), kecodeDevToken()],
  define: { __APP_VERSION__: JSON.stringify(version) },
  // لا نضمّن الخطوط والصور كـ data: URI، فالنسخة المغلّفة بـ Electron ستكون بسياسة CSP صارمة
  build: { assetsInlineLimit: 0 },
  // frame-ancestors: لا أحد يضمّن الواجهة المحلية غير OLUZA Shell (نفس الترويسة في dev وpreview)
  server: { port: Number(process.env.KECODE_WEB_PORT ?? 5317), strictPort: true, host: "127.0.0.1", headers: SECURITY_HEADERS },
  preview: { headers: SECURITY_HEADERS },
  clearScreen: false,
});
