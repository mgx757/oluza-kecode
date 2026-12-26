import { useState } from "react";
import type { ClientCommand, SessionInfo } from "@kecode/shared";
import { isRemoteMode } from "./deviceAuth";
import { composerText as tx } from "./composerLocale";

/** بطاقة الحزم تطلع لو نسخة الجلسة بدون حزم، أو تثبيتها شغّال الحين */
export function showPackagesCard(s: SessionInfo): boolean {
  if (!s.install) return false;
  return !!s.install.running || (!!s.install.missing && !s.workspace?.packagesDismissed);
}

/** «نسخة الجلسة بدون حزم»: ربط من المشروع الأصلي، أو تثبيت، أو تجاهل. ما ينشغّل شي إلا بضغطة، أو باختيار حفظه المستخدم للمشروع */
export function PackagesCard(props: { session: SessionInfo; disabled: string | null; send: (cmd: ClientCommand) => void }) {
  const { session, send } = props;
  const install = session.install;
  const [remember, setRemember] = useState(false);
  if (!install || !showPackagesCard(session)) return null;
  const id = session.id;
  if (install.running)
    return (
      <section className="queue" aria-label={tx("حزم نسخة الجلسة", "Packages in the session copy")}>
        <div className="queue-head" role="status">
          <strong>{tx("جاري تثبيت الحزم", "Installing packages")}</strong>
          <span className="muted">{tx("رسائلك اللي في الانتظار تنرسل بعده.", "Queued messages are sent when it finishes.")}</span>
          <button type="button" className="btn small" onClick={() => send({ type: "stop-install", sessionId: id })}>
            {tx("إيقاف", "Stop")}
          </button>
        </div>
      </section>
    );
  const choose = (packages: "link" | "main" | "install" | "never", cmd: ClientCommand) => {
    if (remember) send({ type: "set-project-config", path: session.workspace?.originalDir ?? session.cwd, packages });
    send(cmd);
  };
  const off = !!props.disabled || !!session.planMode;
  const why = props.disabled ?? (session.planMode ? tx("متوفر بعد وضع التخطيط.", "Available after plan mode.") : undefined);
  return (
    <section className="queue packages-card" aria-label={tx("حزم نسخة الجلسة", "Packages in the session copy")}>
      <div className="queue-head">
        <strong>{tx("نسخة الجلسة بدون حزم", "This session's copy has no packages")}</strong>
      </div>
      <span className="muted">
        {tx("الوكيل يشتغل في نسخة منفصلة ما فيها node_modules، فالتشغيل والاختبارات ممكن تفشل.", "The agent works in a separate copy without node_modules, so running and testing may fail.")}
      </span>
      <div className="packages-actions">
        {install.linkable && (
          <button type="button" className="btn small primary" disabled={off} title={why} onClick={() => choose("link", { type: "link-packages", sessionId: id })}>
            {tx("اربط من المشروع الأصلي", "Link from the original project")}
          </button>
        )}
        {install.shareCommand && (
          <button type="button" className="btn small primary" disabled={off} title={why} onClick={() => choose("main", { type: "install-packages", sessionId: id, main: true })}>
            {tx("ثبّت مرة في مشروعك واربط", "Install once in your project and link")}
          </button>
        )}
        <button type="button" className={`btn small${install.linkable || install.shareCommand ? "" : " primary"}`} disabled={off} title={why} onClick={() => choose("install", { type: "install-packages", sessionId: id })}>
          {tx("ثبّت في النسخة", "Install in the copy")}
        </button>
        <button type="button" className="btn small" disabled={!!props.disabled} title={props.disabled ?? undefined} onClick={() => choose("never", { type: "dismiss-packages", sessionId: id })}>
          {tx("تجاهل", "Ignore")}
        </button>
        {/* إعداد المشروع يتغيّر من الكمبيوتر بس */}
        {!isRemoteMode() && (
          <label className="checks-auto">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> {tx("تذكّر اختياري لهذا المشروع", "Remember my choice for this project")}
          </label>
        )}
      </div>
      <small className="muted">
        {install.linkable && <>{tx("الربط فوري ويستخدم حزم مشروعك نفسها، فيحتاج نفس إصدار Node. ", "Linking is instant and uses your project's own packages, so it needs the same Node version. ")}</>}
        {install.shareCommand && <>{tx("مشروعك الأصلي ناقصه الحزم. تثبيتها فيه مرة يكفي كل محادثاته، بدون نسخة لكل محادثة. ", "Your original project is missing its packages. Installing them there once is enough for all its chats, with no copy per chat. ")}</>}
        {tx("التثبيت يشغّل سكربتات الحزم:", "Installing runs package scripts:")} <code dir="ltr" className="mono">{install.shareCommand ?? install.command}</code>
      </small>
    </section>
  );
}
