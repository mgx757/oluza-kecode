import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// الخطوط محلية (بدون إنترنت وبدون Google Fonts): الأوزان المستخدمة فقط
import "@fontsource/ibm-plex-sans-arabic/arabic-400.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-500.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-600.css";
import "@fontsource/ibm-plex-sans-arabic/latin-400.css";
import "@fontsource/ibm-plex-sans-arabic/latin-500.css";
import "@fontsource/ibm-plex-sans-arabic/latin-600.css";
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import "./legacyMigration";
import { App } from "./App";
import { installGlobalErrorHandlers } from "./clientLog";
import { ErrorBoundary } from "./ErrorBoundary";
import { initGlass, initTheme } from "./theme";
import { initAppSettings } from "./appSettings";
import "./appSettings.css";
import { installScrollingFlag } from "./scrollbars";
import "./tokens.css";
import "./styles.css";
import "./shell.css";
import "./overview.css";
import "./skills.css";
import "./shell/shell-vx.css";
import "./parallel.css";
import "./scrollbars.css";
import "./glass.css";

// أخطاء النافذة غير المعالجة تُرسل للخادم ليسجّلها بالمصدر ui
installGlobalErrorHandlers();
initTheme();
installScrollingFlag();
initGlass();
initAppSettings();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
