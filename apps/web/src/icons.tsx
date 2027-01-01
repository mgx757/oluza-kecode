import type { SVGProps } from "react";
import claudeLogo from "./assets/engines/claude-spark-clay.svg";
import openaiBlack from "./assets/engines/openai-blossom-black.svg";
import openaiWhite from "./assets/engines/openai-blossom-white.svg";
import cursorLogo from "./assets/engines/cursor.svg";
import geminiLogo from "./assets/engines/gemini-color.svg";
import antigravityLogo from "./assets/engines/antigravity-color.svg";
import grokLogo from "./assets/engines/grok.svg";
import openRouterLogo from "./assets/engines/openrouter.svg";
import localModelsLogo from "./assets/engines/local-models.svg";
import copilotLogo from "./assets/engines/github-copilot.svg";
import huomLogo from "./assets/engines/huom.svg";
import kiroLogo from "./assets/engines/kiro-color.svg";
import opencodeDark from "./assets/engines/opencode-logo-dark-square.svg";
import opencodeLight from "./assets/engines/opencode-logo-light-square.svg";
import "./icons.css";

type IconProps = { size?: number; label?: string; className?: string };
const paths = {
  send: "M4 20 20 4M4 20l5-16 4 7 7-7M9 4l4 7",
  stop: "M6 6h12v12H6z", paperclip: "M8 12.5 14.5 6a4 4 0 0 1 5.7 5.7l-8.5 8.5a6 6 0 0 1-8.5-8.5l8.5-8.5",
  folder: "M2.5 6.5h7l2 2h10v10h-19zM2.5 6.5v-2h7l2 2", folderOpen: "m2 8 2-3h6l2 2h10l-2 12H3zM2 8h20",
  agent: "M5 8h14v11H5zM8 8V5h8v3M9 12h.01M15 12h.01M9 16h6M3 12H1m22 0h-2",
  chip: "M5 5h14v14H5zM8 8h8v8H8zM9 1v4m6-4v4M9 19v4m6-4v4M1 9h4m-4 6h4m14-6h4m-4 6h4",
  mic: "M12 15a4 4 0 0 0 4-4V6a4 4 0 0 0-8 0v5a4 4 0 0 0 4 4zM5 11a7 7 0 0 0 14 0m-7 7v4m-4 0h8",
  listen: "M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11",
  sun: "M12 3v2m0 14v2M3 12h2m14 0h2M5.6 5.6 7 7m10 10 1.4 1.4m0-12.8L17 7M7 17l-1.4 1.4M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0z",
  moon: "M19 15.5A8 8 0 0 1 8.5 5 8 8 0 1 0 19 15.5z",
  chevron: "m6 9 6 6 6-6", chevronStart: "m15 5-7 7 7 7", check: "m4 12 5 5L20 6",
  close: "M5 5l14 14M19 5 5 19", up: "m5 14 7-7 7 7", drive: "M3 6h18v12H3zM7 15h2m3 0h2",
  compare: "M12 3v18M4 6h5v12H4zM15 6h5v12h-5z",
  pick: "M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M4 15v4a1 1 0 0 0 1 1h4M11 11l9 3.5-4 1.5-1.5 4z",
  globe: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18z", phone: "M7 2h10v20H7zM11 18.5h2",
  tablet: "M4 2.5h16v19H4zM10.5 18.5h3", desktop: "M2.5 4h19v12.5h-19zM12 16.5V20m-4 0h8", fit: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  popOut: "M10 5H4v15h15v-6M14 4h6v6M20 4l-9 9",
  turnBack: "M19 12H5m6-6-6 6 6 6", turnForward: "M5 12h14m-6-6 6 6-6 6",
  search: "M10.5 3a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zM16 16l5 5", slash: "M5 19 19 5M7 5h.01M17 19h.01",
  compress: "M12 3v6m-3-3 3 3 3-3M4 12h16M12 21v-6m-3 3 3-3 3 3",
  plus: "M12 5v14M5 12h14", menu: "M4 6h16M4 12h16M4 18h10", info: "M12 11v6m0-10h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z",
  wrench: "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z",
  settings: "M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-5 2v4", sidebarCollapse: "M4 3h16v18H4zM14 3v18m-3-12-3 3 3 3",
  sidebarExpand: "M4 3h16v18H4zM14 3v18m-3-12 3 3-3 3", panel: "M3 4h18v16H3zM15 4v16M6 8h6m-6 4h6m-6 4h6",
  file: "M6 2h8l5 5v15H6zM14 2v6h5M9 13h7m-7 4h7", terminal: "M3 4h18v16H3zM6 8l4 4-4 4m6 0h5",
  branch: "M7 4v12a4 4 0 0 0 4 4h2a4 4 0 0 0 4-4v-1M7 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm10-2a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
  merge: "M6 4v5a7 7 0 0 0 7 7h5m-4-4 4 4-4 4M6 20v-5a7 7 0 0 1 7-7h5m-4-4 4 4-4 4",
  more: "M5 12h.01M12 12h.01M19 12h.01", chat: "M4 5h16v12H9l-5 4zM8 9h8m-8 4h5",
  brain: "M12 4a4 4 0 0 0-7 3 4 4 0 0 0-1 7 4 4 0 0 0 5 6l3-2zm0 0a4 4 0 0 1 7 3 4 4 0 0 1 1 7 4 4 0 0 1-5 6l-3-2zM8 9h1m6 0h1m-8 6 4 2 4-2M12 4v14",
  folderPlus: "M2.5 6.5h7l2 2h10v11h-19zM2.5 6.5v-2h7l2 2m8 5v6m-3-3h6", trash: "M4 7h16M10 11v7m4-7v7M6 7l1 14h10l1-14M9 7V4h6v3",
  copy: "M8 8h12v13H8zM4 16H3V3h13v2", retry: "M20 7v5h-5M4 17v-5h5m10-2a7 7 0 0 0-12-3L4 12m0 0a7 7 0 0 0 12 3l2-3",
  warn: "M12 3 2 21h20L12 3zm0 6v5m0 3h.01", pin: "m8 4 8 0-1 6 3 3H6l3-3-1-6zm4 9v8", unpin: "m8 4 8 0-1 6 3 3H6l3-3-1-6zm4 9v8M4 4l16 16",
  rename: "M4 20h4l12-12-4-4L4 16zM13 7l4 4M4 4h6M4 8h3", gauge: "M4 18a9 9 0 1 1 16 0M12 13l5-5m-5 5-2 4M7 18h10",
  clone: "M5 8H3v13h13v-2M8 3h13v13H8zM12 9v5m-2.5-2.5h5",
  pullRequest: "M6 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 0v12m12-4a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm0 0V9a3 3 0 0 0-3-3h-4m2-2-2 2 2 2",
  tasks: "M10 6h10M10 12h10M10 18h10M3.5 6l1.5 1.5L7.5 5M3.5 12l1.5 1.5L7.5 11M3.5 18l1.5 1.5L7.5 17",
  modePartial: "M12 3 4 6v5c0 5 3 8 8 10 5-2 8-5 8-10V6zm-4 9 3 3 6-7", modeFull: "M12 3 4 6v5c0 5 3 8 8 10 5-2 8-5 8-10V6zm-4 9 3 3 6-7m-2-5v4m-2-2h4",
};
type IconName = keyof typeof paths;
function icon(name: IconName, flip?: "rtl" | "ltr") {
  return function Icon({ size = 20, label, className }: IconProps) {
    const classes = ["seework-icon", flip && `seework-icon-flip-${flip}`, className].filter(Boolean).join(" ");
    const props: SVGProps<SVGSVGElement> = { className: classes, viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor", strokeWidth: 1.25, strokeLinecap: "square", strokeLinejoin: "miter", focusable: false, "aria-hidden": label ? undefined : true };
    return <svg {...props} {...(label ? { role: "img", "aria-label": label } : {})}><path d={paths[name]} /></svg>;
  };
}

export const IconSend = icon("send");
export const IconStop = icon("stop");
export const IconPaperclip = icon("paperclip");
export const IconFolder = icon("folder");
export const IconFolderOpen = icon("folderOpen");
export const IconAgent = icon("agent");
export const IconChip = icon("chip");
export const IconMic = icon("mic");
export const IconListen = icon("listen", "ltr");
export const IconSun = icon("sun");
export const IconMoon = icon("moon");
export const IconChevron = icon("chevron");
export const IconChevronStart = icon("chevronStart", "ltr");
export const IconCheck = icon("check");
export const IconClose = icon("close");
export const IconUp = icon("up");
export const IconDrive = icon("drive");
export const IconSearch = icon("search");
export const IconSlash = icon("slash");
export const IconPlus = icon("plus");
export const IconCompress = icon("compress");
export const IconMenu = icon("menu");
export const IconInfo = icon("info");
export const IconSettings = icon("settings");
export const IconSidebarCollapse = icon("sidebarCollapse", "ltr");
export const IconSidebarExpand = icon("sidebarExpand", "ltr");
export const IconPanel = icon("panel", "ltr");
export const IconFile = icon("file");
export const IconTerminal = icon("terminal");
export const IconGlobe = icon("globe");
export const IconCompare = icon("compare");
export const IconPick = icon("pick");
export const IconPhone = icon("phone");
export const IconTablet = icon("tablet");
export const IconDesktop = icon("desktop");
export const IconFit = icon("fit");
export const IconPopOut = icon("popOut");
/** سهما المتصفح: شريط العنوان ltr دايماً، فما ينقلبون */
export const IconTurnBack = icon("turnBack");
export const IconTurnForward = icon("turnForward");
export const IconBranch = icon("branch");
export const IconMerge = icon("merge");
export const IconMore = icon("more");
export const IconChat = icon("chat");
export const IconBrain = icon("brain");
export const IconTasks = icon("tasks");
export const IconPullRequest = icon("pullRequest");
export const IconFolderPlus = icon("folderPlus");
export const IconTrash = icon("trash");
export const IconCopy = icon("copy");
export const IconRetry = icon("retry");
export const IconWarn = icon("warn");
export const IconPin = icon("pin");
export const IconWrench = icon("wrench");
export const IconUnpin = icon("unpin");
export const IconRename = icon("rename");

/**
 * شعارات المحرّكات الرسمية كما هي (src/assets/engines/README.md فيه المصدر). لا نعيد تلوينها:
 * الحالة بنقطة صغيرة على الزاوية. شعار OpenAI له نسختان (أبيض للداكن وأسود للفاتح) تتبدّلان بـ CSS حسب data-theme.
 */
export type EngineDot = "run" | "wait" | "err" | null;
export function EngineIcon({ engine, size = 16, dot = null }: { engine: string; size?: number; dot?: EngineDot }) {
  const dim = { width: size, height: size };
  let logo: React.ReactNode;
  const color = { "claude-code": claudeLogo, gemini: geminiLogo, antigravity: antigravityLogo, kiro: kiroLogo, huom: huomLogo }[engine];
  const mono = { cursor: cursorLogo, grok: grokLogo, copilot: copilotLogo, openrouter: openRouterLogo, "local-models": localModelsLogo }[engine];
  if (color) logo = <img src={color} alt="" aria-hidden="true" draggable={false} {...dim} />;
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
  else if (mono) logo = <MaskIcon src={mono} size={size} />;
  else logo = <IconTerminal size={size} />;
  return (
    <span className="eng-ico" data-engine={engine} style={dim} aria-hidden="true">
      {logo}
      {dot && <i className={`eng-dot ${dot}`} />}
    </span>
  );
}

/** شعار بلون واحد: ياخذ لون النص، أو اللون المعطى */
export const MaskIcon = ({ src, size, color = "currentColor" }: { src: string; size: number; color?: string }) => (
  <span aria-hidden="true" style={{ display: "block", width: size, height: size, backgroundColor: color, mask: `url("${src}") center / contain no-repeat` }} />
);

/** حرف S: خط واحد، والنقطة تكمّل طرفه العلوي */
const S_PATH = "M68 26H47a17 17 0 0 0 0 34H73a17 17 0 0 1 0 34H28";

/** شعار SeeWork (هندسة brand/seework-mark.svg): الحرف من --mark-arrow والنقطة من --seework، فيتبدّلان مع الوضع تلقائيًا.
 *  بدون label يكون الرمز زخرفيًا (aria-hidden) لأن اسم SeeWork ظاهر جنبه. */
export function SeeWorkMark({ size = 24, label, className }: { size?: number; label?: string; className?: string }) {
  return (
    <svg viewBox="0 0 120 120" width={size} height={size} className={className} {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>
      <path d={S_PATH} strokeWidth={20} style={{ fill: "none", stroke: "var(--mark-arrow)" }} />
      <circle className="seework-dot" cx="92" cy="26" r="11" style={{ fill: "var(--seework)" }} />
    </svg>
  );
}

/** شعار GitHub (علامة تجارية لشركة GitHub) */
export const GithubMark = ({ size = 18 }: { size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden="true">
    <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
  </svg>
);

/** أيقونة التطبيق (هندسة brand/seework-icon.svg): مربع داكن وألوان ثابتة في الوضعين، فلا تعتمد على متغيّرات الوضع */
export function SeeWorkIcon({ size = 56, label = "SeeWork", className }: { size?: number; label?: string; className?: string }) {
  return (
    <svg viewBox="0 0 120 120" width={size} height={size} className={className} {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>
      <rect width="120" height="120" rx="26" fill="#0B0B0F" />
      <g transform="translate(60 60) scale(0.74) translate(-61.5 -60)">
        <path d={S_PATH} strokeWidth={20} fill="none" stroke="#FFFFFF" />
        <circle cx="92" cy="26" r="11" fill="#2EE6C8" />
      </g>
    </svg>
  );
}

/** وضع الموافقات: تحقق (جزئي)، مهام (وصول كامل) */
export const IconModePartial = icon("modePartial");
export const IconModeFull = icon("modeFull");

/** الاستهلاك */
export const IconGauge = icon("gauge");

/** استنساخ من Git */
export const IconClone = icon("clone");
