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
          "النماذج المجانية تشتغل بدون مفتاح. لنماذج اشتراك OpenCode Go احفظ مفتاحه هنا مرة وحدة، لأن Kecode ما يستخدم حسابك في تطبيق OpenCode: الحساب يقدر يضيف إعدادات تتخطى موافقاتك. الأوامر اللي يشغّلها الوكيل في محادثات OpenCode تقدر تشوف المفتاح.",
          "Free models work without a key. To use your OpenCode Go models, save its key here once, because Kecode doesn’t use your account from the OpenCode app: the account can add settings that bypass your approvals. Commands the agent runs in OpenCode chats can see the key.",
        )}{" "}
        <a href={externalHref("https://opencode.ai/docs/go/")} target="_blank" rel={EXTERNAL_REL}>
          {tx("عن OpenCode Go", "About OpenCode Go")}
        </a>
      </p>
      {!saved && (
        <ol className="muted small-text key-steps">
          <li>
            {tx("افتح ", "Open ")}
            <a href={externalHref("https://opencode.ai/console/api#personal-api-keys")} target="_blank" rel={EXTERNAL_REL}>{tx("صفحة مفاتيح OpenCode", "the OpenCode keys page")}</a>
            {tx(" بنفس حساب اشتراكك، وأنشئ مفتاح.", " with the account that has your subscription, and create a key.")}
          </li>
          <li>{tx("انسخه والصقه تحت واضغط «حفظ المفتاح».", "Copy it, paste it below, and press “Save key”.")}</li>
          <li>{tx("اختر نموذجك من قائمة النماذج في المحادثة.", "Pick your model from the model menu in the chat.")}</li>
        </ol>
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
