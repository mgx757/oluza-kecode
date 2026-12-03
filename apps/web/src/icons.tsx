import claudeLogo from "./assets/engines/claude-spark-clay.svg";
import openaiBlack from "./assets/engines/openai-blossom-black.svg";
import openaiWhite from "./assets/engines/openai-blossom-white.svg";
import cursorLogo from "./assets/engines/cursor.svg";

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
export const IconFolderOpen = icon(<path d="M3 17V6a2 2 0 0 1 2-2h4l3 3h6a2 2 0 0 1 2 2v1m-15 9h13.5a2 2 0 0 0 1.9-1.4l1.3-4.5a2 2 0 0 0-1.9-2.6H9l-2.5 4" />);
export const IconAgent = icon(<path d="M12 8V4H8m-2 4h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2ZM2 14h2m16 0h2m-13-1v2m6-2v2" />);
export const IconChip = icon(<><rect x="5" y="5" width="14" height="14" rx="2" /><rect x="9" y="9" width="6" height="6" rx="1" /><path d="M9 2v3m6-3v3m-6 14v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3" /></>);
export const IconMic = icon(<><rect x="9" y="2" width="6" height="13" rx="3" /><path d="M5 10v2a7 7 0 0 0 14 0v-2m-7 9v3" /></>);
export const IconSun = icon(<><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19m0-14-1.5 1.5m-11 11L5 19" /></>);
export const IconMoon = icon(<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />);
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
export const IconMore = icon(
  <>
    <circle cx="12" cy="5.5" r="1.4" fill="currentColor" />
    <circle cx="12" cy="12" r="1.4" fill="currentColor" />
    <circle cx="12" cy="18.5" r="1.4" fill="currentColor" />
  </>,
  2,
);
export const IconChat = icon(<path d="M5 18.5V7a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H8.5z" />);
export const IconBrain = icon(
  <>
    <path d="M12 6a3 3 0 0 0-5.8-1.1A3.6 3.6 0 0 0 3.5 11a3.8 3.8 0 0 0 2 6.8A3.3 3.3 0 0 0 12 18V6a3 3 0 0 1 5.8-1.1 3.6 3.6 0 0 1 2.7 6.1 3.8 3.8 0 0 1-2 6.8A3.3 3.3 0 0 1 12 18" />
    <path d="M6.2 4.9A3.4 3.4 0 0 0 7 8m10.8-3.1A3.4 3.4 0 0 1 17 8M5.5 17.8a3.3 3.3 0 0 1 2-3.4m11 3.4a3.3 3.3 0 0 0-2-3.4" />
  </>,
  1.75,
);
export const IconFolderPlus = icon(<path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h3.6l2 2.2h7.4a2 2 0 0 1 2 2v7.8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2zM12 11v5M9.5 13.5h5" />);
export const IconTrash = icon(<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />, 2);
export const IconCopy = icon(
  <>
    <rect x="8" y="8" width="12" height="12" rx="2" />
    <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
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

/**
 * شعارات المحرّكات الرسمية كما هي (src/assets/engines/README.md فيه المصدر). لا نعيد تلوينها:
 * الحالة بنقطة صغيرة على الزاوية. شعار OpenAI له نسختان (أبيض للداكن وأسود للفاتح) تتبدّلان بـ CSS حسب data-theme.
 */
export type EngineDot = "run" | "wait" | "err" | null;
export function EngineIcon({ engine, size = 16, dot = null }: { engine: string; size?: number; dot?: EngineDot }) {
  const dim = { width: size, height: size };
  let logo: React.ReactNode;
  if (engine === "claude-code") logo = <img src={claudeLogo} alt="" aria-hidden="true" draggable={false} {...dim} />;
  else if (engine === "codex")
    logo = (
      <>
        <img className="eng-on-dark" src={openaiWhite} alt="" aria-hidden="true" draggable={false} {...dim} />
        <img className="eng-on-light" src={openaiBlack} alt="" aria-hidden="true" draggable={false} {...dim} />
      </>
    );
  else if (engine === "cursor") logo = <span style={{ ...dim, display: "block", backgroundColor: "currentColor", mask: `url("${cursorLogo}") center / contain no-repeat` }} />;
  else logo = <IconTerminal size={size} />;
  return (
    <span className="eng-ico" style={dim} aria-hidden="true">
      {logo}
      {dot && <i className={`eng-dot ${dot}`} />}
    </span>
  );
}

const ARROW_POINTS = "46,60 80,20 104,20 70,60 104,100 80,100";

/** شعار Kecode (هندسة brand/kecode-mark.svg): السهم من --mark-arrow والنقطة من --oluza، فيتبدّلان مع الوضع تلقائيًا.
 *  بدون label يكون الرمز زخرفيًا (aria-hidden) لأن اسم Kecode ظاهر جنبه. */
export function KecodeMark({ size = 24, label, className }: { size?: number; label?: string; className?: string }) {
  return (
    <svg viewBox="0 0 120 120" width={size} height={size} className={className} {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>
      <polygon points={ARROW_POINTS} style={{ fill: "var(--mark-arrow)" }} />
      <circle className="kecode-dot" cx="24" cy="60" r="12" style={{ fill: "var(--oluza)" }} />
    </svg>
  );
}

/** أيقونة التطبيق (هندسة brand/kecode-icon.svg): مربع داكن وألوان ثابتة في الوضعين، فلا تعتمد على متغيّرات الوضع */
export function KecodeIcon({ size = 56, label = "Kecode", className }: { size?: number; label?: string; className?: string }) {
  return (
    <svg viewBox="0 0 120 120" width={size} height={size} className={className} role="img" aria-label={label}>
      <rect width="120" height="120" rx="26" fill="#0B0B0F" />
      <g transform="translate(60 60) scale(0.7) translate(-58 -60)">
        <polygon points={ARROW_POINTS} fill="#FFFFFF" />
        <circle cx="24" cy="60" r="12" fill="#2EE6C8" />
      </g>
    </svg>
  );
}

/** وضع الموافقات: درع فارغ (يسأل دائماً)، نصف ممتلئ (جزئي)، ممتلئ مع برق (كامل) */
const SHIELD = "M12 3.5 5 6.2v5.3c0 4.2 2.9 7.7 7 9 4.1-1.3 7-4.8 7-9V6.2Z";
export const IconModeAsk = icon(
  <>
    <path d={SHIELD} />
    <path d="M10.2 10.2a1.9 1.9 0 1 1 2.6 1.7c-.5.2-.8.6-.8 1.1v.4M12 15.6v.1" />
  </>,
);
export const IconModePartial = icon(
  <>
    <path d={SHIELD} />
    <path d="M12 4.2v15.6c-3.4-1.3-6.2-4.4-6.2-8.3V6.7Z" fill="currentColor" stroke="none" />
  </>,
);
export const IconModeFull = icon(
  <>
    <path d={SHIELD} />
    <path d="m12.8 7.5-3 5h3l-1 4 3.4-5.4h-3Z" fill="currentColor" strokeWidth={1.2} />
  </>,
);

/** الاستهلاك: عدّاد نصف دائري */
export const IconGauge = icon(
  <>
    <path d="M4.5 16.5a8 8 0 1 1 15 0" />
    <path d="m12 13.5 3.5-4" />
    <path d="M12 14.2v.1" />
  </>,
);

/** استنساخ من Git: فرع ينسحب لمجلد */
export const IconClone = icon(
  <>
    <circle cx="6" cy="6" r="2" />
    <circle cx="6" cy="18" r="2" />
    <path d="M6 8v8" />
    <path d="M6 12h4a3 3 0 0 0 3-3V6" />
    <path d="M15 15l3 3 3-3M18 9v9" />
  </>,
);
