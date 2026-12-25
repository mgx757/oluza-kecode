import { useState } from "react";
import type { ClientCommand } from "@kecode/shared";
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
      <h3 id="set-opencode">OpenCode</h3>
      <p className="muted small-text">
        {tx(
          "النماذج المجانية تشتغل بدون مفتاح. لنماذج اشتراك OpenCode Go احفظ مفتاحه هنا، لأن Kecode ما يستخدم حسابك في تطبيق OpenCode. ينطبق على المحادثات الجديدة، والأوامر اللي يشغّلها الوكيل فيها تقدر تشوف المفتاح.",
          "Free models work without a key. To use your OpenCode Go models, save its key here, because Kecode doesn’t use your account from the OpenCode app. Applies to new chats, and commands the agent runs there can see the key.",
        )}{" "}
        <a href={externalHref("https://opencode.ai/docs/go/")} target="_blank" rel={EXTERNAL_REL}>
          {tx("عن OpenCode Go", "About OpenCode Go")}
        </a>
      </p>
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
          type="password"
          autoComplete="off"
          spellCheck={false}
          dir="ltr"
          placeholder={saved ? tx("مفتاح جديد بدل المحفوظ", "New key to replace the saved one") : tx("مفتاح OpenCode Go", "OpenCode Go key")}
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
