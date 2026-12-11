import { useSyncExternalStore } from "react";
import { ENGINE_SETUP_SCOPE, type ClientCommand } from "@kecode/shared";
import { Modal } from "./Modal";
import { TerminalView } from "./TerminalPanel";
import { terminalStore } from "./terminals";
import { commandUrls, engineSetupStore, type SetupFlow } from "./engineSetupStore";
import { stateLabel } from "./EngineUi";
import { composerText as tx, serverText } from "./composerLocale";

const title = (f: Pick<SetupFlow, "action" | "label">) =>
  f.action === "install" ? tx(`تثبيت ${f.label}`, `Install ${f.label}`) : f.action === "login" ? tx(`تسجيل الدخول في ${f.label}`, `Sign in to ${f.label}`) : tx(`تحديث ${f.label}`, `Update ${f.label}`);

/** نتيجة التشغيل بعد إعادة الفحص */
export function setupResultText(f: SetupFlow): string {
  if (f.phase.kind !== "done") return "";
  const { code, state } = f.phase;
  if (code === 0 && state === "ready") return tx(`تم. ${f.label} جاهز الحين.`, `Done. ${f.label} is ready now.`);
  const ended = code === null ? tx("انتهى الأمر بدون كود خروج", "The command ended without an exit code") : tx(`انتهى الأمر بالكود ${code}`, `The command exited with code ${code}`);
  const now = state ? tx(`حالة ${f.label} بعد إعادة الفحص: ${stateLabel(state)}.`, `${f.label} after rechecking: ${stateLabel(state)}.`) : tx("تعذّرت إعادة الفحص.", "Rechecking failed.");
  // المثبّت نجح والأمر لسا مو موجود: غالباً أضافه للـ PATH في طرفية جديدة بس
  const path = code === 0 && f.action === "install" && state === "not-installed" ? tx(" لو المثبّت أضافه للـ PATH، أعد تشغيل Kecode ثم أعد الفحص.", " If the installer added it to PATH, restart Kecode and recheck.") : "";
  return `${ended}. ${now}${path}`;
}

/** نافذة التأكيد ثم الطرفية المستقلة ثم النتيجة؛ تنرسم مرة وحدة في App */
export function EngineSetupDialog({ send }: { send: (cmd: ClientCommand) => boolean }) {
  useSyncExternalStore(engineSetupStore.subscribe, engineSetupStore.getVersion);
  useSyncExternalStore(terminalStore.subscribe, terminalStore.getVersion);
  const f = engineSetupStore.current;
  if (!f) return null;
  const { phase } = f;
  const terminalId = phase.kind === "running" || phase.kind === "rechecking" || phase.kind === "done" ? phase.terminalId : null;
  const entry = terminalId ? terminalStore.list(ENGINE_SETUP_SCOPE).find((t) => t.id === terminalId) : undefined;
  const running = phase.kind === "starting" || phase.kind === "running";

  const close = () => {
    // إغلاق النافذة والأمر شغّال يوقفه (ويقتل عملياته)؛ والنتيجة تنعرض لو رجع الحدث قبل الإغلاق
    if (phase.kind === "running") {
      terminalStore.markClosing(phase.terminalId);
      send({ type: "terminal-close", terminalId: phase.terminalId });
    } else if (terminalId) terminalStore.remove(terminalId);
    engineSetupStore.dismiss();
  };

  if (phase.kind === "confirm") return <SetupConfirm flow={f} onRun={() => engineSetupStore.confirm(send)} onCancel={close} />;

  return (
    <Modal title={title(f)} onClose={close} className="engine-setup-modal">
      <div className="modal-body engine-setup">
        <p className="cmd-row">
          <code dir="ltr">{f.command}</code>
        </p>
        <div className="engine-setup-term" dir="ltr">
          {entry ? <TerminalView entry={entry} visible send={send} /> : <p className="muted" dir="auto">{phase.kind === "error" ? "" : tx("جاري فتح الطرفية…", "Opening terminal…")}</p>}
        </div>
        <p role="status" className={phase.kind === "error" ? "form-error" : "small-text"}>
          {phase.kind === "starting" && tx("جاري التشغيل…", "Starting…")}
          {phase.kind === "running" && tx("الأمر شغّال. تابع المطلوب في الطرفية (فتح المتصفح، كود الجهاز…).", "The command is running. Follow any prompts in the terminal (browser sign-in, device code…).")}
          {phase.kind === "rechecking" && tx("انتهى الأمر. جاري إعادة فحص المحرّكات…", "The command finished. Rechecking engines…")}
          {phase.kind === "done" && setupResultText(f)}
          {phase.kind === "error" && (phase.message ? serverText(phase.message) : tx("الخادم غير متصل.", "The server isn't connected."))}
        </p>
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn small" onClick={close}>
          {running ? tx("إيقاف وإغلاق", "Stop and close") : tx("إغلاق", "Close")}
        </button>
      </footer>
    </Modal>
  );
}

/** التأكيد: الأمر كاملاً كما هو، وروابط التحميل بوضوح. ما يشتغل شي إلا بضغطة «شغّل» */
export function SetupConfirm({ flow, onRun, onCancel }: { flow: SetupFlow; onRun: () => void; onCancel: () => void }) {
  const urls = commandUrls(flow.command);
  return (
    <Modal title={title(flow)} onClose={onCancel}>
      <div className="modal-body engine-setup-confirm" role="alertdialog" aria-label={title(flow)}>
        <p className="small-text">
          {tx(
            "Kecode بيشغّل هذا الأمر في طرفية على جهازك بصلاحياتك، وتقدر تتابع مخرجاته وتتفاعل معه. ما يشتغل إلا لما تضغط «شغّل».",
            "Kecode will run this command in a terminal on your computer with your permissions; you can watch and interact with it. Nothing runs until you press “Run”.",
          )}
        </p>
        <pre className="engine-setup-command" dir="ltr">
          <code>{flow.command}</code>
        </pre>
        {urls.length > 0 && (
          <div className="engine-setup-urls" role="note">
            <strong>{tx("الأمر يحمّل سكربتاً من الإنترنت ويشغّله:", "This command downloads a script from the internet and runs it:")}</strong>
            <ul>
              {urls.map((u) => (
                <li key={u}>
                  <bdi dir="ltr" className="mono">{u}</bdi>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <footer className="modal-foot">
        {/* «إلغاء» أول عنصر ياخذ التركيز، فـ Enter ما يشغّل شي بالغلط */}
        <button type="button" className="btn small" onClick={onCancel}>
          {tx("إلغاء", "Cancel")}
        </button>
        <button type="button" className="btn small primary" onClick={onRun}>
          {tx("شغّل", "Run")}
        </button>
      </footer>
    </Modal>
  );
}
