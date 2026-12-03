import {
  AddRegular,
  ArrowClockwiseRegular,
  ArrowUpRegular,
  AttachRegular,
  BotRegular,
  BrainCircuitRegular,
  BranchRegular,
  ChatRegular,
  CheckmarkRegular,
  ChevronDownRegular,
  ChevronLeftRegular,
  CloudArrowDownRegular,
  CodeRegular,
  CopyRegular,
  DeleteRegular,
  DeveloperBoardRegular,
  DismissRegular,
  DocumentRegular,
  FolderAddRegular,
  FolderOpenRegular,
  FolderRegular,
  GaugeRegular,
  HardDriveRegular,
  InfoRegular,
  MergeRegular,
  MicRegular,
  MoreVerticalRegular,
  PanelLeftRegular,
  PanelRightContractRegular,
  PanelRightExpandRegular,
  SearchRegular,
  SendRegular,
  SettingsRegular,
  ShieldCheckmarkRegular,
  ShieldQuestionRegular,
  ShieldTaskRegular,
  StopRegular,
  WarningRegular,
  WeatherMoonRegular,
  WeatherSunnyRegular,
  WindowConsoleRegular,
  type FluentIcon,
} from "@fluentui/react-icons";
import claudeLogo from "./assets/engines/claude-spark-clay.svg";
import openaiBlack from "./assets/engines/openai-blossom-black.svg";
import openaiWhite from "./assets/engines/openai-blossom-white.svg";
import cursorLogo from "./assets/engines/cursor.svg";
import opencodeDark from "./assets/engines/opencode-logo-dark-square.svg";
import opencodeLight from "./assets/engines/opencode-logo-light-square.svg";
import "./icons.css";

// Microsoft Fluent UI System Icons (MIT). Regular variants only; color comes from currentColor.
type IconProps = { size?: number; label?: string; className?: string };

function icon(RegularIcon: FluentIcon, flip?: "rtl" | "ltr") {
  return function Icon({ size = 20, label, className }: IconProps) {
    const classes = ["kecode-icon", flip && `kecode-icon-flip-${flip}`, className].filter(Boolean).join(" ");
    return <RegularIcon className={classes} fontSize={size} focusable={false} {...(label ? { "aria-label": label } : {})} />;
  };
}

export const IconSend = icon(SendRegular, "rtl");
export const IconStop = icon(StopRegular);
export const IconPaperclip = icon(AttachRegular);
export const IconFolder = icon(FolderRegular);
export const IconFolderOpen = icon(FolderOpenRegular);
export const IconAgent = icon(BotRegular);
export const IconChip = icon(DeveloperBoardRegular);
export const IconMic = icon(MicRegular);
export const IconSun = icon(WeatherSunnyRegular);
export const IconMoon = icon(WeatherMoonRegular);
/** سهم لأسفل (قائمة منسدلة، أو عنصر مفتوح) */
export const IconChevron = icon(ChevronDownRegular);
/** سهم إلى البداية: لليسار في RTL ولليمين في LTR */
export const IconChevronStart = icon(ChevronLeftRegular, "ltr");
export const IconCheck = icon(CheckmarkRegular);
export const IconClose = icon(DismissRegular);
export const IconUp = icon(ArrowUpRegular);
export const IconDrive = icon(HardDriveRegular);
export const IconSearch = icon(SearchRegular);
/** زر الأوامر */
export const IconSlash = icon(CodeRegular);
export const IconPlus = icon(AddRegular);
export const IconInfo = icon(InfoRegular);
export const IconSettings = icon(SettingsRegular);
/** طي القائمة الجانبية وفتحها مع مراعاة اتجاه الواجهة */
export const IconSidebarCollapse = icon(PanelRightContractRegular, "ltr");
export const IconSidebarExpand = icon(PanelRightExpandRegular, "ltr");
/** لوحة التغييرات في جهة النهاية */
export const IconPanel = icon(PanelLeftRegular, "ltr");
export const IconFile = icon(DocumentRegular);
export const IconTerminal = icon(WindowConsoleRegular);
export const IconBranch = icon(BranchRegular);
export const IconMerge = icon(MergeRegular);
export const IconMore = icon(MoreVerticalRegular);
export const IconChat = icon(ChatRegular);
export const IconBrain = icon(BrainCircuitRegular);
export const IconFolderPlus = icon(FolderAddRegular);
export const IconTrash = icon(DeleteRegular);
export const IconCopy = icon(CopyRegular);
export const IconRetry = icon(ArrowClockwiseRegular);
export const IconWarn = icon(WarningRegular);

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
  else if (engine === "opencode")
    // شعار OpenCode: dark للخلفية الداكنة وlight للفاتحة (إرشاداتهم)، نفس تبديل شعار OpenAI
    logo = (
      <>
        <img className="eng-on-dark" src={opencodeDark} alt="" aria-hidden="true" draggable={false} {...dim} />
        <img className="eng-on-light" src={opencodeLight} alt="" aria-hidden="true" draggable={false} {...dim} />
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

/** وضع الموافقات: سؤال (يسأل دائماً)، تحقق (جزئي)، مهام (وصول كامل) */
export const IconModeAsk = icon(ShieldQuestionRegular);
export const IconModePartial = icon(ShieldCheckmarkRegular);
export const IconModeFull = icon(ShieldTaskRegular);

/** الاستهلاك */
export const IconGauge = icon(GaugeRegular);

/** استنساخ من Git */
export const IconClone = icon(CloudArrowDownRegular);
