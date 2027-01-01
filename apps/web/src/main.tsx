import "./legacy";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// الخطوط محلية (بدون إنترنت وبدون Google Fonts): الأوزان المستخدمة فقط
import "./fonts.css";
// SeeWork: خط الكود Red Hat Mono (المتصفح ما ينزّله إلا لو انستخدم).
import "@fontsource/red-hat-mono/latin-400.css";
import "@fontsource/red-hat-mono/latin-500.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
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
import { moveSourcesToHuom } from "./modelSources";
import { registerServiceWorker } from "./pwa";
// المقاييس المشتركة (طبقات z-index) قبل كل الأنماط
import "./tokens.css";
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
moveSourcesToHuom();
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
