import { useEffect, useRef, useState } from "react";
import { parseGithubRepoInput, type ClientCommand, type ManagedCloneState, type ProjectEntry } from "@seework/shared";
import { sizeLabel, type GithubState } from "./githubModel";

type Send = (c: ClientCommand) => unknown;

/**
 * «إضافة من رابط GitHub»: لوحة منسدلة تحت الزر (بلا نافذة): حقل الرابط وزر «تحميل».
 * «تحميل» يتحقق من الرابط عبر gh ثم يبدأ النسخة المُدارة مباشرة، بشريط تقدّم أخضر ونص حالة، والأخطاء داخل اللوحة.
 */
export function GithubLinkAdd(props: {
  github: GithubState;
  managedClones?: Record<string, ManagedCloneState>;
  projects: ProjectEntry[];
  connected: boolean;
  send: Send;
  onClose: () => void;
  /** فتح مشروع موجود */
  onOpen: (p: ProjectEntry) => void;
}) {
  const { send } = props;
  const [input, setInput] = useState("");
  const [reqId, setReqId] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  /** المستودع اللي بدأنا نسخه من هذي اللوحة (ما نبدأ مرتين لنفس الرد) */
  const started = useRef<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);

  const answer = reqId ? props.github.links[reqId] : undefined;
  const repo = answer?.repo;
  const resolving = !!reqId && !answer;

  const key = repo?.nameWithOwner.toLowerCase();
  const clone = key ? props.managedClones?.[key] : undefined;
  const existing = repo ? props.projects.find((p) => p.key === repo.localKey || p.github?.id === repo.id || p.managed?.repo.toLowerCase() === key) : undefined;
  const added = existing ?? (clone?.state === "done" ? props.projects.find((p) => clone.dir && p.dir === clone.dir) : undefined);
  const running = clone?.state === "running";

  // الرابط انحل: نبدأ التنزيل مباشرة (إلا لو المشروع موجود)
  useEffect(() => {
    if (!repo || !reqId || existing || started.current === reqId) return;
    started.current = reqId;
    void send({ type: "github-managed-clone", repo: repo.nameWithOwner });
  }, [repo, reqId, existing]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = (value = input) => {
    const parsed = parseGithubRepoInput(value);
    if (!parsed) {
      setReqId(null);
      return setLocalError("الرابط غير مفهوم. اكتب https://github.com/owner/repo أو owner/repo أو git@github.com:owner/repo.git");
    }
    setLocalError(null);
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    setReqId(id);
    void send({ type: "github-link-resolve", reqId: id, input: parsed.full });
  };

  const error = localError ?? answer?.error ?? (clone?.state === "failed" ? (clone.error ?? "فشل النسخ") : null);
  const pct = Math.max(0, Math.min(100, clone?.percent ?? 0));
  const busy = resolving || running;
  const status = resolving
    ? "جاري التحقق من المستودع…"
    : running
      ? `جاري التنزيل… ${pct}%${clone?.sizeBytes ? ` من ${sizeLabel(clone.sizeBytes)}` : ""}`
      : added
        ? existing
          ? "المشروع موجود عندك."
          : "تمّ التنزيل وانضاف المشروع."
        : null;

  return (
    <div className="pj-pop gh-pop" role="dialog" aria-label="إضافة من رابط GitHub">
      <form
        className="gh-pop-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) load();
        }}
      >
        <input
          ref={field}
          type="text"
          dir="ltr"
          spellCheck={false}
          autoComplete="off"
          aria-label="رابط المستودع أو owner/repo"
          placeholder="https://github.com/owner/repo"
          value={input}
          disabled={busy}
          onChange={(e) => {
            setInput(e.target.value);
            setLocalError(null);
            setReqId(null);
          }}
          onPaste={(e) => {
            const text = e.clipboardData.getData("text");
            if (parseGithubRepoInput(text)) {
              e.preventDefault();
              setInput(text.trim());
              load(text);
            }
          }}
        />
        <button type="submit" className={`btn small primary ${resolving ? "is-loading" : ""}`} disabled={!props.connected || busy || !input.trim()}>
          تحميل
        </button>
      </form>

      {(busy || status) && (
        <div className="gh-pop-status" role="status">
          {(running || resolving) && (
            <div className="gh-progress" role="progressbar" aria-label="تقدّم التنزيل" aria-valuemin={0} aria-valuemax={100} aria-valuenow={running ? pct : undefined}>
              <span className={resolving ? "indeterminate" : undefined} style={running ? { inlineSize: `${pct}%` } : undefined} />
            </div>
          )}
          <div className="gh-pop-line">
            <span>{status}</span>
            {running && repo && (
              <button type="button" className="link-btn" onClick={() => void send({ type: "github-managed-cancel", repo: repo.nameWithOwner })}>
                إلغاء
              </button>
            )}
            {added && (
              <button type="button" className="btn primary small" onClick={() => props.onOpen(added)}>
                {existing ? "الانتقال للمشروع" : "فتح المشروع"}
              </button>
            )}
          </div>
        </div>
      )}

      {clone?.state === "confirm" && repo && (
        <p className="gh-pop-line">
          <span className="muted">المستودع كبير{clone.sizeBytes ? ` (${sizeLabel(clone.sizeBytes)})` : ""}.</span>
          <button type="button" className="btn primary small" onClick={() => void send({ type: "github-managed-clone", repo: repo.nameWithOwner, confirmLarge: true })}>
            متابعة التنزيل
          </button>
        </p>
      )}

      {error && (
        <p className="gh-pop-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
