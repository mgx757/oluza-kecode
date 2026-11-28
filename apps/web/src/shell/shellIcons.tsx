/* أيقونات مرجع Vertix (design-reference/vertix-dashboard-v14.html، رموز SVG المضمّنة) كما هي: 24×24 وخط 1.6–1.8.
   branch وbrain وpulse ليست في المرجع: مرسومة بنفس الأسلوب (خط 1.8، أطراف مستديرة) لأقسام SeeWork. */
import type { ReactNode } from "react";

const S = { fill: "none", stroke: "currentColor" } as const;

const PATHS = {
  search: (
    <>
      <circle cx="11" cy="11" r="7" {...S} strokeWidth="1.8" />
      <path d="m16.2 16.2 4.3 4.3" {...S} strokeWidth="1.8" strokeLinecap="round" />
    </>
  ),
  bell: (
    <>
      <path d="M6.4 9.4a5.6 5.6 0 0 1 11.2 0v3.1c0 1.1.4 2.1 1.2 2.9l1 1.1H4.2l1-1.1a4.2 4.2 0 0 0 1.2-2.9V9.4Z" {...S} strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M10 20h4" {...S} strokeWidth="1.8" strokeLinecap="round" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" {...S} strokeWidth="1.8" />
      <path d="M12 11v5M12 7.4h.01" {...S} strokeWidth="2" strokeLinecap="round" />
    </>
  ),
  check: <path d="m5 12.5 4.5 4.5L19 7.5" {...S} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />,
  chevron: <path d="m7 10 5 5 5-5" {...S} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="4" {...S} strokeWidth="1.7" />
      <path d="M12 2v2m0 16v2M4.9 4.9l1.5 1.5m11.2 11.2 1.5 1.5M2 12h2m16 0h2M4.9 19.1l1.5-1.5M17.6 6.4l1.5-1.5" {...S} strokeWidth="1.7" strokeLinecap="round" />
    </>
  ),
  moon: <path d="M20.2 15.6A8.4 8.4 0 0 1 8.4 3.8 8.4 8.4 0 1 0 20.2 15.6Z" {...S} strokeWidth="1.7" strokeLinejoin="round" />,
  grid: (
    <>
      <rect x="4" y="4" width="7" height="7" rx="2" {...S} strokeWidth="1.8" />
      <rect x="13" y="4" width="7" height="7" rx="2" {...S} strokeWidth="1.8" />
      <rect x="4" y="13" width="7" height="7" rx="2" {...S} strokeWidth="1.8" />
      <rect x="13" y="13" width="7" height="7" rx="2" {...S} strokeWidth="1.8" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8" r="3.2" {...S} strokeWidth="1.8" />
      <path d="M2.8 20c0-4 2.6-6 6.2-6s6.2 2 6.2 6M17 5.5a3.2 3.2 0 0 1 0 6.2m1 3c2.2.6 3.3 2.3 3.3 5.3" {...S} strokeWidth="1.8" strokeLinecap="round" />
    </>
  ),
  settings: (
    <>
      <path d="m10 2-.7 2.3-2 1.2-2.4-.6-2.3 4 1.8 1.7v2.3l-1.8 1.7 2.3 4 2.4-.6 2 1.2.7 2.3h4l.7-2.3 2-1.2 2.4.6 2.3-4-1.8-1.7v-2.3l1.8-1.7-2.3-4-2.4.6-2-1.2L14 2h-4Z" {...S} strokeWidth="1.6" />
      <circle cx="12" cy="12" r="3" {...S} strokeWidth="1.6" />
    </>
  ),
  logout: <path d="M11 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5M14 8l4 4-4 4M18 12H9" {...S} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />,
  close: <path d="M5 5 19 19M19 5 5 19" {...S} strokeWidth="1.8" strokeLinecap="round" />,
  user: (
    <>
      <circle cx="12" cy="8" r="3.6" {...S} strokeWidth="1.8" />
      <path d="M4.8 20c0-4 3.1-6.3 7.2-6.3s7.2 2.3 7.2 6.3" {...S} strokeWidth="1.8" strokeLinecap="round" />
    </>
  ),
  // مشتقة (ليست في المرجع)
  branch: (
    <>
      <circle cx="6.5" cy="5.5" r="2.3" {...S} strokeWidth="1.8" />
      <circle cx="6.5" cy="18.5" r="2.3" {...S} strokeWidth="1.8" />
      <circle cx="17.5" cy="7.5" r="2.3" {...S} strokeWidth="1.8" />
      <path d="M6.5 7.8v8.4M17.5 9.8c0 4-4.5 3.6-9.4 6.9" {...S} strokeWidth="1.8" strokeLinecap="round" />
    </>
  ),
  brain: (
    <>
      <path d="M9.5 4.2A3 3 0 0 0 5 6.8a3.2 3.2 0 0 0-1.6 5.4A3.3 3.3 0 0 0 6 17.6a3 3 0 0 0 5.5 1.1V5.6a2.6 2.6 0 0 0-2-1.4ZM14.5 4.2A3 3 0 0 1 19 6.8a3.2 3.2 0 0 1 1.6 5.4 3.3 3.3 0 0 1-2.6 5.4 3 3 0 0 1-5.5 1.1" {...S} strokeWidth="1.7" strokeLinejoin="round" />
      <path d="M12.5 5.6a2.6 2.6 0 0 1 2-1.4" {...S} strokeWidth="1.7" strokeLinecap="round" />
    </>
  ),
  skills: (
    <>
      <path d="M5.5 5.5A2.5 2.5 0 0 1 8 3h9.5v14.5H8A2.5 2.5 0 0 0 5.5 20Z" {...S} strokeWidth="1.7" strokeLinejoin="round" />
      <path d="M5.5 20A2.5 2.5 0 0 0 8 22.5h9.5M9.5 8h4.5M9.5 11.5h4.5" {...S} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  pulse: <path d="M3 12h4l2.5-6 5 12 2.5-6h4" {...S} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />,
  // شريط الأوامر: نجمة ✦ وسهم الإرسال (للأعلى حتى ما ينعكس مع RTL)
  spark: <path d="M12 3.5c.6 4.3 2.2 5.9 6.5 6.5-4.3.6-5.9 2.2-6.5 6.5-.6-4.3-2.2-5.9-6.5-6.5 4.3-.6 5.9-2.2 6.5-6.5Z" {...S} strokeWidth="1.7" strokeLinejoin="round" />,
  folder: <path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h3.6l2 2.2h7.4a2 2 0 0 1 2 2v7.8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" {...S} strokeWidth="1.7" strokeLinejoin="round" />,
  code: <path d="m8 7-5 5 5 5M16 7l5 5-5 5" {...S} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />,
  chat: <path d="M4 5.5h16v10.5H9.5L4 20z M8 9.5h8M8 12.5h5" {...S} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />,
  tasks: <path d="M5 4.5h14v15H5z M8.5 12l2.5 2.5 4.5-5" {...S} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />,
  sidePanel: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" {...S} strokeWidth="1.7" />
      <path d="M14.5 4.5v15" {...S} strokeWidth="1.7" />
    </>
  ),
  arrowUp: <path d="M12 19V5M6 11l6-6 6 6" {...S} strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />,
} satisfies Record<string, ReactNode>;

export type VxIconName = keyof typeof PATHS;

/** الحجم من CSS (المرجع: svg 18px)، فلا width/height هنا */
export function VxIcon({ name, className }: { name: VxIconName; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true" focusable="false">
      {PATHS[name]}
    </svg>
  );
}
