import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// الخطوط محلية (بدون إنترنت وبدون Google Fonts): الأوزان المستخدمة فقط
import "@fontsource/ibm-plex-sans-arabic/arabic-400.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-500.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-600.css";
import "@fontsource/ibm-plex-sans-arabic/latin-400.css";
import "@fontsource/ibm-plex-sans-arabic/latin-500.css";
import "@fontsource/ibm-plex-sans-arabic/latin-600.css";
// الواجهة الإنجليزية: IBM Plex Sans (محلي مثل الباقي؛ المتصفح ما ينزّله إلا لو انستخدم)
import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-500.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/ibm-plex-sans/latin-700.css";
// SeeWork: خط الكود Red Hat Mono (المتصفح ما ينزّله إلا لو انستخدم).
// ما نضيف وزن 700 لـ IBM Plex: يغيّر رسم الخط العريض في تخطيط الجوال (اللي يستخدم 600 مكبّر الحين)
import "@fontsource/red-hat-mono/latin-400.css";
import "@fontsource/red-hat-mono/latin-500.css";
import "@fontsource/space-grotesk/latin-500.css";
import "@fontsource/space-grotesk/latin-600.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
// ARTK2: Readex Pro، وARTK4: Alexandria. المتصفح ينزّل الخط لما ينطلب بس، فباقي التصاميم ما تتأثر
import "@fontsource/readex-pro/arabic-400.css";
import "@fontsource/readex-pro/arabic-500.css";
import "@fontsource/readex-pro/arabic-600.css";
import "@fontsource/readex-pro/latin-400.css";
import "@fontsource/readex-pro/latin-500.css";
import "@fontsource/readex-pro/latin-600.css";
import "@fontsource/alexandria/arabic-400.css";
import "@fontsource/alexandria/arabic-500.css";
import "@fontsource/alexandria/arabic-600.css";
import "@fontsource/alexandria/latin-400.css";
import "@fontsource/alexandria/latin-500.css";
import "@fontsource/alexandria/latin-600.css";
import { App } from "./App";
import { isRemoteMode, pairedDeviceId } from "./deviceAuth";
import { PairPage, UnpairedScreen } from "./RemotePair";
import { installGlobalErrorHandlers } from "./clientLog";
import { ErrorBoundary } from "./ErrorBoundary";
import { initTheme } from "./theme";
import { initSkin } from "./skin";
import { initGlass } from "./seework/glass";
import { initDesign } from "./seework/design";
import { initLocale } from "./locale";
import { registerServiceWorker } from "./pwa";
import "./styles.css";
import "./browser.css";
import "./skin-v2.css";
// قواعد المكوّنات المشتركة (النوافذ والبطاقات وتخطيط الجوال)، وSeeWork بعدها يغيّر المتغيّرات
import "./skin-seework.css";
import "./commandComposer.css";
// الجوال آخر شي: كل قواعده تحت max-width: 760px، فسطح المكتب ما يتأثر
import "./mobile.css";
import "./remote.css";

// أخطاء النافذة غير المعالجة تُرسل للخادم ليسجّلها بالمصدر ui
installGlobalErrorHandlers();
initLocale();
initTheme();
initSkin();
initDesign();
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
  // معاينة نظام التصميم: وضع التطوير بس، وما تدخل في بناء الإنتاج (test/dev-tools.test.ts)
  if (import.meta.env.DEV && location.pathname === "/__design") {
    const { DesignPreview } = await import("./DesignPreview");
    return render(<DesignPreview />);
  }
  if (isRemoteMode()) {
    if (location.pathname === "/pair") return render(<PairPage />);
    if (!(await pairedDeviceId())) return render(<UnpairedScreen />);
  }
  render(<App />);
}
void start();
