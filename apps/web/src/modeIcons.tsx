/** أيقونتا وضع العمل في مربع الكتابة: ورقة بقائمة خطوات للتخطيط، وقلم على صفحة للتعديل */
const line = { width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

export const PlanModeIcon = () => (
  <svg {...line}>
    <path d="M9 4.5H7A2.5 2.5 0 0 0 4.5 7v11A2.5 2.5 0 0 0 7 20.5h10a2.5 2.5 0 0 0 2.5-2.5V7A2.5 2.5 0 0 0 17 4.5h-2" />
    <rect x="9" y="2.75" width="6" height="3.5" rx="1.2" />
    <path d="m7.9 11.2 1.1 1.1 2-2.2M13.6 11.3h2.7M7.9 15.9l1.1 1.1 2-2.2M13.6 16h2.7" />
  </svg>
);

export const EditModeIcon = () => (
  <svg {...line}>
    <path d="M11.5 4.5H7A2.5 2.5 0 0 0 4.5 7v10A2.5 2.5 0 0 0 7 19.5h10a2.5 2.5 0 0 0 2.5-2.5v-4.5" />
    <path d="M17.7 3.9a1.7 1.7 0 0 1 2.4 2.4l-7.3 7.3-3.2.8.8-3.2z" />
  </svg>
);
