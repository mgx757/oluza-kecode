import { useState } from "react";
import type { ClientCommand } from "@seework/shared";
import { composerText as tx, serverText } from "./composerLocale";
import { EXTERNAL_REL, externalHref } from "./safeUrl";

export type OpenCodeKeyState = { saved: boolean; error?: string } | null;

/** مفتاح OpenCode Go: يروح للخادم مرة وحدة عند الحفظ وينمسح من الحقل، وما يرجع للواجهة */
export function OpenCodeSection(props: { state: OpenCodeKeyState; connected: boolean; send: (cmd: ClientCommand) => boolean | void }) {
  const [key, setKey] = useState("");
  if (!props.state) return null;
  const { saved, error } = props.state;
  return (
    <section aria-labelledby="set-opencode" className="field">
      <h3 id="set-opencode">{tx("مفتاح OpenCode Go", "OpenCode Go key")}</h3>
      {!saved && (
        <p className="small-text">
          <a href={externalHref("https://opencode.ai/console/api#personal-api-keys")} target="_blank" rel={EXTERNAL_REL} className="underline">{tx("أنشئ مفتاح اشتراكك", "Create your subscription key")}</a>
        </p>
      )}
      {saved && <p className="key-saved">{tx("المفتاح محفوظ", "Key saved")}</p>}
      <form
        className="row key-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (key.trim() && props.send({ type: "save-opencode-key", key: key.trim() }) !== false) setKey("");
        }}
      >
        <label htmlFor="set-opencode-key" className="sr-only">
          {tx("مفتاح OpenCode Go", "OpenCode Go key")}
        </label>
        <input
          id="set-opencode-key"
          className="input mono grow"
          title={tx("الأوامر التي يشغّلها الوكيل في محادثات OpenCode يمكنها رؤية المفتاح", "Commands the agent runs in OpenCode chats can see this key")}
          type="password"
          autoComplete="off"
          spellCheck={false}
          dir="ltr"
          placeholder={saved ? tx("مفتاح جديد بدلاً من المحفوظ", "New key to replace the saved one") : tx("مفتاح OpenCode Go", "OpenCode Go key")}
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <button type="submit" className="btn small primary" disabled={!props.connected || !key.trim()}>
          {tx("حفظ المفتاح", "Save key")}
        </button>
        {saved && (
          <button type="button" className="btn small danger" disabled={!props.connected} onClick={() => props.send({ type: "delete-opencode-key" })}>
            {tx("حذف المفتاح", "Delete key")}
          </button>
        )}
      </form>
      {error && (
        <p className="form-error" role="alert">
          {serverText(error)}
        </p>
      )}
    </section>
  );
}
