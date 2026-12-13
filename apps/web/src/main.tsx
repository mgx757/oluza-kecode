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
import { isRemoteMode, pairedDeviceId } from "./deviceAuth";
import { PairPage, UnpairedScreen } from "./RemotePair";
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
import "./remote.css";

// أخطاء النافذة غير المعالجة تُرسل للخادم ليسجّلها بالمصدر ui
installGlobalErrorHandlers();
initLocale();
initTheme();
initSkin();
initGlass();
// الإنتاج بس، ومو داخل Electron ولا iframe (pwa.ts)
registerServiceWorker();

const render = (node: React.ReactNode) =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <ErrorBoundary>{node}</ErrorBoundary>
    </StrictMode>,
  );

// الجوال (المستمع البعيد): صفحة الربط، أو شاشة «مو مربوط» لو ما عنده مفتاح، وإلا التطبيق
async function start() {
  if (isRemoteMode()) {
    if (location.pathname === "/pair") return render(<PairPage />);
    if (!(await pairedDeviceId())) return render(<UnpairedScreen />);
  }
  render(<App />);
}
void start();
