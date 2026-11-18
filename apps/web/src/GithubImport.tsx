import { useEffect, useMemo, useState } from "react";
import type { ClientCommand } from "@kecode/shared";
import { IconFolder, IconRetry, IconSearch } from "./icons";
import { Modal } from "./Modal";
import { agoLabel } from "./projectsModel";
import { cloneBusy, effectiveParent, filterRepos, type GithubState } from "./githubModel";

type Send = (c: ClientCommand) => unknown;

/** شرح التثبيت وتسجيل الدخول لما gh غير جاهز */
function Setup(props: { state: "missing" | "logged-out"; error?: string; checking: boolean; onRecheck: () => void }) {
  return (
    <div className="modal-body">
      {props.state === "missing" ? (
        <>
          <p>الاستيراد يعتمد على GitHub CLI (<bdi dir="ltr">gh</bdi>) وهو غير مثبّت على هذا الجهاز.</p>
          <p>ثبّته من الطرفية:</p>
          <pre className="gh-cmd" dir="ltr">winget install GitHub.cli</pre>
        </>
      ) : (
        <p>GitHub CLI مثبّت لكنك ما سجّلت دخول.</p>
      )}
      <p>{props.state === "missing" ? "بعدها سجّل الدخول:" : "سجّل الدخول من الطرفية:"}</p>
      <pre className="gh-cmd" dir="ltr">gh auth login</pre>
      <p className="muted">Kecode ما يخزّن توكن GitHub ولا يشوفه: gh يدير تسجيل الدخول بنفسه. بعد ما تخلص اضغط «إعادة الفحص».</p>
      {props.error && <p className="card-note">{props.error}</p>}
      <div>
        <button type="button" className="btn primary small" disabled={props.checking} onClick={props.onRecheck}>
          <IconRetry size={14} />
          إعادة الفحص
        </button>
      </div>
    </div>
  );
}

/** نافذة «استيراد من GitHub»: قائمة مستودعاتك ومنظماتك، وفتح المحلي أو نسخ الجديد */
export function GithubImport(props: {
  github: GithubState;
  send: Send;
  /** المجلد الأب المختار في هذه الجلسة (null = الافتراضي المحفوظ) */
  parent: string | null;
  onPickParent: () => void;
  onOpenLocal: (dir: string) => void;
  onClose: () => void;
}) {
  const { github, send } = props;
  const status = github.status;
  const [owner, setOwner] = useState("");
  const [query, setQuery] = useState("");
  const [checking, setChecking] = useState(true);
  const now = Date.now();

  useEffect(() => {
    send({ type: "github-status-get" });
  }, [send]);
  useEffect(() => setChecking(false), [status]);
  const ready = status?.state === "ready";
  useEffect(() => {
    if (ready) send({ type: "github-repos-get", ...(owner ? { owner } : {}) });
  }, [ready, owner, send]);

  const entry = github.repos[owner];
  const repos = useMemo(() => filterRepos(entry?.repos ?? [], query), [entry, query]);
  const parent = effectiveParent(props.parent, status);
  const owners = status?.state === "ready" ? [{ value: "", label: status.login ? `${status.login} (أنت)` : "حسابك" }, ...(status.orgs ?? []).map((o) => ({ value: o, label: o }))] : [];

  return (
    <Modal title="استيراد من GitHub" onClose={props.onClose} className="gh-import">
      {!status ? (
        <div className="modal-body">
          <p className="muted" role="status">جارٍ فحص GitHub CLI…</p>
        </div>
      ) : status.state !== "ready" ? (
        <Setup
          state={status.state}
          error={status.error}
          checking={checking}
          onRecheck={() => {
            setChecking(true);
            send({ type: "github-status-get" });
          }}
        />
      ) : (
        <div className="modal-body">
          <div className="gh-bar">
            <label className="field compact">
              <span>المالك</span>
              <select value={owner} onChange={(e) => setOwner(e.target.value)} aria-label="المالك">
                {owners.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="sb-search gh-search">
              <IconSearch size={13} />
              <span className="sr-only">بحث في المستودعات</span>
              <input type="search" placeholder="ابحث في المستودعات" value={query} onChange={(e) => setQuery(e.target.value)} />
            </label>
          </div>
          <div className="gh-parent">
            <IconFolder size={14} />
            <span className="muted">النسخ إلى:</span>
            <bdi dir="ltr" className="mono gh-parent-path" title={parent || undefined}>
              {parent || "لم يُختر مجلد بعد"}
            </bdi>
            <button type="button" className="btn small" onClick={props.onPickParent}>
              اختيار…
            </button>
          </div>

          {entry?.error && <p className="card-note" role="alert">{entry.error}</p>}
          {!entry && <p className="muted" role="status">جارٍ جلب المستودعات…</p>}
          {entry && !entry.error && repos.length === 0 && <p className="muted">{query.trim() ? "ما فيه مستودعات تطابق البحث." : "ما فيه مستودعات."}</p>}

          <ul className="gh-list">
            {repos.map((r) => {
              const c = github.clones[r.nameWithOwner];
              const busy = cloneBusy(c);
              return (
                <li key={r.nameWithOwner} className="gh-repo">
                  <div className="gh-repo-main">
                    <bdi dir="ltr" className="mono gh-repo-name">
                      {r.nameWithOwner}
                    </bdi>
                    <span className="badge tone-neutral">{r.isPrivate ? "خاص" : "عام"}</span>
                    {r.defaultBranch && (
                      <bdi dir="ltr" className="mono muted">
                        {r.defaultBranch}
                      </bdi>
                    )}
                    {r.updatedAt > 0 && <span className="muted">تحديث {agoLabel(r.updatedAt, now)}</span>}
                  </div>
                  {r.description && <p className="muted gh-desc">{r.description}</p>}
                  <div className="gh-repo-act">
                    {r.localDir ? (
                      <>
                        <span className="badge tone-success">موجود محلياً</span>
                        <button type="button" className="btn small" onClick={() => props.onOpenLocal(r.localDir!)}>
                          فتح المشروع
                        </button>
                      </>
                    ) : busy ? (
                      <>
                        <progress max={100} value={c?.percent ?? 0} aria-label={`نسخ ${r.nameWithOwner}`} />
                        <bdi dir="ltr" className="mono">
                          {c?.percent ?? 0}%
                        </bdi>
                        <button type="button" className="btn small" onClick={() => send({ type: "github-clone-cancel", id: c!.id })}>
                          إلغاء
                        </button>
                      </>
                    ) : (
                      <>
                        {c?.state === "done" && <span className="badge tone-success">تم النسخ</span>}
                        {c?.state === "failed" && <span className="gh-err" role="alert">{c.error}</span>}
                        {c?.state === "cancelled" && <span className="muted">أُلغي النسخ</span>}
                        {c?.state !== "done" && (
                          <button type="button" className="btn primary small" disabled={!parent} title={parent ? undefined : "اختر مجلد النسخ أولاً"} onClick={() => send({ type: "github-clone", repo: r.nameWithOwner, parent })}>
                            نسخ
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Modal>
  );
}
