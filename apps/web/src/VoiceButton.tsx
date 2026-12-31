import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { composerText as tx, serverText } from "./composerLocale";
import { VOICE_MODELS, type VoiceModel, type VoiceState } from "@seework/shared";
import { IconMic } from "./icons";
import { Modal } from "./Modal";
import { Ms } from "./seework/Ms";
import { voiceRecorder, type VoiceProblem } from "./voiceRecorder";

function problemText(p: VoiceProblem): string {
  if (typeof p === "object") return serverText(p.message);
  if (p === "blocked") return tx("ويندوز يمنع الميكروفون. افتح إعدادات ويندوز ← الخصوصية والأمان ← الميكروفون، واسمح لتطبيقات سطح المكتب.", "Windows is blocking the microphone. Open Windows Settings, Privacy & security, Microphone, and allow desktop apps.");
  if (p === "no-mic") return tx("لم نعثر على ميكروفون. وصّل واحداً وحاول مرة أخرى.", "No microphone found. Connect one and try again.");
  if (p === "silent") return tx("لم نسمع كلاماً. تأكد من اختيار الميكروفون الصحيح وأنه غير مكتوم.", "We didn't hear any speech. Check that the right microphone is selected and not muted.");
  return tx("تعذّر تسجيل الصوت. حاول مرة أخرى.", "Couldn't record audio. Try again.");
}

const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

type Known = Exclude<VoiceState, { state: "unsupported" }>;
const known = (s: VoiceState): Known | null => (s.state === "unsupported" ? null : s);
const mb = (bytes: number) => Math.round(bytes / 1e6);
const modelText = (m: VoiceModel) =>
  m === "fast"
    ? { label: tx("السريع", "Fast"), hint: tx("يكتب بسرعة، ويخطئ أحياناً في العربية وأسماء البرمجة.", "Writes quickly, and sometimes gets Arabic and code names wrong.") }
    : { label: tx("الأدق", "More accurate"), hint: tx("نموذج أكبر وأدق، لكنه بطيء: قد يستغرق دقيقة أو أكثر لكل تسجيل حسب معالج جهازك.", "A larger, more accurate model, but slow: it can take a minute or more per recording, depending on your processor.") };

/** السريع أو الأدق، مع الباقي للتنزيل */
function ModelChoice(props: { name: string; state: Known; value: VoiceModel; disabled?: boolean; onChange: (m: VoiceModel) => void }) {
  return (
    <div role="radiogroup" aria-label={tx("نموذج تحويل الصوت", "Speech model")} className="voice-models">
      {VOICE_MODELS.map((m) => {
        const t = modelText(m);
        const { installed, bytes } = props.state.models[m];
        return (
          <label key={m} className="voice-model">
            <input type="radio" name={props.name} checked={props.value === m} disabled={props.disabled} onChange={() => props.onChange(m)} />
            <span><strong>{t.label}</strong> <small className="muted">{installed && !bytes ? tx("جاهز", "Ready") : tx(`تنزيل ${mb(bytes)} ميجابايت`, `${mb(bytes)} MB download`)}</small><br /><span className="muted small-text">{t.hint}</span></span>
          </label>
        );
      })}
    </div>
  );
}

/** حالة المايك تحت النص: يسمعك، يكتب، ينزّل */
export function VoiceStatus({ owner }: { owner: string }) {
  useSyncExternalStore(voiceRecorder.subscribe, voiceRecorder.getVersion, voiceRecorder.getVersion);
  const { phase, state, startedAt } = voiceRecorder;
  const mine = voiceRecorder.owner === owner;
  const [now, setNow] = useState(0);
  const recording = mine && phase === "recording";
  const writing = mine && phase === "writing";
  useEffect(() => {
    if (!recording && !writing) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [recording, writing]);
  if (recording) return <div className="composer-status voice-live" role="status"><i aria-hidden="true" />{tx("نستمع إليك… اضغط الميكروفون عندما تنتهي", "Listening… select the microphone when you finish")} <bdi aria-hidden="true">{clock(Math.max(0, now - startedAt))}</bdi></div>;
  // النموذج الأدق ممكن ياخذ دقيقة: الوقت يبيّن إنه شغّال، والإلغاء يفك المايك
  if (writing) return <div className="composer-status" role="status">{tx("جارٍ كتابة كلامك…", "Writing what you said…")} {now - startedAt >= 3000 && <><bdi aria-hidden="true">{clock(now - startedAt)}</bdi> <button type="button" className="btn small" onClick={voiceRecorder.cancelWriting}>{tx("إلغاء", "Cancel")}</button></>}</div>;
  const download = known(state)?.download;
  if (download) return <div className="composer-status" role="status">{tx("جارٍ تنزيل تحويل الصوت إلى نص:", "Downloading speech to text:")} <bdi>{download.percent}%</bdi> <button type="button" className="btn small" onClick={voiceRecorder.cancelInstall}>{tx("إلغاء", "Cancel")}</button></div>;
  return null;
}

/** زر المايك: أول مرة يستأذن وينزّل، وبعدها يسجّل ويكتب في الصندوق */
export function VoiceButton(props: { owner: string; sw: boolean; disabled: boolean; onText: (text: string) => void; onNotice: (text: string | null) => void }) {
  useSyncExternalStore(voiceRecorder.subscribe, voiceRecorder.getVersion, voiceRecorder.getVersion);
  const [asking, setAsking] = useState(false);
  const [model, setModel] = useState<VoiceModel>("fast");
  const group = useId();
  const { state, phase } = voiceRecorder;
  const mine = voiceRecorder.owner === props.owner;
  const recording = mine && phase === "recording";
  const { onNotice } = props;
  // التنزيل طلبه هذا الصندوق: نقول له لما يخلص أو يفشل
  const waiting = useRef(false);
  useEffect(() => {
    if (!waiting.current || known(state)?.download) return;
    waiting.current = false;
    if (state.state === "ready") onNotice(tx("الميكروفون جاهز. اضغطه وتكلم.", "The microphone is ready. Select it and speak."));
    else if (known(state)?.error) onNotice(serverText(known(state)!.error!));
  }, [state, onNotice]);
  useEffect(() => () => voiceRecorder.cancel(props.owner), [props.owner]);
  const press = () => {
    onNotice(null);
    if (recording) return voiceRecorder.stop();
    if (state.state === "missing") return setAsking(true);
    void voiceRecorder.start(props.owner, props.onText, (p) => onNotice(problemText(p)));
  };
  const info = known(state);
  return (
    <>
      <button type="button" className="composer-tool voice-btn" aria-pressed={recording} aria-label={tx("الإملاء الصوتي", "Voice dictation")} title={recording ? tx("انتهيت من الكلام", "Finish speaking") : tx("تكلم وسنكتب لك", "Speak and we write it")} disabled={!recording && (props.disabled || phase !== "idle" || state.state === "installing")} onClick={press}>
        {props.sw ? <Ms n="mic" className="text-icon-lg" /> : <IconMic size={17} />}
      </button>
      {asking && info && (
        <Modal title={tx("تجهيز الميكروفون", "Set up the microphone")} onClose={() => setAsking(false)} className="review-dialog">
          <div className="modal-body">
            <p>{tx("يُنزّل SeeWork برنامج whisper.cpp المفتوح ونموذجه مرة واحدة. يمكنك تبديل النموذج لاحقاً من الإعدادات.", "SeeWork downloads the open-source whisper.cpp program and its model once. You can switch the model later in Settings.")}</p>
            <ModelChoice name={group} state={info} value={model} onChange={setModel} />
            <p className="muted">{tx("يتحوّل صوتك إلى نص على جهازك، ولا يُرسل إلى أي خدمة.", "Your voice becomes text on your computer and isn't sent to any service.")}</p>
          </div>
          <footer className="modal-foot">
            <button type="button" className="btn" onClick={() => setAsking(false)}>{tx("إلغاء", "Cancel")}</button>
            <button type="button" className="btn primary" onClick={() => { waiting.current = true; setAsking(false); voiceRecorder.install(model); }}>{tx("نزّله", "Download")}</button>
          </footer>
        </Modal>
      )}
    </>
  );
}

/** الإعدادات: النموذج المستخدم، وتنزيل الثاني، وحذف اللي ما تحتاجه */
export function VoiceSection() {
  useSyncExternalStore(voiceRecorder.subscribe, voiceRecorder.getVersion, voiceRecorder.getVersion);
  const group = useId();
  const [picked, setPicked] = useState<VoiceModel | null>(null);
  const s = known(voiceRecorder.state);
  // بدأ ينزل أو تبدّل: الاختيار صار من الخادم
  useEffect(() => setPicked(null), [s?.model, s?.download?.model]);
  if (!s) return null;
  const value = picked ?? s.download?.model ?? s.model;
  const { installed, bytes } = s.models[value];
  const ready = installed && !bytes;
  const spare = VOICE_MODELS.find((m) => m !== s.model && s.models[m].installed);
  const pick = (m: VoiceModel) => {
    setPicked(m);
    // النازل يتبدّل على طول، واللي يحتاج تنزيل ينتظر الزر
    if (s.models[m].installed && !s.models[m].bytes && m !== s.model) voiceRecorder.install(m);
  };
  return (
    <section aria-labelledby="set-voice" className="field">
      <h3 id="set-voice">{tx("الإملاء الصوتي", "Voice dictation")}</h3>
      <ModelChoice name={group} state={s} value={value} disabled={!!s.download} onChange={pick} />
      {s.download
        ? <div className="row" role="status">{tx("جارٍ تنزيل النموذج:", "Downloading the model:")} <bdi>{s.download.percent}%</bdi> <button type="button" className="btn small" onClick={voiceRecorder.cancelInstall}>{tx("إلغاء", "Cancel")}</button></div>
        : !ready && <div className="row"><button type="button" className="btn small primary" onClick={() => voiceRecorder.install(value)}>{tx(`نزّل ${modelText(value).label} (${mb(bytes)} ميجابايت)`, `Download ${modelText(value).label} (${mb(bytes)} MB)`)}</button></div>}
      {!s.download && s.error && <p className="error-text" role="alert">{serverText(s.error)}</p>}
      {!s.download && spare && value !== spare && <div className="row"><button type="button" className="btn small" onClick={() => voiceRecorder.remove(spare)}>{tx(`احذف ${modelText(spare).label} من الجهاز`, `Delete ${modelText(spare).label} from this computer`)}</button></div>}
      <p className="muted small-text">{tx("يتحوّل صوتك إلى نص على جهازك، ولا يُرسل إلى أي خدمة.", "Your voice becomes text on your computer and isn't sent to any service.")}</p>
    </section>
  );
}

export const useVoiceState = () => {
  useSyncExternalStore(voiceRecorder.subscribe, voiceRecorder.getVersion, voiceRecorder.getVersion);
  return { owner: useId(), supported: voiceRecorder.state.state !== "unsupported" };
};
