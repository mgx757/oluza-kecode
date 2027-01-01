import { useEffect, useState } from "react";
import { MAX_LINK_NOTE, MAX_LINKS, type ClientCommand, type ProjectLink } from "@seework/shared";
import { composerText as tx, serverText } from "../composerLocale";
import { projectKey } from "../sidebarModel";

export interface LinksInfo {
  dir: string;
  links: ProjectLink[];
  error?: string;
  at: number;
}

/** المشاريع المربوطة بمشروع: وكلاؤه يقرونها، والفريق يوزّع خطواته عليها */
export function ProjectLinks(props: {
  sessionId: string;
  dir: string;
  info: LinksInfo | undefined;
  /** باقي مشاريع المستخدم */
  projects: Array<{ dir: string; name: string }>;
  connected: boolean;
  send: (cmd: ClientCommand) => boolean | void;
  onOpen: (dir: string) => void;
}) {
  const { info, sessionId, send } = props;
  const links = info?.links ?? [];
  const taken = new Set([projectKey(props.dir), ...links.map((l) => projectKey(l.dir))]);
  const free = props.projects.filter((p) => !taken.has(projectKey(p.dir)));
  const [picked, setPicked] = useState("");
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState<{ id: string; note: string } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [asked, setAsked] = useState<number | null>(null);
  const target = free.some((p) => p.dir === picked) ? picked : (free[0]?.dir ?? "");
  const off = !props.connected;
  const answered = asked !== null && !!info && info.at >= asked;
  useEffect(() => {
    if (!answered || info.error) return;
    setNote("");
    setEditing(null);
    setAsked(null);
  }, [answered, info]);
  const ask = (cmd: ClientCommand) => {
    if (send(cmd) !== false) setAsked(Date.now());
  };
  const field = (value: string, set: (v: string) => void) => (
    <input className="input" dir={value ? "auto" : undefined} maxLength={MAX_LINK_NOTE} aria-label={tx("العلاقة بين المشروعين", "How the projects relate")} placeholder={tx("العلاقة بينهما، مثل: هذا هو الخادم الذي تستدعيه الواجهة", "How they relate, such as: this is the server the app calls")} value={value} onChange={(e) => set(e.target.value)} />
  );
  return (
    <div className="project-links">
      <p className="muted small-text">{tx("يستطيع وكلاء كل مشروع قراءة ملفات المشروع المربوط به دون سؤال (ما عدا الملفات الحساسة)، ويصل ما يقرؤونه إلى مزوّد الوكيل. ويستطيع الفريق توزيع خطواته على المشروعين.", "Agents in each project can read the other project's files without asking (except sensitive files), and what they read goes to the agent's provider. A team can split its steps across both.")}</p>
      {links.length > 0 && (
        <ul>
          {links.map((l) => (
            <li key={l.id}>
              <div className="auto-main">
                <strong><bdi>{l.name}</bdi></strong>
                {l.missing
                  ? <span className="small-text auto-warn">{tx("مجلده غير موجود", "Its folder doesn't exist")}</span>
                  : l.note && <span className="muted small-text" dir="auto">{l.note}</span>}
                <bdi dir="ltr" className="mono small-text muted">{l.dir}</bdi>
              </div>
              <div className="auto-tools">
                {removing === l.id ? (
                  <>
                    <button type="button" className="btn small danger" disabled={off} onClick={() => { ask({ type: "delete-link", sessionId, id: l.id }); setRemoving(null); }}>{tx("تأكيد فك الربط", "Confirm unlink")}</button>
                    <button type="button" className="btn small" onClick={() => setRemoving(null)}>{tx("إلغاء", "Cancel")}</button>
                  </>
                ) : (
                  <>
                    {!l.missing && <button type="button" className="btn small" onClick={() => props.onOpen(l.dir)}>{tx("افتحه", "Open")}</button>}
                    <button type="button" className="btn small" disabled={off} onClick={() => setEditing({ id: l.id, note: l.note ?? "" })}>{tx("عدّل العلاقة", "Edit relation")}</button>
                    <button type="button" className="btn small danger" disabled={off} onClick={() => setRemoving(l.id)}>{tx("فك الربط", "Unlink")}</button>
                  </>
                )}
              </div>
              {editing?.id === l.id && (
                <form className="link-form" onSubmit={(e) => { e.preventDefault(); ask({ type: "save-link", sessionId, id: l.id, note: editing.note }); }}>
                  {field(editing.note, (v) => setEditing({ id: l.id, note: v }))}
                  <button type="submit" className="btn small primary" disabled={off}>{tx("حفظ", "Save")}</button>
                  <button type="button" className="btn small" onClick={() => setEditing(null)}>{tx("إلغاء", "Cancel")}</button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
      {links.length >= MAX_LINKS ? null : free.length ? (
        <form className="link-form" onSubmit={(e) => { e.preventDefault(); if (target) ask({ type: "save-link", sessionId, dir: target, note }); }}>
          <select className="input" aria-label={tx("المشروع", "Project")} value={target} onChange={(e) => setPicked(e.target.value)}>
            {free.map((p) => <option key={p.dir} value={p.dir}>{p.name}</option>)}
          </select>
          {field(note, setNote)}
          <button type="submit" className="btn small primary" disabled={off || !target}>{tx("اربطه", "Link")}</button>
        </form>
      ) : !links.length && <p className="muted">{tx("ليس لديك مشروع آخر لربطه. افتح المشروع الثاني في SeeWork أولاً.", "You don't have another project to link. Open the other one in SeeWork first.")}</p>}
      {answered && info.error && <p className="form-error" role="alert">{serverText(info.error)}</p>}
    </div>
  );
}
