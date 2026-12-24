import type { ApprovalMode } from "@kecode/shared";
import { L } from "./strings";

/** وش يصير مع كل نوع عمل في وضع الموافقة (نفس وصف الأوضاع في Kecode) */
export const policy = (mode: ApprovalMode) => [
  { label: L.permRead, auto: true },
  { label: L.permEdit, auto: mode !== "ask" },
  { label: L.permRun, auto: mode === "full" },
  { label: L.permPush, auto: false },
];

const CHIP = "rounded-sm px-gutter-sm py-gutter-xs font-label text-label-sm";
const AUTO = `${CHIP} bg-success-container text-on-success-container`;
const ASK = `${CHIP} bg-warning-container text-on-warning-container`;

/** سياسة الصلاحيات الافتراضية للجلسات الجديدة، تحت «الموافقات» في الإعدادات */
export function DefaultPolicy(props: { mode: ApprovalMode }) {
  return (
    <section aria-labelledby="set-policy" className="field">
      <h3 id="set-policy">{L.defaultPolicy}</h3>
      <ul className="rounded-sm border border-light-outline-variant dark:border-dark-outline-variant divide-y divide-light-outline-variant dark:divide-dark-outline-variant font-body text-body-sm">
        {policy(props.mode).map((p) => (
          <li key={p.label} className="px-gutter-md py-gutter-sm flex items-center justify-between gap-gutter-sm">
            <span className="text-light-on-surface dark:text-dark-on-surface">{p.label}</span>
            <span className={p.auto ? AUTO : ASK}>{p.auto ? L.auto : L.asksFirst}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
