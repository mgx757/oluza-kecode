import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// الخطوط محلية (بدون إنترنت وبدون Google Fonts): الأوزان المستخدمة فقط
import "@fontsource/ibm-plex-sans-arabic/arabic-400.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-500.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-600.css";
import "@fontsource/ibm-plex-sans-arabic/latin-400.css";
import "@fontsource/ibm-plex-sans-arabic/latin-500.css";
import "@fontsource/ibm-plex-sans-arabic/latin-600.css";
import "@fontsource/space-grotesk/latin-500.css";
import "@fontsource/space-grotesk/latin-600.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import { App } from "./App";
import { installGlobalErrorHandlers } from "./clientLog";
import { ErrorBoundary } from "./ErrorBoundary";
import { initTheme } from "./theme";
import { initGlass, initSkin } from "./skin";
import { initLocale } from "./locale";
import { registerServiceWorker } from "./pwa";
import "./styles.css";
import "./skin-v2.css";
import "./commandComposer.css";
// الجوال آخر شي: كل قواعده تحت max-width: 760px، فسطح المكتب ما يتأثر
import "./mobile.css";

// أخطاء النافذة غير المعالجة تُرسل للخادم ليسجّلها بالمصدر ui
installGlobalErrorHandlers();
initLocale();
initTheme();
initSkin();
initGlass();
// الإنتاج بس، ومو داخل Electron ولا iframe (pwa.ts)
registerServiceWorker();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
