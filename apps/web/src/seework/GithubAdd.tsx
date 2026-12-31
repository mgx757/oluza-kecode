import { useEffect, useRef, useState } from "react";
import { checkCloneFolderName, repoNameFromUrl, validateRepoUrl, type ClientCommand } from "@seework/shared";
import { defaultCloneParent, newCloneId, saveCloneParent } from "../CloneDialog";
import { composerText as tx, serverText } from "../composerLocale";
import type { CloneState } from "../useServer";
import { GithubMark } from "../icons";
import { INK, LINE, MUTED } from "./artkClasses";
import { Ms } from "./Ms";
import { L } from "./strings";

export interface CloneTools {
  connected: boolean;
  send: (cmd: ClientCommand) => boolean;
  clones: Record<string, CloneState>;
  /** آخر رد من نافذة اختيار المجلد */
  nativeFolder: { path: string | null; error?: string; at: number } | null;
  onDone: (path: string) => void;
}

/** رابط صفحة في GitHub (بدون https، أو صفحة فرع أو ملف) يصير رابط المستودع نفسه */
export function repoUrl(text: string): string {
  const m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)/i.exec(text.trim());
  return m ? `https://github.com/${m[1]}/${m[2]}` : text.trim();
}

/** التنزيل الشغّال: يبقى لو طلعت من صفحة المشاريع ورجعت. asked = انفتحت له نافذة اختيار المجلد */
let current: { id: string; url: string; asked: boolean } | null = null;

const BTN = "shrink-0 inline-flex size-8 items-center justify-center rounded-lg transition-colors duration-state-change disabled:opacity-40";
const QUIET = `${BTN} ${MUTED} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high`;
const GREEN = `${BTN} text-success hover:bg-success/10`;

/** زر الربط يفتح جنبه خانة الرابط وزر التنزيل. بعد ما ينزل المستودع تختار وين ينحفظ */
export function GithubAdd(props: CloneTools) {
  const { clones, connected, nativeFolder, send } = props;
  const [open, setOpen] = useState(!!current);
  const [url, setUrl] = useState(current?.url ?? "");
  const [id, setId] = useState(current?.id ?? null);
  const [error, setError] = useState<string | null>(null);
  const [pickAt, setPickAt] = useState(0);
  /** خطأ النقل اللي شافه وضغط بعده «اختر المجلد» */
  const [seen, setSeen] = useState<CloneState | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const st = id ? clones[id] : undefined;
  const busy = st?.state === "running" || st?.state === "placing";
  const staged = st?.state === "staged";

  const drop = (why: string | null) => {
    current = null;
    setId(null);
    setError(why);
  };
  const pick = () => {
    const at = Date.now();
    const initial = defaultCloneParent();
    if (current) current.asked = true;
    setSeen(st ?? null);
    if (send({ type: "pick-folder-native", ...(initial ? { initial } : {}) })) setPickAt(at);
  };

  useEffect(() => {
    if (open && !id) input.current?.focus();
  }, [open, id]);
  useEffect(() => {
    if (st?.state === "done") {
      drop(null);
      setOpen(false);
      setUrl("");
      props.onDone(st.path);
    } else if (st?.state === "failed") drop(st.cancelled ? null : st.error);
    else if (staged && !current?.asked) pick();
  }, [st]); // eslint-disable-line react-hooks/exhaustive-deps
  // الخادم يحذف التنزيل لو انقطع اتصال صاحبه
  useEffect(() => {
    if (!connected && id) drop(tx("انقطع الاتصال. نزّله من جديد", "The connection dropped. Download it again"));
  }, [connected]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!pickAt || !nativeFolder || nativeFolder.at < pickAt) return;
    setPickAt(0);
    if (!id || !staged) return;
    if (nativeFolder.path) {
      saveCloneParent(nativeFolder.path);
      send({ type: "place-clone", cloneId: id, parent: nativeFolder.path });
    } else if (nativeFolder.error) setError(tx("تعذّر فتح نافذة اختيار المجلد. حاول مرة أخرى", "Couldn't open the folder picker. Try again"));
  }, [nativeFolder]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = () => {
    const v = validateRepoUrl(repoUrl(url));
    if (!v.ok) return setError(v.error);
    const name = repoNameFromUrl(v.url);
    const bad = checkCloneFolderName(name);
    if (bad) return setError(bad);
    const next = newCloneId();
    if (!send({ type: "clone-repo", cloneId: next, url: v.url, parent: "", name, stage: true })) return;
    current = { id: next, url, asked: false };
    setError(null);
    setId(next);
  };
  const cancel = () => {
    if (!id) {
      setError(null);
      return setOpen(false);
    }
    send({ type: "cancel-clone", cloneId: id });
    // التنزيل الشغّال يرد بـ clone-failed لما يوقف؛ اللي خلص ينحذف بدون رد
    if (staged) drop(null);
  };

  const box = useRef<HTMLDivElement>(null);
  // الضغط برا يقفل الخانة؛ التنزيل الشغّال ما يوقف
  useEffect(() => {
    if (!open || id) return;
    const away = (e: PointerEvent) => {
      if (box.current?.contains(e.target as Node)) return;
      setError(null);
      setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open, id]);

  const pct = st?.state === "running" ? st.percent : null;
  const note = st?.state === "running" ? `${serverText(st.phase) || tx("جارٍ التنزيل…", "Downloading…")}`
    : st?.state === "placing" ? tx("جارٍ نقله إلى المجلد…", "Moving it to the folder…")
    : staged ? (pickAt ? tx("نزل. اختر أين تحفظه", "Downloaded. Choose where to save it") : tx("نزل، وبقي أن تختار أين تحفظه", "Downloaded. You still need to choose where to save it")) : null;
  const problem = (staged && st !== seen && st.error) || error;
  return (
    <div ref={box} className="gh-box">
      <button type="button" title={L.connectGithub} aria-label={L.connectGithub} aria-expanded={open} disabled={!!id} onClick={() => { setError(null); setOpen((v) => !v); }} className="gh-connect gh-live">
        <span className="gh-connect-in"><GithubMark size={17} /><span>{L.connectGithub}</span></span>
      </button>
      {open && (
        <form onSubmit={(e) => { e.preventDefault(); if (!id) start(); }} onKeyDown={(e) => { if (e.key === "Escape" && !id) cancel(); }} className="gh-form">
          <input ref={input} type="text" inputMode="url" dir="ltr" autoComplete="off" spellCheck={false} aria-label={L.githubLink} placeholder="https://github.com/owner/repo" value={url} disabled={!!id} aria-invalid={!!problem} aria-describedby={problem || note ? "github-add-note" : undefined} onChange={(e) => { setUrl(e.target.value); setError(null); }} className={`gh-input font-mono text-mono-sm ${INK}`} />
          {staged ? (
            <button type="button" title={tx("اختر المجلد", "Choose the folder")} aria-label={tx("اختر المجلد", "Choose the folder")} disabled={pickAt > 0} onClick={() => { setError(null); pick(); }} className={GREEN}><Ms n="folder_open" className="text-icon-lg" /></button>
          ) : !busy && (
            <button type="submit" title={tx("نزّل المشروع", "Download the project")} aria-label={tx("نزّل المشروع", "Download the project")} disabled={!url.trim() || !connected} className={GREEN}><Ms n="download" className="text-icon-lg" /></button>
          )}
          {id && st?.state !== "placing" && (
            <button type="button" title={staged ? tx("احذف التنزيل", "Discard the download") : tx("أوقف التنزيل", "Stop the download")} aria-label={staged ? tx("احذف التنزيل", "Discard the download") : tx("أوقف التنزيل", "Stop the download")} onClick={cancel} className={QUIET}><Ms n={staged ? "delete" : "stop"} className="text-icon-lg" /></button>
          )}
          {(problem || note) && (
            <div id="github-add-note" role={problem ? "alert" : "status"} className={`absolute top-full start-0 z-bar mt-1 w-72 max-w-full rounded-lg border ${LINE} bg-light-surface-container-lowest dark:bg-dark-surface-container-low px-gutter-sm py-gutter-xs shadow-lg font-label text-label-sm [overflow-wrap:anywhere] ${problem ? "text-light-error dark:text-dark-error" : MUTED}`}>
              {problem ? serverText(problem) : (
                <>
                  <span className="flex justify-between gap-gutter-sm">{note}{pct !== null && <bdi dir="ltr" className="tabular-nums">{pct}%</bdi>}</span>
                  {busy && <span className="mt-1 block h-1 overflow-hidden rounded-full bg-light-surface-container-high dark:bg-dark-surface-container-high"><i className={`block h-full rounded-full bg-success ${pct === null ? "motion-safe:animate-pulse" : ""}`} style={{ inlineSize: `${pct ?? 100}%` }} /></span>}
                </>
              )}
            </div>
          )}
        </form>
      )}
    </div>
  );
}
