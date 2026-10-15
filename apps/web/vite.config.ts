import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { kecodeDevToken } from "./dev-token";

// منفذ ثابت يسهّل ربطه لاحقاً بنافذة Electron في وضع التطوير
export default defineConfig({
  plugins: [react(), kecodeDevToken()],
  server: { port: 5317, strictPort: true, host: "127.0.0.1" },
  clearScreen: false,
});
