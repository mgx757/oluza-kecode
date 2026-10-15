import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { installGlobalErrorHandlers } from "./clientLog";
import { ErrorBoundary } from "./ErrorBoundary";
import "./styles.css";

// أخطاء النافذة غير المعالجة تُرسل للخادم ليسجّلها بالمصدر ui
installGlobalErrorHandlers();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
