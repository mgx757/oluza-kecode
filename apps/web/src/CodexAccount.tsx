import { useState } from "react";
import type { ClientCommand, CodexAuthInfo } from "@seework/shared";
import { composerText as tx, serverText } from "./composerLocale";
import { EXTERNAL_REL, externalHref } from "./safeUrl";

export type CodexAuthState = { info: CodexAuthInfo; error?: string } | null;

/** طريقة اتصال Codex: حساب ChatGPT أو مفتاح API. المفتاح يروح للخادم مرة وحدة عند الحفظ وينمسح من الحقل، وما يرجع للواجهة */
export function CodexSection(props: { state: CodexAuthState; connected: boolean; send: (cmd: ClientCommand) => boolean | void }) {
  const [key, setKey] = useState("");
  if (!props.state) return null;
  const { info, error } = props.state;
  return (
    <section aria-labelledby="set-codex" className="field">
      <h3 id="set-codex">{tx("الحساب", "Account")}</h3>
      <div className="seg" role="radiogroup" aria-label={tx("طريقة الاتصال بـ Codex", "How to connect to Codex")}>
        {(["chatgpt", "apiKey"] as const).map((mode) => (
          <label key={mode} className={info.mode === mode ? "on" : ""}>
            <input type="radio" name="codex-auth" checked={info.mode === mode} disabled={!props.connected} onChange={() => props.send({ type: "set-codex-auth", mode })} />
            {mode === "apiKey" ? tx("مفتاح API", "API key") : tx("حساب ChatGPT", "ChatGPT account")}
          </label>
        ))}
      </div>
      {info.mode === "apiKey" && (
        <>
          {info.keySaved ? (
            <p className="key-saved">
              {tx("المفتاح:", "Key:")} <span className="mono" dir="ltr">{tx("محفوظ", "saved")} ••••{info.keyHint}</span>
            </p>
          ) : (
            <p className="small-text">
              <a href={externalHref("https://platform.openai.com/api-keys")} target="_blank" rel={EXTERNAL_REL} className="underline">{tx("أنشئ مفتاحاً من OpenAI", "Create a key at OpenAI")}</a>
            </p>
          )}
          <form
            className="row key-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (key.trim() && props.send({ type: "save-codex-key", key: key.trim() }) !== false) setKey("");
            }}
          >
            <label htmlFor="set-codex-key" className="sr-only">{tx("مفتاح OpenAI", "OpenAI key")}</label>
            <input
              id="set-codex-key"
              className="input mono grow"
              type="password"
              autoComplete="off"
              spellCheck={false}
              dir="ltr"
              placeholder={info.keySaved ? tx("مفتاح جديد بدلاً من المحفوظ", "New key to replace the saved one") : "sk-…"}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <button type="submit" className="btn small primary" disabled={!props.connected || !key.trim()}>{tx("حفظ المفتاح", "Save key")}</button>
            {info.keySaved && (
              <button type="button" className="btn small danger" disabled={!props.connected} onClick={() => props.send({ type: "delete-codex-key" })}>{tx("حذف المفتاح", "Delete key")}</button>
            )}
          </form>
          <p className="muted small-text">{tx("يُحتسب الاستهلاك على حسابك في OpenAI.", "Usage is billed to your OpenAI account.")}</p>
        </>
      )}
      {error && <p className="form-error" role="alert">{serverText(error)}</p>}
    </section>
  );
}
