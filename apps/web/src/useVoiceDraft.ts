import { useEffect, useRef, useState } from "react";

type RecognitionResult = { isFinal: boolean; 0: { transcript: string } };
type RecognitionOptions = { langs: string[]; processLocally: true };
interface LocalRecognition {
  lang: string;
  continuous: boolean;
  processLocally: boolean;
  onresult: ((event: { resultIndex: number; results: ArrayLike<RecognitionResult> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type RecognitionConstructor = {
  new (): LocalRecognition;
  available?: (options: RecognitionOptions) => Promise<string>;
  install?: (options: RecognitionOptions) => Promise<boolean>;
};

/** Put completed dictation in the draft. The user still sends it through the normal composer. */
export function useVoiceDraft(blocked: boolean, onText: (text: string) => void, onError: () => void) {
  const [active, setActive] = useState(false);
  const current = useRef<LocalRecognition | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (!blocked) return;
    const recognition = current.current;
    current.current = null;
    recognition?.abort();
    setActive(false);
  }, [blocked]);

  useEffect(() => () => {
    const recognition = current.current;
    current.current = null;
    recognition?.abort();
  }, []);

  const toggle = async () => {
    if (blocked) return;
    if (current.current) {
      if (started.current) {
        current.current.stop();
        return;
      }
      current.current = null;
      setActive(false);
      return;
    }
    const runtime = window as Window & { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
    const Speech = runtime.SpeechRecognition ?? runtime.webkitSpeechRecognition;
    const recognition = Speech && new Speech();
    if (!Speech || !recognition || !("processLocally" in recognition)) return onError();
    const finish = () => {
      if (current.current !== recognition) return;
      current.current = null;
      setActive(false);
    };
    const locale = document.documentElement.lang || navigator.language;
    recognition.lang = locale === "ar" ? "ar-SA" : locale === "en" ? "en-US" : locale;
    recognition.processLocally = true;
    recognition.continuous = true;
    recognition.onend = finish;
    recognition.onerror = () => {
      if (current.current !== recognition) return;
      finish();
      onError();
    };
    recognition.onresult = ({ resultIndex, results }) => {
      if (current.current !== recognition) return;
      const transcript = Array.from(results).slice(resultIndex).filter((result) => result.isFinal).map((result) => result[0].transcript.trim()).filter(Boolean).join(" ");
      if (transcript) onText(transcript);
    };
    current.current = recognition;
    started.current = false;
    setActive(true);
    try {
      const options: RecognitionOptions = { langs: [recognition.lang], processLocally: true };
      const availability = await Speech.available?.(options);
      if (current.current !== recognition) return;
      if (availability && availability !== "available" && !(availability !== "unavailable" && await Speech.install?.(options))) {
        finish();
        return onError();
      }
      if (current.current === recognition) {
        recognition.start();
        started.current = true;
      }
    } catch {
      if (current.current !== recognition) return;
      finish();
      onError();
    }
  };

  return { active, toggle };
}
