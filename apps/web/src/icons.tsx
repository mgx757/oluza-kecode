// أيقونات خطية بسيطة بنفس السماكة، تاخذ لونها من النص. الحجم من size أو من CSS
type IconProps = { size?: number };

const base = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

function icon(paths: React.ReactNode, strokeWidth?: number) {
  return function Icon({ size }: IconProps) {
    return (
      <svg {...base} {...(strokeWidth ? { strokeWidth } : {})} {...(size ? { width: size, height: size } : {})}>
        {paths}
      </svg>
    );
  };
}

export const IconSend = icon(<path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" />, 2.2);

export function IconStop({ size }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...(size ? { width: size, height: size } : {})}>
      <rect x="7" y="7" width="10" height="10" rx="2.2" fill="currentColor" />
    </svg>
  );
}

export const IconPaperclip = icon(<path d="m20.5 11.2-8.3 8.3a5 5 0 0 1-7.1-7.1l8.3-8.3a3.3 3.3 0 0 1 4.7 4.7l-8.3 8.3a1.7 1.7 0 0 1-2.4-2.4l7.6-7.6" />);
export const IconFolder = icon(<path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h3.6l2 2.2h7.4a2 2 0 0 1 2 2v7.8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />);
/** سهم لأسفل (قائمة منسدلة، أو عنصر مفتوح) */
export const IconChevron = icon(<path d="m7 10 5 5 5-5" />, 2.2);
/** سهم لليسار: عنصر مطوي في واجهة RTL (يفتح باتجاه الداخل) */
export const IconChevronStart = icon(<path d="M15 6l-6 6 6 6" />, 2);
export const IconCheck = icon(<path d="m5.5 12.5 4.2 4.2 8.8-9.2" />, 2.4);
export const IconClose = icon(<path d="M7 7l10 10M17 7 7 17" />, 2.2);
export const IconUp = icon(<path d="M12 18V6M7 11l5-5 5 5" />, 2.1);
export const IconDrive = icon(
  <>
    <rect x="3.5" y="6" width="17" height="12" rx="2.2" />
    <path d="M7.5 14.5h.01M11 14.5h5" />
  </>,
);
export const IconSearch = icon(
  <>
    <circle cx="11" cy="11" r="7" />
    <path d="M20 20l-3.5-3.5" />
  </>,
  2,
);
/** زر الأوامر: شرطة مائلة */
export const IconSlash = icon(<path d="M16 4 8 20" />, 2.2);
export const IconPlus = icon(<path d="M12 5v14M5 12h14" />, 2.4);
/** تصفية (قمع) */
export const IconFilter = icon(<path d="M4 5.5h16l-6.2 7.3v5.4l-3.6 1.8v-7.2z" />, 2);
/** إضافة مجلد */
export const IconFolderPlus = icon(
  <>
    <path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h3.6l2 2.2h7.4a2 2 0 0 1 2 2v7.8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
    <path d="M12 11v5M9.5 13.5h5" />
  </>,
);
/** دردشة جديدة: فقاعة وعلامة + */
export const IconChatPlus = icon(
  <>
    <path d="M20 11.5a7.5 7.5 0 0 1-10.9 6.7L4 19.5l1.3-4.6A7.5 7.5 0 1 1 20 11.5z" />
    <path d="M12.5 8.5v6M9.5 11.5h6" />
  </>,
  2,
);
export const IconInfo = icon(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 11v5M12 8h.01" />
  </>,
  2,
);
export const IconSettings = icon(
  <>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
  </>,
  2,
);
/** طي القائمة الجانبية (السهم يشير للداخل) */
export const IconSidebarCollapse = icon(
  <>
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <path d="M15 4v16" />
    <path d="M8 10l2 2-2 2" />
  </>,
  2,
);
/** فتح القائمة الجانبية */
export const IconSidebarExpand = icon(
  <>
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <path d="M15 4v16" />
    <path d="M10 10l-2 2 2 2" />
  </>,
  2,
);
/** لوحة التغييرات (تفتح من جهة النهاية في RTL، أي اليسار) */
export const IconPanel = icon(
  <>
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <path d="M9 4v16" />
  </>,
  2,
);
export const IconFile = icon(
  <>
    <path d="M4 4h10l6 6v10H4z" />
    <path d="M14 4v6h6" />
  </>,
  2,
);
export const IconTerminal = icon(<path d="M4 17l6-5-6-5M12 19h8" />, 2);
export const IconBranch = icon(
  <>
    <circle cx="6" cy="6" r="2" />
    <circle cx="6" cy="18" r="2" />
    <circle cx="18" cy="8" r="2" />
    <path d="M6 8v8M18 10c0 4-6 3-10 6" />
  </>,
  2,
);
export const IconMerge = icon(
  <>
    <circle cx="6" cy="6" r="2" />
    <circle cx="6" cy="18" r="2" />
    <circle cx="18" cy="12" r="2" />
    <path d="M6 8v8M8 6c6 0 8 2 8 6" />
  </>,
  2,
);
/** pull request: فرع يتفرّع ويرجع */
export const IconPullRequest = icon(
  <>
    <circle cx="6" cy="6" r="2" />
    <circle cx="6" cy="18" r="2" />
    <circle cx="18" cy="18" r="2" />
    <path d="M6 8v8M18 16V9a3 3 0 0 0-3-3h-3M14.5 3.5 12 6l2.5 2.5" />
  </>,
  2,
);
/** الاستهلاك: أعمدة */
export const IconUsage = icon(<path d="M5 20V12M12 20V5M19 20v-5" />, 2.4);
/** فحص التحديث: سهم لتحت فوق خط */
export const IconUpdate = icon(<path d="M12 4v11M7 11l5 5 5-5M5 20h14" />, 2);
export const IconMore = icon(
  <>
    <circle cx="12" cy="5.5" r="1.4" fill="currentColor" />
    <circle cx="12" cy="12" r="1.4" fill="currentColor" />
    <circle cx="12" cy="18.5" r="1.4" fill="currentColor" />
  </>,
  2,
);
export const IconTrash = icon(<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />, 2);
export const IconCopy = icon(
  <>
    <rect x="8" y="8" width="12" height="12" rx="2" />
    <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
  </>,
  2,
);
/** رد على رسالة */
export const IconReply = icon(<path d="M9 7 4 12l5 5M4.5 12H14a6 6 0 0 1 6 6v1" />, 2);
export const IconUserPlus = icon(
  <>
    <circle cx="10" cy="8" r="3.4" />
    <path d="M3.5 20c0-4 2.8-6 6.5-6 1.6 0 3 .4 4.1 1.1M18 14v6M15 17h6" />
  </>,
  2,
);
export const IconUsersPlus = icon(
  <>
    <circle cx="8.5" cy="8.5" r="3" />
    <path d="M2.5 19c0-3.6 2.4-5.4 6-5.4 1.5 0 2.8.3 3.8 1M15 5.8a3 3 0 0 1 0 5.4M18 14.5v6M15 17.5h6" />
  </>,
  2,
);
export const IconRetry = icon(
  <>
    <path d="M20 12a8 8 0 1 1-2.3-5.6" />
    <path d="M20 4v5h-5" />
  </>,
  2,
);
export const IconWarn = icon(
  <>
    <path d="M12 3l9 16H3z" />
    <path d="M12 10v4M12 17v.5" />
  </>,
  2,
);

/** هندسة شعار SeeWork (brand/seework-mark.svg): شاشتان بزوايا دائرية، وبؤبؤ أزرق في كل وحدة (عيون "ee") */
const EYE_RECTS = [14, 64] as const;
const PUPIL_X = [42, 92] as const;

/** شعار SeeWork: الإطار من --mark-arrow والبؤبؤ من --oluza، فيتبدّلان مع الوضع تلقائيًا.
 *  بدون label يكون الرمز زخرفيًا (aria-hidden) لأن اسم SeeWork ظاهر جنبه. */
export function SeeWorkMark({ size = 24, label, className }: { size?: number; label?: string; className?: string }) {
  return (
    <svg viewBox="6 6 108 108" width={size} height={size} className={className} {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>
      {EYE_RECTS.map((x) => (
        <rect key={x} x={x} y="39" width="42" height="42" rx="13" fill="none" strokeWidth="9" style={{ stroke: "var(--mark-arrow)" }} />
      ))}
      {PUPIL_X.map((cx) => (
        <circle key={cx} className="seework-dot" cx={cx} cy="60" r="7" style={{ fill: "var(--oluza)" }} />
      ))}
    </svg>
  );
}

/** أيقونة التطبيق (هندسة brand/seework-icon.svg): مربع داكن وألوان ثابتة في الوضعين، فلا تعتمد على متغيّرات الوضع */
export function SeeWorkIcon({ size = 56, label = "SeeWork", className }: { size?: number; label?: string; className?: string }) {
  return (
    <svg viewBox="0 0 120 120" width={size} height={size} className={className} role="img" aria-label={label}>
      <rect width="120" height="120" rx="26" fill="#0B0B0F" />
      <g transform="translate(60 60) scale(0.78) translate(-60 -60)">
        {EYE_RECTS.map((x) => (
          <rect key={x} x={x} y="39" width="42" height="42" rx="13" fill="none" stroke="#FFFFFF" strokeWidth="9" />
        ))}
        {PUPIL_X.map((cx) => (
          <circle key={cx} cx={cx} cy="60" r="7" fill="#168DCD" />
        ))}
      </g>
    </svg>
  );
}

/** أيقونات أقسام SeeWork (مسارات من نظام تصميم KeyCode MVP، 24×24 بخط 1.5) */
const NAV_ICON_PATHS = {
  overview: "M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z",
  projects: "M3 6h6l2 2h10v11H3z",
  workspace: "m8 7-5 5 5 5 M16 7l5 5-5 5 M13.5 5l-3 14",
  chats: "M4 5h16v11H9l-5 4z M8 9.5h8 M8 12.5h5",
  team: "M9 11.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4 M2.8 20c0-4 2.6-6 6.2-6s6.2 2 6.2 6 M17 5.5a3.2 3.2 0 0 1 0 6.2m1 3c2.2.6 3.3 2.3 3.3 5.3",
  tasks: "M5 4h14v16H5z M8.5 12l2.5 2.5 4.5-5",
  review: "M6 7v10m0 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4m0-10a2 2 0 1 0 0-4 2 2 0 0 0 0 4m0 8c1-5 12-2 12-7m0 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4",
  brain: "M6 3h9l4 4v14H6z M9 7h3 M9 11h7 M9 15h7",
  skills: "M5 5a2 2 0 0 1 2-2h11v15H7a2 2 0 0 0-2 2z M5 20a2 2 0 0 0 2 2h11 M9 8h5 M9 11.5h5",
  agents: "M5 8h14v11H5z M12 4v4 M9 13.5v.01 M15 13.5v.01 M9 16.5h6",
  activity: "M3 12h4l3-7 4 14 3-7h4",
  settings: "M4 7h16M4 12h16M4 17h16 M8 5v4m8 1v4m-6 1v4",
  panelLeft: "M3 4h18v16H3z M9 4v16",
  search: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13m5 11.5 5 5",
  chevronDown: "m6 9 6 6 6-6",
  bell: "M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z M10 20.5a2.2 2.2 0 0 0 4 0",
  check: "m5 12.5 4.5 4.5L19 7.5",
  alert: "M12 4 2.8 19.5h18.4z M12 10v4.5 M12 17v.01",
  question: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18 M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7 M12 16.5v.01",
  soon: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18m0-14v5l3 2",
} as const;
export type NavIconName = keyof typeof NAV_ICON_PATHS;

export function NavIcon({ name, size = 16, stroke = 1.5 }: { name: NavIconName; size?: number; stroke?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={NAV_ICON_PATHS[name]} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** تخصيص (منزلقات) */
export const IconSliders = icon(
  <>
    <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
    <circle cx="15" cy="7" r="2" />
    <circle cx="9" cy="17" r="2" />
  </>,
  2,
);
/** رابط */
export const IconLink = icon(
  <>
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
    <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
  </>,
  2,
);

/** تشغيل */
export const IconPlay = icon(<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" />, 2);
/** فتح خارجي */
export const IconExternal = icon(<path d="M14 5h5v5M19 5l-8 8M18 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h4" />, 2);
export const IconPencil = icon(<path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17v3zM14 8l3 3" />, 2);
/** قفل (مهمة بانتظار مهمة أخرى) */
export const IconLock = icon(
  <>
    <rect x="5" y="11" width="14" height="9" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </>,
  2,
);
/** الكود (لوحة الكود في Kecode) */
/** وضع التركيز: زوايا للخارج (دخول)، وللداخل (خروج) */
export const IconFocus = icon(<path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4" />);
export const IconFocusExit = icon(<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />);
export const IconCode = icon(<path d="m8 7-5 5 5 5M16 7l5 5-5 5" />, 2);
/** ✦ إنشاء خطة */
export const IconSparkle = icon(<path d="M12 3.5l1.9 5.6 5.6 1.9-5.6 1.9-1.9 5.6-1.9-5.6-5.6-1.9 5.6-1.9z" />, 1.8);
/** ⏱ الجدولة */
export const IconClock = icon(
  <>
    <circle cx="12" cy="13" r="7.5" />
    <path d="M12 9.5V13l2.5 1.6M10 3h4" />
  </>,
  2,
);
/** تنزيل (سهم لأسفل فوق خط) */
export const IconDownload = icon(<path d="M12 4v11M7 10.5l5 5 5-5M5 19.5h14" />);
/** عرض الفرق جنباً إلى جنب (عمودين) */
export const IconColumns = icon(
  <>
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <path d="M12 4v16" />
  </>,
);
/** عرض الفرق موحّد (أسطر) */
export const IconRows = icon(<path d="M4 6.5h16M4 12h16M4 17.5h10" />);
