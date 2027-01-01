/** اختبارات المتصفح المحفوظة: خطوات على صفحة محلية تنعاد في متصفح نظيف، وفي الآخر نصوص لازم تظهر */

export interface PageTestStep {
  action: "click" | "type" | "select" | "press" | "wait_for" | "hover" | "drag" | "scroll";
  /** نص العنصر الظاهر أو اسمه، أو محدد يبدأ بـ css= */
  target?: string;
  text?: string;
  point?: { x: number; y: number };
}

export interface PageTestResult {
  at: number;
  ok: boolean;
  /** رقم الخطوة اللي وقف عندها (من 0)؛ بعد آخر خطوة = نص ما ظهر */
  step?: number;
  /** سبب الفشل كما رجع من المتصفح */
  error?: string;
  /** أخطاء الصفحة وقت التشغيل. ما تفشّل الاختبار لحالها */
  messages: string[];
  ms: number;
}

export interface PageTest {
  id: string;
  name: string;
  url: string;
  steps: PageTestStep[];
  /** نصوص لازم تظهر بعد آخر خطوة */
  expect: string[];
  mobile?: boolean;
  last?: PageTestResult;
}

/** تسجيل شغّال، أو وقف وينتظر الاسم */
export interface PageTestDraft {
  url: string;
  steps: PageTestStep[];
  on: boolean;
  mobile?: boolean;
  /** أشياء سواها المستخدم وما تنحفظ */
  skipped: ("password" | "drag" | "address")[];
}

export const MAX_PAGE_TESTS = 50;
export const MAX_TEST_STEPS = 60;
export const MAX_TEST_NAME = 100;
export const MAX_TEST_EXPECT = 5;
export const MAX_TEST_TEXT = 300;
