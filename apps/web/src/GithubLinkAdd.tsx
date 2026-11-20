import { useEffect, useRef, useState } from "react";
import { parseGithubRepoInput, type ClientCommand, type ManagedCloneState, type ProjectEntry, type RepoPermission } from "@kecode/shared";
import { Modal } from "./Modal";
import { sizeLabel, type GithubState } from "./githubModel";

type Send = (c: ClientCommand) => unknown;

const PERMISSION_LABEL: Record<RepoPermission, string> = { admin: "مدير", maintain: "صيانة", write: "كتابة", triage: "فرز", read: "قراءة", none: "بدون صلاحية" };

/** «إضافة من رابط GitHub»: لصق رابط → تحقق وجلب بيانات عبر gh → معاينة → «إضافة» تبدأ النسخة المُدارة بتقدّم */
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
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);

  const answer = reqId ? props.github.links[reqId] : undefined;
  const repo = answer?.repo;
  const checking = !!reqId && !answer;

  const check = (value = input) => {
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

  const key = repo?.nameWithOwner.toLowerCase();
  const clone = key ? props.managedClones?.[key] : undefined;
  const existing = repo ? props.projects.find((p) => p.key === repo.localKey || p.github?.id === repo.id || p.managed?.repo.toLowerCase() === key) : undefined;
  const added = existing ?? (clone?.state === "done" ? props.projects.find((p) => clone.dir && p.dir === clone.dir) : undefined);
  const running = clone?.state === "running";
  const error = localError ?? answer?.error;

  return (
    <Modal title="إضافة من رابط GitHub" onClose={props.onClose} className="gh-import">
      <div className="modal-body">
        <form
          className="gh-bar"
          onSubmit={(e) => {
            e.preventDefault();
            check();
          }}
        >
          <label className="field compact" style={{ flex: 1 }}>
            <span>رابط المستودع أو owner/repo</span>
            <input
              ref={field}
              type="text"
              dir="ltr"
              spellCheck={false}
              autoComplete="off"
              placeholder="https://github.com/owner/repo"
              value={input}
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
                  check(text);
                }
              }}
            />
          </label>
          <button type="submit" className={`btn small primary ${checking ? "is-loading" : ""}`} disabled={!props.connected || checking || !input.trim()}>
            تحقق
          </button>
        </form>

        {error && (
          <p className="card-note" role="alert">
            {error}
          </p>
        )}

        {repo && (
          <div className="card pj-card gh-preview" aria-label={repo.nameWithOwner}>
            <div className="pj-head">
              <h2 className="pj-name">
                <bdi dir="ltr">{repo.nameWithOwner}</bdi>
              </h2>
              <span className="badge tone-neutral">{repo.isPrivate ? "خاص" : "عام"}</span>
              {!repo.canPush && (
                <span className="badge tone-warning" title="ما عندك صلاحية دفع: الـ PR يطلع عبر fork من حسابك">
                  للقراءة فقط
                </span>
              )}
            </div>
            {repo.description && <p className="muted gh-desc">{repo.description}</p>}
            <dl className="gh-meta">
              <div>
                <dt>المالك</dt>
                <dd>
                  <bdi dir="ltr">{repo.owner}</bdi>
                </dd>
              </div>
              {repo.defaultBranch && (
                <div>
                  <dt>الفرع الافتراضي</dt>
                  <dd>
                    <bdi dir="ltr" className="mono">
                      {repo.defaultBranch}
                    </bdi>
                  </dd>
                </div>
              )}
              <div>
                <dt>صلاحيتك</dt>
                <dd>{PERMISSION_LABEL[repo.permission]}</dd>
              </div>
            </dl>

            <div className="gh-repo-act">
              {added ? (
                <>
                  <span className="badge tone-success">{existing ? "موجود عندك" : "انضاف"}</span>
                  <button type="button" className="btn primary small" onClick={() => props.onOpen(added)}>
                    {existing ? "الانتقال للمشروع" : "فتح المشروع"}
                  </button>
                </>
              ) : running ? (
                <>
                  <progress max={100} value={clone?.percent ?? 0} aria-label={`نسخ ${repo.nameWithOwner}`} />
                  <bdi dir="ltr" className="mono">
                    {clone?.percent ?? 0}%
                  </bdi>
                  <button type="button" className="btn small" onClick={() => void send({ type: "github-managed-cancel", repo: repo.nameWithOwner })}>
                    إلغاء
                  </button>
                </>
              ) : clone?.state === "confirm" ? (
                <>
                  <span className="muted">المستودع كبير{clone.sizeBytes ? ` (${sizeLabel(clone.sizeBytes)})` : ""}.</span>
                  <button type="button" className="btn primary small" onClick={() => void send({ type: "github-managed-clone", repo: repo.nameWithOwner, confirmLarge: true })}>
                    متابعة النسخ
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className="btn primary small" disabled={!props.connected} onClick={() => void send({ type: "github-managed-clone", repo: repo.nameWithOwner })}>
                    إضافة
                  </button>
                  {clone?.state === "failed" && <span className="gh-err">{clone.error ?? "فشل النسخ"}</span>}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
