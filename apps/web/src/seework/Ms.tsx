import { MS_PATHS, type MsName } from "./icons.gen";

/**
 * أيقونة Material Symbols بنفس طريقة التصميم: الحجم من font-size بسلّم الأيقونات (text-icon-xs لين text-icon-2xl في tailwind.seework.config.cjs)، واللون من color.
 * markup التصميم: <span class="material-symbols-outlined text-[15px]">home</span> ← <Ms n="home" className="text-icon-md" />
 */
export function Ms(props: { n: MsName; className?: string; title?: string }) {
  return (
    <svg
      className={`ms${props.className ? ` ${props.className}` : ""}`}
      viewBox="0 0 960 960"
      width="1em"
      height="1em"
      fill="currentColor"
      aria-hidden={props.title ? undefined : true}
      role={props.title ? "img" : undefined}
      focusable="false"
    >
      {props.title && <title>{props.title}</title>}
      <path d={MS_PATHS[props.n]} />
    </svg>
  );
}
