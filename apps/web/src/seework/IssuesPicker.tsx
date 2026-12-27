/** نافذة «من GitHub»: الـ Issues المفتوحة في مستودع المشروع، والمختار منها يصير مهام */
import { useEffect, useState, useSyncExternalStore } from "react";
import type { ClientCommand, ProjectTask, ServerEvent } from "@seework/shared";
import { composerText as tx, serverText } from "../composerLocale";
import { Modal } from "../Modal";

type IssuesEvent = Extract<ServerEvent, { type: "issues" }>;

/** آخر رد لكل محادثة، خارج الـ reducer: النافذة بس تحتاجه */
class IssuesStore {
  private last: { sessionId: string; event: IssuesEvent } | null = null;
  private listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  get = () => this.last;
  clear() {
    this.last = null;
    for (const l of this.listeners) l();
  }
  handle(e: ServerEvent): boolean {
    if (e.type !== "issues") return false;
    // رد الإضافة ما فيه قائمة: تبقى المعروضة
    const prev = this.last?.sessionId === e.sessionId ? this.last.event : undefined;
    this.last = { sessionId: e.sessionId, event: { ...e, ...(!e.issues && prev?.issues ? { issues: prev.issues } : {}), ...(!e.repo && prev?.repo ? { repo: prev.repo } : {}) } };
    for (const l of this.listeners) l();
    return true;
  }
}
export const issuesStore = new IssuesStore();

export interface IssueProject {
  key: string;
  name: string;
  sessionId: string;
  tasks: ProjectTask[];
}

export function IssuesPicker(props: { projects: IssueProject[]; connected: boolean; send: (cmd: ClientCommand) => boolean | void; onClose: () => void }) {
  const [key, setKey] = useState(props.projects[0]?.key ?? "");
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState<number[]>([]);
  const [busy, setBusy] = useState<"list" | "add" | null>(null);
  const project = props.projects.find((p) => p.key === key) ?? props.projects[0];
  const last = useSyncExternalStore(issuesStore.subscribe, issuesStore.get, issuesStore.get);
  const event = last && last.sessionId === project?.sessionId ? last.event : null;

  const load = (q: string) => {
    if (project && props.send({ type: "list-issues", sessionId: project.sessionId, ...(q.trim() ? { search: q.trim() } : {}) }) !== false) setBusy("list");
  };
  useEffect(() => {
    issuesStore.clear();
    setChosen([]);
    setSearch("");
    if (props.connected) load("");
  }, [project?.key, props.connected]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!event) return;
    setBusy(null);
    // رد إضافة سابقة ما يقفل نافذة انفتحت بعدها
    if (busy === "add" && event.added !== undefined && !event.error) props.onClose();
  }, [event]); // eslint-disable-line react-hooks/exhaustive-deps

  const taken = (n: number) => project?.tasks.some((t) => t.issue?.number === n && t.issue.repo.toLowerCase() === event?.repo?.toLowerCase()) ?? false;
  const issues = event?.issues ?? [];
  const picked = chosen.filter((n) => !taken(n));
  return (
    <Modal title={tx("مهام من GitHub Issues", "Tasks from GitHub Issues")} onClose={props.onClose} className="agent-settings issues-picker">
      <div className="modal-body">
        {props.projects.length > 1 && (
          <label className="field">
            <span>{tx("المشروع", "Project")}</span>
            <select value={project?.key} onChange={(e) => setKey(e.target.value)}>
              {props.projects.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
            </select>
          </label>
        )}
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            load(search);
          }}
        >
          <input type="search" className="input" dir={search ? "auto" : undefined} maxLength={200} aria-label={tx("ابحث في الـ Issues", "Search issues")} placeholder={tx("ابحث واضغط Enter", "Search and press Enter")} value={search} onChange={(e) => setSearch(e.target.value)} />
        </form>
        {event?.error && <p className="form-error" role="alert">{serverText(event.error)}</p>}
        <div className="issues-list" aria-busy={busy === "list"}>
          {busy === "list" && <p className="muted" role="status">{tx("نجيب الـ Issues…", "Loading issues…")}</p>}
          {!busy && event && !event.error && !issues.length && <p className="muted">{tx("ما فيه Issues مفتوحة.", "No open issues.")}</p>}
          {busy !== "list" && issues.map((i) => {
            const have = taken(i.number);
            return (
              <label key={i.number} className="check-row">
                <input type="checkbox" checked={have || chosen.includes(i.number)} disabled={have} onChange={() => setChosen((c) => (c.includes(i.number) ? c.filter((n) => n !== i.number) : [...c, i.number]))} />
                <span className="grow">
                  <strong><bdi>{i.title}</bdi></strong>
                  <small className="muted"><bdi dir="ltr">#{i.number}{i.author && ` · ${i.author}`}{i.labels.length > 0 && ` · ${i.labels.join(", ")}`}</bdi></small>
                </span>
                {have && <small className="muted">{tx("مضافة", "Added")}</small>}
              </label>
            );
          })}
        </div>
      </div>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={props.onClose}>{tx("إلغاء", "Cancel")}</button>
        <button
          type="button"
          className="btn primary"
          disabled={!picked.length || !!busy || !props.connected}
          onClick={() => project && props.send({ type: "add-issues", sessionId: project.sessionId, numbers: picked }) !== false && setBusy("add")}
        >
          {busy === "add" ? tx("نضيفها…", "Adding…") : picked.length > 1 ? tx(`أضف ${picked.length} مهام`, `Add ${picked.length} tasks`) : tx("أضف المهمة", "Add task")}
        </button>
      </div>
    </Modal>
  );
}
