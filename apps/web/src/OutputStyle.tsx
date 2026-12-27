import { useEffect, useState } from "react";
import { MAX_OUTPUT_STYLE_TEXT, OUTPUT_STYLES, type ClientCommand, type OutputStyle, type Preferences } from "@seework/shared";
import { composerText as tx } from "./composerLocale";
import { isRemoteMode } from "./deviceAuth";

const label = (s: OutputStyle) => ({
  default: tx("العادي: أسلوب المحرّك نفسه", "Default: the engine's own style"),
  concise: tx("مختصر: النتيجة أول وبدون شرح زايد", "Concise: the result first, no extra explanation"),
  explain: tx("يشرح: ليش اختار هذا الحل، وبأمثلة", "Explains: why it chose the solution, with examples"),
  custom: tx("خاص: تكتبه أنت", "Custom: you write it"),
})[s];

/** أسلوب ردود الوكيل في كل المحرّكات. من الكمبيوتر بس، لأنه تعليمات لكل المحادثات */
export function OutputStyleSection(props: { preferences?: Preferences | null; connected: boolean; send: (cmd: ClientCommand) => void }) {
  const p = props.preferences;
  const saved = p?.outputStyleText ?? "";
  const [text, setText] = useState(saved);
  useEffect(() => setText(saved), [saved]);
  const off = !props.connected || !p || isRemoteMode();
  return (
    <section aria-labelledby="set-output-style" className="field">
      <h3 id="set-output-style">{tx("أسلوب الردود", "Reply style")}</h3>
      {OUTPUT_STYLES.map((s) => (
        <label key={s} className="check-row">
          <input type="radio" name="output-style" checked={(p?.outputStyle ?? "default") === s} disabled={off} onChange={() => props.send({ type: "set-preference", key: "outputStyle", value: s })} />
          {label(s)}
        </label>
      ))}
      {p?.outputStyle === "custom" && (
        <div className="pr-review-field">
          <textarea dir="auto" rows={4} maxLength={MAX_OUTPUT_STYLE_TEXT} disabled={off} value={text} aria-label={tx("نص الأسلوب", "Style text")} placeholder={tx("مثال: رد بالعربي، وابدأ بجدول قصير للنتائج.", "Example: answer in English and start with a short results table.")} onChange={(e) => setText(e.target.value)} />
          <div><button type="button" className="btn" disabled={off || text === saved} onClick={() => props.send({ type: "set-preference", key: "outputStyleText", value: text })}>{tx("احفظ الأسلوب", "Save style")}</button></div>
        </div>
      )}
      <p className="muted small-text">{tx("ينطبق على كل المحرّكات في المحادثات الجديدة. يغيّر طريقة الكتابة لك بس، مو الكود ولا الفحوص.", "Applies to every engine in new chats. It changes only how it writes to you, not the code or the checks.")}</p>
    </section>
  );
}
