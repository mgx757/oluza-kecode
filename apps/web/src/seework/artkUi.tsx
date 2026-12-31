/**
 * قطع واجهة مشتركة بين هياكل ARTK1 وARTK2 وARTK3. السلوك واحد (التلميح، واسم قارئ الشاشة، والضغط، والصفحة الحالية،
 * والمعطّل)، والشكل يجي من كل هيكل عن طريق iconLook. أي زر أيقونة جديد في الهياكل يمر من هنا.
 */
import type { ButtonHTMLAttributes, ReactNode } from "react";

/** شكل زر أيقونة: off العادي، وon المفعّل (أداة مفتوحة أو الصفحة الحالية) */
export interface BtnLook { readonly off: string; readonly on: string }

const CENTER = "inline-flex shrink-0 items-center justify-center";
/** المعطّل في كل الهياكل: باهت وما يستقبل الماوس */
const DISABLED = "disabled:opacity-40 disabled:pointer-events-none";

/** box: المقاس والزوايا (مثل "size-9 rounded-md")، off/on: الألوان والتحويم */
export function iconLook(box: string, off: string, on: string): BtnLook {
  return { off: `${CENTER} ${box} ${off} ${DISABLED}`, on: `${CENTER} ${box} ${on}` };
}

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "className" | "aria-label" | "aria-pressed" | "aria-current">;

/**
 * زر أيقونة: label للتلميح ولقارئ الشاشة دائماً (title يغيّر التلميح بس، مثل إضافة الاختصار).
 * kind="toggle" يعلن الضغط (aria-pressed)، وkind="page" يعلن الصفحة الحالية (aria-current)؛ وبدونه on شكل بس.
 */
export function IconButton(props: ButtonProps & { look: BtnLook; label: string; on?: boolean; kind?: "toggle" | "page"; className?: string; children: ReactNode }) {
  const { look, label, on = false, kind, className, title, children, ...rest } = props;
  return (
    <button
      type="button"
      title={title ?? label}
      aria-label={label}
      aria-pressed={kind === "toggle" ? on : undefined}
      aria-current={kind === "page" && on ? "page" : undefined}
      className={`${on ? look.on : look.off}${className ? ` ${className}` : ""}`}
      {...rest}
    >
      {children}
    </button>
  );
}
