import { MS_PATHS, type MsName } from "./icons.gen";

/**
 * أيقونة Material Symbols بنفس طريقة التصميم: الحجم من font-size (مثل text-[15px])، واللون من color.
 * markup التصميم: <span class="material-symbols-outlined text-[15px]">home</span> ← <Ms n="home" className="text-[15px]" />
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
