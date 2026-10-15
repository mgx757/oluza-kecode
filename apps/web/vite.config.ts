import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// منفذ ثابت يسهّل ربطه لاحقاً بنافذة Electron في وضع التطوير
export default defineConfig({
  plugins: [react()],
  server: { port: 5317, strictPort: true, host: "127.0.0.1" },
  clearScreen: false,
});
