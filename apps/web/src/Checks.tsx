import { useContext, useEffect, useState } from "react";
import { MAX_CHECK_COMMANDS, type CheckRun, type ChecksRunning, type ClientCommand, type SessionStatus } from "@kecode/shared";
import { isBusy } from "./sessionUi";
import { ActionLock } from "./Chat";
import { Modal } from "./Modal";
import { IconCheck, IconSettings, IconStop, IconWarn } from "./icons";
import { composerText as tx, serverText } from "./composerLocale";
import type { ChecksConfigInfo, FeedItem } from "./useServer";

/** آخر جزء من مخرجات الأمر الفاشل اللي نرسله للوكيل */
export const FAILURE_OUTPUT_CHARS = 3000;

const tail = (s: string, n: number) => (s.length > n ? `…\n${s.slice(s.length - n)}` : s);

/** نص «أرسل الفشل للوكيل»: الأوامر اللي فشلت وآخر جزء من مخرجاتها، بلغة الواجهة */
export function failurePrompt(results: readonly CheckRun[]): string {
  const failed = results.filter((r) => !r.ok && !r.message?.startsWith("ما انشغّل"));
  const parts = failed.map((r) => {
    const status = r.code !== undefined ? tx(`الكود ${r.code}`, `exit code ${r.code}`) : (r.message ?? tx("فشل", "failed"));
    return `$ ${r.command} (${status})\n\`\`\`\n${tail(r.output.trim(), FAILURE_OUTPUT_CHARS) || tx("(بدون مخرجات)", "(no output)")}\n\`\`\``;
  });
  return `${tx("فشلت فحوص المشروع بعد التغييرات. صلّحها وشغّلها مرة ثانية للتأكد:", "The project checks failed after the changes. Please fix them, then run them again to confirm:")}\n\n${parts.join("\n\n")}`;
}

/** بطاقة نتيجة «شغّل الفحوص»: كل أمر بنتيجته ومخرجاته، وزر يرسل الفشل للوكيل */
export function ChecksCard({ item, sessionId, running, send }: { item: Extract<FeedItem, { kind: "checks" }>; sessionId: string; running?: boolean; send: (cmd: ClientCommand) => boolean | void }) {
  const lock = useContext(ActionLock);
  const [sent, setSent] = useState(false);
  const failed = item.results.filter((r) => !r.ok).length;
  return (
    <article className={`edit-card checks ${item.ok ? "approved" : "rejected"}`}>
      <header className="edit-head">
        <span className="muted">{item.ok ? <IconCheck size={16} /> : <IconWarn size={16} />}</span>
        <strong className="edit-path">
          {item.ok ? tx("نجحت الفحوص", "Checks passed") : tx(`فشل ${failed} من ${item.results.length} فحوص`, `${failed} of ${item.results.length} checks failed`)}
        </strong>
        {item.auto && <span className="muted small-text">{tx("تلقائي بعد الدور", "automatic after the turn")}</span>}
        {item.agent && <span className="muted small-text">{tx("طلبها الوكيل", "run by the agent")}</span>}
        <span className={`edit-state ${item.ok ? "approved" : "rejected"}`}>{item.ok ? tx("نجاح", "Passed") : tx("فشل", "Failed")}</span>
      </header>
      <ul className="checks-list">
        {item.results.map((r, i) => (
          <li key={i} className={r.ok ? "ok" : "bad"}>
            <details open={!r.ok && !!r.output}>
              <summary>
                <span className="checks-mark" aria-hidden="true">{r.ok ? "✓" : "✗"}</span>
                <bdi dir="ltr" className="mono">
                  {r.command}
                </bdi>
                {r.code !== undefined && !r.ok && <span className="muted small-text"> · {tx(`الكود ${r.code}`, `exit ${r.code}`)}</span>}
                {r.message && <span className="muted small-text"> · {serverText(r.message)}</span>}
              </summary>
              {r.output ? (
                <pre className="tool-input install-output" dir="ltr">
                  {r.output}
                </pre>
              ) : (
                <p className="muted small-text">{tx("بدون مخرجات.", "No output.")}</p>
              )}
            </details>
          </li>
        ))}
      </ul>
      {!item.ok && !item.agent && (
        <footer className="checks-foot">
          <button
            type="button"
            className="btn small"
            disabled={!!lock || running || sent}
            title={lock ?? (running ? tx("انتظر نهاية الدور", "Wait for the turn to end") : undefined)}
            onClick={() => {
              if (send({ type: "prompt", sessionId, text: failurePrompt(item.results) }) !== false) setSent(true);
            }}
          >
            {sent ? tx("انرسل للوكيل", "Sent to the agent") : tx("أرسل الفشل للوكيل", "Send failure to the agent")}
          </button>
        </footer>
      )}
    </article>
  );
}

/** زر «شغّل الفحوص» (وإيقافها وإعدادها) تحت آخر دور */
export function ChecksBar(props: { running?: ChecksRunning; busy: boolean; onRun: () => void; onStop: () => void; onSettings: () => void }) {
  const lock = useContext(ActionLock);
  if (props.running) {
    return (
      <span className="checks-bar" role="status">
        <span className="muted small-text">
          {tx("جاري الفحص", "Running checks")} {props.running.index + 1}/{props.running.total}:{" "}
          <bdi dir="ltr" className="mono">
            {props.running.current}
          </bdi>
        </span>
        <button type="button" className="icon-btn small" aria-label={tx("أوقف الفحوص", "Stop checks")} title={tx("أوقف الفحوص", "Stop checks")} onClick={props.onStop}>
          <IconStop size={14} />
        </button>
      </span>
    );
  }
  return (
    <span className="checks-bar">
      <button type="button" className="btn small" disabled={!!lock || props.busy} title={lock ?? tx("يشغّل أوامر فحص المشروع (مثل الاختبارات) في مجلد الجلسة", "Runs the project's check commands (like tests) in the session folder")} onClick={props.onRun}>
        {tx("شغّل الفحوص", "Run checks")}
      </button>
      <button type="button" className="icon-btn small" aria-label={tx("إعداد الفحوص", "Set up checks")} title={tx("إعداد الفحوص", "Set up checks")} onClick={props.onSettings}>
        <IconSettings size={14} />
      </button>
    </span>
  );
}

/** نافذة إعداد الفحوص: أمر في كل سطر، والتشغيل التلقائي بعد كل دور غيّر ملفات (مطفأ افتراضياً) */
export function ChecksDialog(props: { sessionId: string; config?: ChecksConfigInfo; connected: boolean; /** سبب منع التشغيل الحين (دور شغّال، تخطيط، فحوص شغّالة...) */ runBlock?: string | null; send: (cmd: ClientCommand) => boolean; onClose: () => void }) {
  const { sessionId, send, config } = props;
  useEffect(() => {
    send({ type: "get-checks", sessionId });
  }, [sessionId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [text, setText] = useState<string | null>(null);
  const [auto, setAuto] = useState<boolean | null>(null);
  const [saved, setSaved] = useState(0);
  // أول ما يوصل الإعداد نعبّي النموذج (المقترح لو ما فيه إعداد)
  const shown = text ?? (config ? (config.configured ? config.commands : config.suggested).join("\n") : "");
  const autoShown = auto ?? config?.auto ?? false;
  const lines = shown.split("\n").map((l) => l.trim()).filter(Boolean);
  const justSaved = !!config && saved > 0 && saved <= config.at && !config.error;
  // انحفظ: النموذج يرجع يعرض المحفوظ (الموحّد من الخادم)، و«شغّل الحين» يتفعّل
  useEffect(() => {
    if (!justSaved) return;
    setText(null);
    setAuto(null);
  }, [justSaved, config?.at]);
  return (
    <Modal title={tx("فحوص المشروع", "Project checks")} onClose={props.onClose} className="checks-dialog">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (send({ type: "set-checks", sessionId, commands: lines, auto: autoShown })) setSaved(Date.now());
        }}
      >
        <div className="modal-body">
          <p className="muted">
            {tx(
              "أمر في كل سطر، ينشغّل بالترتيب في مجلد الجلسة لما تضغط «شغّل الفحوص». الأوامر تنشغّل بدون shell: برنامج ووسائط بسيطة، بدون && ولا | ولا علامات تنصيص.",
              "One command per line, run in order in the session folder when you press \"Run checks\". Commands run without a shell: a program and simple arguments, no &&, | or quotes.",
            )}
          </p>
          {!config && <p className="muted">{tx("جاري التحميل…", "Loading…")}</p>}
          {config && !config.configured && config.suggested.length > 0 && (
            <p className="muted small-text">{tx("ما حفظت أوامر لهذا المشروع بعد؛ هذي مقترحة من ملفات المشروع وهي اللي بتنشغّل لين تحفظ غيرها.", "You haven't saved commands for this project yet; these are suggested from the project's files and are what will run until you save others.")}</p>
          )}
          <textarea
            className="checks-input mono"
            dir="ltr"
            rows={Math.min(MAX_CHECK_COMMANDS, Math.max(3, lines.length + 1))}
            value={shown}
            aria-label={tx("أوامر الفحص", "Check commands")}
            placeholder={"pnpm typecheck\npnpm test"}
            onChange={(e) => setText(e.target.value)}
          />
          <label className="checks-auto">
            <input type="checkbox" checked={autoShown} onChange={(e) => setAuto(e.target.checked)} />{" "}
            {tx("شغّلها تلقائياً بعد كل دور غيّر ملفات", "Run them automatically after every turn that changed files")}
          </label>
          {config?.error && (
            <p className="error-text" role="alert">
              {serverText(config.error)}
            </p>
          )}
          {justSaved && <p className="muted small-text" role="status">{tx("انحفظ.", "Saved.")}</p>}
        </div>
        <footer className="modal-foot">
          <button type="button" className="btn" onClick={props.onClose}>
            {tx("إغلاق", "Close")}
          </button>
          <button
            type="button"
            className="btn"
            disabled={!props.connected || !config || text !== null || auto !== null || !!props.runBlock}
            title={props.runBlock ?? (text !== null || auto !== null ? tx("احفظ التغييرات أولاً", "Save your changes first") : undefined)}
            onClick={() => {
              if (send({ type: "run-checks", sessionId })) props.onClose();
            }}
          >
            {tx("شغّل الحين", "Run now")}
          </button>
          <button type="submit" className="btn primary" disabled={!props.connected || !config}>
            {tx("حفظ", "Save")}
          </button>
        </footer>
      </form>
    </Modal>
  );
}

/** سبب منع «شغّل الفحوص» الحين، أو null */
export function checksBlock(s: { status: SessionStatus; planMode?: boolean; checks?: ChecksRunning; workspace?: { scratch?: boolean } }): string | null {
  if (s.workspace?.scratch) return tx("الفحوص للمشاريع، مو للمحادثات السريعة.", "Checks are for projects, not quick chats.");
  if (s.checks) return tx("الفحوص شغّالة الحين.", "Checks are running now.");
  if (s.planMode) return tx("وضع التخطيط للقراءة فقط.", "Plan mode is read-only.");
  if (isBusy(s.status)) return tx("انتظر نهاية الدور.", "Wait for the turn to end.");
  return null;
}
