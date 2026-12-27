import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { composerText as tx, serverText } from "./composerLocale";
import { IconMic } from "./icons";
import { Modal } from "./Modal";
import { Ms } from "./seework/Ms";
import { voiceRecorder, type VoiceProblem } from "./voiceRecorder";

function problemText(p: VoiceProblem): string {
  if (typeof p === "object") return serverText(p.message);
  if (p === "blocked") return tx("ويندوز مانع المايك. افتح إعدادات ويندوز ← الخصوصية والأمان ← الميكروفون، واسمح لتطبيقات سطح المكتب.", "Windows is blocking the microphone. Open Windows Settings, Privacy & security, Microphone, and allow desktop apps.");
  if (p === "no-mic") return tx("ما لقينا مايك. وصّل واحد وحاول مرة ثانية.", "No microphone found. Connect one and try again.");
  if (p === "silent") return tx("ما سمعنا كلام. تأكد إن المايك الصحيح مختار ومو مكتوم.", "We didn't hear any speech. Check that the right microphone is selected and not muted.");
  return tx("ما قدرنا نسجّل الصوت. حاول مرة ثانية.", "Couldn't record audio. Try again.");
}

const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

/** حالة المايك تحت النص: يسمعك، يكتب، ينزّل */
export function VoiceStatus({ owner }: { owner: string }) {
  useSyncExternalStore(voiceRecorder.subscribe, voiceRecorder.getVersion, voiceRecorder.getVersion);
  const { phase, state, startedAt } = voiceRecorder;
  const mine = voiceRecorder.owner === owner;
  const [now, setNow] = useState(0);
  const recording = mine && phase === "recording";
  useEffect(() => {
    if (!recording) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [recording]);
  if (recording) return <div className="composer-status voice-live" role="status"><i aria-hidden="true" />{tx("نسمعك… اضغط المايك لما تخلص", "Listening… select the microphone when you finish")} <bdi aria-hidden="true">{clock(Math.max(0, now - startedAt))}</bdi></div>;
  if (mine && phase === "writing") return <div className="composer-status" role="status">{tx("نكتب كلامك…", "Writing what you said…")}</div>;
  if (state.state === "installing") return <div className="composer-status" role="status">{tx("ننزّل تحويل الصوت لنص:", "Downloading speech to text:")} <bdi>{state.percent}%</bdi> <button type="button" className="btn small" onClick={voiceRecorder.cancelInstall}>{tx("إلغاء", "Cancel")}</button></div>;
  return null;
}

/** زر المايك: أول مرة يستأذن وينزّل، وبعدها يسجّل ويكتب في الصندوق */
export function VoiceButton(props: { owner: string; sw: boolean; disabled: boolean; onText: (text: string) => void; onNotice: (text: string | null) => void }) {
  useSyncExternalStore(voiceRecorder.subscribe, voiceRecorder.getVersion, voiceRecorder.getVersion);
  const [asking, setAsking] = useState(false);
  const { state, phase } = voiceRecorder;
  const mine = voiceRecorder.owner === props.owner;
  const recording = mine && phase === "recording";
  const { onNotice } = props;
  // التنزيل طلبه هذا الصندوق: نقول له لما يخلص أو يفشل
  const waiting = useRef(false);
  useEffect(() => {
    if (!waiting.current || state.state === "installing") return;
    waiting.current = false;
    if (state.state === "ready") onNotice(tx("المايك جاهز. اضغطه وتكلم.", "The microphone is ready. Select it and speak."));
    else if ("error" in state && state.error) onNotice(serverText(state.error));
  }, [state, onNotice]);
  useEffect(() => () => voiceRecorder.cancel(props.owner), [props.owner]);
  const press = () => {
    onNotice(null);
    if (recording) return voiceRecorder.stop();
    if (state.state === "missing") return setAsking(true);
    void voiceRecorder.start(props.owner, props.onText, (p) => onNotice(problemText(p)));
  };
  const size = state.state === "missing" && state.bytes ? Math.round(state.bytes / 1e6) : 200;
  return (
    <>
      <button type="button" className="composer-tool voice-btn" aria-pressed={recording} aria-label={tx("الإملاء الصوتي", "Voice dictation")} title={recording ? tx("خلصت الكلام", "Finish speaking") : tx("تكلم ونكتب لك", "Speak and we write it")} disabled={!recording && (props.disabled || phase !== "idle" || state.state === "installing")} onClick={press}>
        {props.sw ? <Ms n="mic" className="text-[17px]" /> : <IconMic size={17} />}
      </button>
      {asking && (
        <Modal title={tx("تجهيز المايك", "Set up the microphone")} onClose={() => setAsking(false)} className="review-dialog">
          <div className="modal-body">
            <p>{tx(`ينزّل SeeWork برنامج whisper.cpp المفتوح ونموذجه، حوالي ${size} ميجا، مرة وحدة.`, `SeeWork downloads the open-source whisper.cpp program and its model once, about ${size} MB.`)}</p>
            <p className="muted">{tx("صوتك يتحوّل لنص على جهازك، وما يطلع لأي خدمة.", "Your voice becomes text on your computer and isn't sent to any service.")}</p>
          </div>
          <footer className="modal-foot">
            <button type="button" className="btn" onClick={() => setAsking(false)}>{tx("إلغاء", "Cancel")}</button>
            <button type="button" className="btn primary" onClick={() => { waiting.current = true; setAsking(false); voiceRecorder.install(); }}>{tx("نزّله", "Download")}</button>
          </footer>
        </Modal>
      )}
    </>
  );
}

export const useVoiceState = () => {
  useSyncExternalStore(voiceRecorder.subscribe, voiceRecorder.getVersion, voiceRecorder.getVersion);
  return { owner: useId(), supported: voiceRecorder.state.state !== "unsupported" };
};
