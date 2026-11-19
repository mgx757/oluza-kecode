import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// نفس خطوط التطبيق المحلية، ومعها أوزان المرجع الأثقل (الشعار 800، الأسماء 700)
import "@fontsource/ibm-plex-sans-arabic/arabic-400.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-500.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-600.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-700.css";
import "@fontsource/ibm-plex-sans-arabic/latin-400.css";
import "@fontsource/ibm-plex-sans-arabic/latin-500.css";
import "@fontsource/ibm-plex-sans-arabic/latin-600.css";
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-700.css";
import "@fontsource/inter/latin-800.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import { App } from "../src/App";
import { installGlobalErrorHandlers } from "../src/clientLog";
import { ErrorBoundary } from "../src/ErrorBoundary";
import { initTheme } from "../src/theme";
import "../src/tokens.css";
import "../src/styles.css";
import "../src/shell.css";
import "./vertix.css";
import { VertixShell } from "./VertixShell";

// تجربة فقط: نفس التطبيق بهيكل Vertix (lab/vertix.html). index.html لم يتغيّر
installGlobalErrorHandlers();
initTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App layout="vertix" shell={VertixShell} />
    </ErrorBoundary>
  </StrictMode>,
);
