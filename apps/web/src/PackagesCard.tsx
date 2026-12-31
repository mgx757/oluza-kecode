import type { ClientCommand, SessionInfo } from "@seework/shared";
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
  if (!install || !showPackagesCard(session)) return null;
  const id = session.id;
  if (install.running)
    return (
      <section className="queue" aria-label={tx("حزم نسخة الجلسة", "Packages in the session copy")}>
        <div className="queue-head" role="status">
          <strong>{tx("جارٍ تثبيت الحزم", "Installing packages")}</strong>
          <span className="muted">{tx("تُرسل رسائلك التي في الانتظار بعده.", "Queued messages are sent when it finishes.")}</span>
          <button type="button" className="btn small" onClick={() => send({ type: "stop-install", sessionId: id })}>
            {tx("إيقاف", "Stop")}
          </button>
        </div>
      </section>
    );
  const scripts = (command: string) => tx(`يشغّل سكربتات الحزم: ${command}`, `Runs package scripts: ${command}`);
  const off = !!props.disabled || !!session.planMode;
  const why = props.disabled ?? (session.planMode ? tx("متوفر بعد وضع التخطيط.", "Available after plan mode.") : undefined);
  return (
    <section className="queue packages-card" aria-label={tx("حزم نسخة الجلسة", "Packages in the session copy")}>
      <div className="packages-text">
        <strong>{tx("نسخة الجلسة بدون حزم", "This session's copy has no packages")} <bdi dir="ltr" className="packages-kind">{install.manager}</bdi></strong>
        <span className="muted">
          {tx("يعمل الوكيل في نسخة منفصلة لا تحتوي على node_modules، فقد يفشل التشغيل والاختبارات.", "The agent works in a separate copy without node_modules, so running and testing may fail.")}
        </span>
      </div>
      <div className="packages-actions">
        {(install.linkable || install.shareCommand) && (
          <button
            type="button"
            className="btn small primary"
            disabled={off}
            title={why ?? (install.linkable
              ? tx("يربط النسخة بحزم مشروعك الأصلي. فوري وبدون تثبيت، ويحتاج إلى إصدار Node نفسه", "Links the copy to your original project's packages. Instant, nothing is installed; needs the same Node version")
              : tx(`مشروعك الأصلي تنقصه الحزم: تُثبَّت فيه مرة وترتبط بها كل محادثاته. ${scripts(install.shareCommand!)}`, `Your original project is missing its packages: they are installed there once and all its chats link to them. ${scripts(install.shareCommand!)}`))}
            onClick={() => send(install.linkable ? { type: "link-packages", sessionId: id } : { type: "install-packages", sessionId: id, main: true })}
          >
            {tx("استدعاء", "Link")}
          </button>
        )}
        <button type="button" className={`btn small${install.linkable || install.shareCommand ? "" : " primary"}`} disabled={off} title={why ?? tx(`يثبّت الحزم في نسخة هذه المحادثة فقط. ${scripts(install.command)}`, `Installs the packages in this chat's copy only. ${scripts(install.command)}`)} onClick={() => send({ type: "install-packages", sessionId: id })}>
          {tx("تثبيت", "Install")}
        </button>
        <button type="button" className="btn small" disabled={!!props.disabled} title={props.disabled ?? undefined} onClick={() => send({ type: "dismiss-packages", sessionId: id })}>
          {tx("تجاهل", "Ignore")}
        </button>
      </div>
    </section>
  );
}
