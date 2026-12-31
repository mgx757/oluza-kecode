import type { ClientCommand, SessionInfo } from "@seework/shared";
import { composerText as tx } from "./composerLocale";

/** مسار من مجلد الجلسة لو الملف داخله، وإلا المسار كامل */
const shortPath = (file: string, cwd: string) => {
  const root = cwd.replace(/[\\/]+$/, "");
  return file.toLowerCase().startsWith(`${root.toLowerCase()}\\`) ? file.slice(root.length + 1) : file;
};

/** بطاقة خطأ معروف في آخر أمر فشل: مكتبة مبنية لإصدار Node ثاني، أو ملف ماسكه برنامج ثاني */
export function ProblemCard(props: { session: SessionInfo; disabled: string | null; send: (cmd: ClientCommand) => void }) {
  const { session, send } = props;
  const p = session.problem;
  if (!p || session.install?.running) return null;
  const off = props.disabled ?? (session.planMode ? tx("متوفر بعد وضع التخطيط.", "Available after plan mode.") : null);
  const dismiss = (
    <button type="button" className="btn small" disabled={!!props.disabled} onClick={() => send({ type: "dismiss-problem", sessionId: session.id, id: p.id })}>
      {tx("تجاهل", "Ignore")}
    </button>
  );
  if (p.kind === "native") {
    const versions = p.built && p.running;
    return (
      <section className="queue packages-card" aria-label={tx("مكتبة لإصدار Node آخر", "Package built for another Node version")}>
        <div className="queue-head">
          <strong>{tx("توجد مكتبة مبنية لإصدار Node آخر", "A package was built for another Node version")}</strong>
        </div>
        <span className="muted">
          {versions
            ? tx(`بُنيت لإصدار ${p.built}، وعمل الأمر على ${p.running}.`, `It was built for version ${p.built}, but the command ran on ${p.running}.`)
            : tx("تعذّر تحميل المكتبة على إصدار Node الحالي.", "The package couldn't load on the current Node version.")}{" "}
          {p.linked
            ? tx("الحزم مربوطة من مشروعك الأصلي، فسنثبّتها في النسخة بدلاً من تغييرها هناك.", "The packages are linked from your original project, so they will be installed in the copy instead of changing them there.")
            : tx("غالباً ما تحلها إعادة بنائها.", "Rebuilding usually fixes it.")}
        </span>
        <div className="packages-actions">
          {p.command && (
            <button type="button" className="btn small primary" disabled={!!off} title={off ?? undefined} onClick={() => send({ type: "fix-problem", sessionId: session.id, id: p.id })}>
              {p.linked ? tx("ثبّت في النسخة", "Install in the copy") : tx("أعد بناء المكتبات", "Rebuild packages")}
            </button>
          )}
          {dismiss}
        </div>
        {p.command && (
          <small className="muted">
            {tx("يشغّل سكربتات الحزم:", "Runs package scripts:")} <code dir="ltr" className="mono">{p.command}</code>
          </small>
        )}
      </section>
    );
  }
  const holders = p.holders ?? [];
  return (
    <section className="queue packages-card" aria-label={tx("ملف مقفل", "Locked file")}>
      <div className="queue-head">
        <strong>{tx("يوجد ملف مقفل", "A file is locked")}</strong>
      </div>
      <code dir="ltr" className="mono" title={p.path} style={{ overflowWrap: "anywhere" }}>{shortPath(p.path, session.cwd)}</code>
      <span className="muted" role="status">
        {p.checking
          ? tx("جارٍ البحث عن البرنامج الذي يقفله…", "Checking which program is holding it…")
          : holders.length
            ? tx("يقفله برنامج آخر، فلا يمكن حذفه ولا تغييره حتى يُغلق:", "Another program is holding it, so it can't be deleted or changed until that program closes:")
            : p.gone
              ? tx("الملف لم يعد موجوداً. اطلب من الوكيل إعادة المحاولة.", "The file is no longer there. Tell the agent to try again.")
              : tx("لا يوجد برنامج يقفله الآن. اطلب من الوكيل إعادة المحاولة، وإذا تكرر فأغلق المحررات والتطبيقات المفتوحة على المشروع.", "No program is holding it now. Tell the agent to try again. If it keeps happening, close editors and apps that have the project open.")}
      </span>
      {holders.map((h) => (
        <div key={h.pid} className="packages-actions">
          <bdi>{h.name || tx("برنامج", "Program")}</bdi>
          <span className="muted" dir="ltr">{h.pid}</span>
          {h.ours ? (
            <button type="button" className="btn small" disabled={!!off} title={off ?? undefined} onClick={() => send({ type: "fix-problem", sessionId: session.id, id: p.id, pid: h.pid })}>
              {tx("أوقفه", "Stop it")}
            </button>
          ) : (
            <span className="muted">{tx("أغلقه بنفسك", "Close it yourself")}</span>
          )}
        </div>
      ))}
      <div className="packages-actions">{dismiss}</div>
    </section>
  );
}
