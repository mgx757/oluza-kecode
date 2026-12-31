import { useEffect, useId, useRef, useState } from "react";
import { checkCloneBranch, checkCloneFolderName, repoNameFromUrl, validateRepoUrl, type ClientCommand } from "@seework/shared";
import { IconClone, IconFolder } from "./icons";
import { Modal } from "./Modal";
import { composerText as tx, serverText } from "./composerLocale";
import { lsGet, lsSet } from "./sessionUi";
import type { CloneState } from "./useServer";

const PARENT_KEY = "seework.cloneParent";

/** المجلد الأب الافتراضي: آخر مجلد استنسخنا فيه، وإلا المجلد اللي فوق آخر مشروع انفتح */
export function defaultCloneParent(): string {
  const saved = lsGet(PARENT_KEY);
  if (saved) return saved;
  const last = (lsGet("seework.cwd") ?? "").replace(/[\\/]+$/, "");
  const cut = Math.max(last.lastIndexOf("\\"), last.lastIndexOf("/"));
  if (cut <= 0) return "";
  const parent = last.slice(0, cut);
  // C: وحدها تصير C:\ (جذر القرص)
  return /^[a-zA-Z]:$/.test(parent) ? `${parent}\\` : parent;
}

export const saveCloneParent = (dir: string) => lsSet(PARENT_KEY, dir);
export const newCloneId = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/**
 * «استنساخ من Git…»: الرابط والمجلد الأب والاسم والفرع، ثم تقدّم git clone مع زر إيقاف.
 * الدخول من git المستخدم نفسه؛ ما نطلب كلمة مرور ولا رمز. بعد النجاح onDone (والواجهة تعرض نافذة الثقة قبل أول جلسة).
 */
export function CloneDialog(props: {
  connected: boolean;
  send: (cmd: ClientCommand) => boolean;
  clones: Record<string, CloneState>;
  /** آخر رد من نافذة اختيار المجلد الأصلية */
  nativeFolder: { path: string | null; error?: string; at: number } | null;
  onDone: (path: string) => void;
  onClose: () => void;
}) {
  const ids = { url: useId(), parent: useId(), name: useId(), branch: useId() };
  const [url, setUrl] = useState("");
  const [parent, setParent] = useState(defaultCloneParent);
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [branch, setBranch] = useState("");
  const [touched, setTouched] = useState(false);
  const [cloneId, setCloneId] = useState<string | null>(null);
  const [pickAt, setPickAt] = useState(0);
  const [pickError, setPickError] = useState<string | null>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  const doneRef = useRef(false);

  const st = cloneId ? props.clones[cloneId] : undefined;
  const running = st?.state === "running";

  useEffect(() => urlRef.current?.focus(), []);

  // الاسم يتعبّى من الرابط لين يعدّله المستخدم
  useEffect(() => {
    if (!nameEdited) setName(repoNameFromUrl(url));
  }, [url, nameEdited]);

  // رد نافذة اختيار المجلد (اللي طلبناها نحن فقط)
  useEffect(() => {
    if (!pickAt || !props.nativeFolder || props.nativeFolder.at < pickAt) return;
    setPickAt(0);
    if (props.nativeFolder.path) {
      setParent(props.nativeFolder.path);
      setPickError(null);
    } else if (props.nativeFolder.error) setPickError(tx("تعذّر فتح نافذة اختيار المجلد. اكتب المسار بنفسك.", "Couldn't open the folder picker. Type the path yourself."));
  }, [props.nativeFolder]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (st?.state !== "done" || doneRef.current) return;
    doneRef.current = true;
    props.onDone(st.path);
  }, [st]); // eslint-disable-line react-hooks/exhaustive-deps

  const urlCheck = validateRepoUrl(url);
  const urlError = touched && !urlCheck.ok ? urlCheck.error : null;
  const nameError = touched ? checkCloneFolderName(name) : null;
  const branchError = checkCloneBranch(branch);
  const parentError = touched && !parent.trim() ? tx("اختر المجلد الذي سيوضع فيه المشروع.", "Choose the folder the project goes into.") : null;

  const pick = () => {
    setPickError(null);
    const at = Date.now();
    if (props.send({ type: "pick-folder-native", ...(parent.trim() ? { initial: parent.trim() } : {}) })) setPickAt(at);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!urlCheck.ok || checkCloneFolderName(name) || branchError || !parent.trim() || !props.connected) return;
    const id = newCloneId();
    saveCloneParent(parent.trim());
    doneRef.current = false;
    setCloneId(id);
    props.send({ type: "clone-repo", cloneId: id, url: urlCheck.url, parent: parent.trim(), name, ...(branch.trim() ? { branch: branch.trim() } : {}) });
  };

  const cancel = () => {
    if (cloneId && running) props.send({ type: "cancel-clone", cloneId });
  };
  // الإغلاق وسط الاستنساخ يوقفه (ما نخلي git شغّال بلا نافذة)
  const close = () => {
    cancel();
    props.onClose();
  };

  const pct = running ? st.percent : null;
  return (
    <Modal title={tx("استنساخ من Git", "Clone from Git")} onClose={close} className="clone-dialog">
      <form onSubmit={submit} noValidate>
        <div className="modal-body">
          <div className="field">
            <label className="field-label" htmlFor={ids.url}>
              {tx("رابط المستودع", "Repository URL")}
            </label>
            <input
              ref={urlRef}
              id={ids.url}
              className="input mono"
              dir="ltr"
              type="text"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://github.com/owner/repo.git"
              value={url}
              disabled={running}
              aria-invalid={!!urlError}
              aria-describedby={urlError ? `${ids.url}-err` : `${ids.url}-hint`}
              onChange={(e) => setUrl(e.target.value)}
              onBlur={() => url && setTouched(true)}
            />
            {urlError ? (
              <small id={`${ids.url}-err`} className="form-error">
                {serverText(urlError)}
              </small>
            ) : (
              <small id={`${ids.url}-hint`} className="muted">
                <bdi dir="ltr">https://…</bdi> {tx("أو", "or")} <bdi dir="ltr">git@host:owner/repo.git</bdi>
              </small>
            )}
          </div>

          <div className="field">
            <label className="field-label" htmlFor={ids.parent}>
              {tx("المجلد الأب", "Parent folder")}
            </label>
            <div className="clone-row">
              <input id={ids.parent} className="input mono" dir="ltr" type="text" autoComplete="off" spellCheck={false} placeholder="D:\projects" value={parent} disabled={running} aria-invalid={!!parentError} onChange={(e) => setParent(e.target.value)} />
              <button type="button" className="btn" disabled={running || !props.connected || pickAt > 0} onClick={pick}>
                <IconFolder size={16} />
                {pickAt > 0 ? "…" : tx("اختيار…", "Choose…")}
              </button>
            </div>
            {(parentError || pickError) && <small className="form-error">{parentError ?? serverText(pickError)}</small>}
          </div>

          <div className="clone-two">
            <div className="field">
              <label className="field-label" htmlFor={ids.name}>
                {tx("اسم المجلد", "Folder name")}
              </label>
              <input
                id={ids.name}
                className="input mono"
                dir="ltr"
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={name}
                disabled={running}
                aria-invalid={!!nameError}
                onChange={(e) => {
                  setNameEdited(true);
                  setName(e.target.value);
                }}
              />
              {nameError && <small className="form-error">{serverText(nameError)}</small>}
            </div>
            <div className="field">
              <label className="field-label" htmlFor={ids.branch}>
                {tx("الفرع", "Branch")} <span className="muted">{tx("(اختياري)", "(optional)")}</span>
              </label>
              <input id={ids.branch} className="input mono" dir="ltr" type="text" autoComplete="off" spellCheck={false} placeholder={tx("الافتراضي", "Default")} value={branch} disabled={running} aria-invalid={!!branchError} onChange={(e) => setBranch(e.target.value)} />
              {branchError && <small className="form-error">{serverText(branchError)}</small>}
            </div>
          </div>

          {running && (
            <div className="clone-progress" role="status" aria-live="polite">
              <div className="clone-progress-top">
                <span>{serverText(st.phase) || tx("جارٍ الاستنساخ…", "Cloning…")}</span>
                {pct !== null && (
                  <span className="mono" dir="ltr">
                    {pct}%
                  </span>
                )}
              </div>
              <span className={`plan-bar ${pct === null ? "indeterminate" : ""}`} role="progressbar" aria-label={tx("تقدّم الاستنساخ", "Clone progress")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
                <i style={{ inlineSize: `${pct ?? 30}%` }} />
              </span>
              {st.line && (
                <bdi className="clone-line mono" dir="ltr" title={st.line}>
                  {st.line}
                </bdi>
              )}
            </div>
          )}
          {st?.state === "failed" && !st.cancelled && (
            <p className="form-error" role="alert">
              {serverText(st.error)}
            </p>
          )}
          {st?.state === "failed" && st.cancelled && <p className="muted small-text">{serverText(st.error)}</p>}

          <p className="muted small-text">{tx("يتم الدخول إلى المستودعات الخاصة عبر git على جهازك (مدير بيانات الاعتماد أو مفاتيح SSH). لا يطلب SeeWork كلمة المرور ولا يحفظها. المستودع الجديد غير موثوق، وسنسألك عنه قبل أول جلسة.", "Access to private repositories comes from git on your device (credential manager or SSH keys). SeeWork never asks for or stores your password. The new repository is untrusted, and you'll be asked about it before the first session.")}</p>
        </div>
        <footer className="modal-foot">
          {running ? (
            <button type="button" className="btn danger" onClick={cancel}>
              {tx("إيقاف الاستنساخ", "Stop cloning")}
            </button>
          ) : (
            <>
              <button type="button" className="btn" onClick={close}>
                {tx("إلغاء", "Cancel")}
              </button>
              <button type="submit" className="btn primary" disabled={!props.connected || st?.state === "done"}>
                <IconClone size={16} />
                {tx("استنساخ", "Clone")}
              </button>
            </>
          )}
        </footer>
      </form>
    </Modal>
  );
}
