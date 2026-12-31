import { useEffect, useRef, useState } from "react";
import type { ClientCommand, McpDraft } from "@seework/shared";
import { composerText as tx, serverText } from "./composerLocale";
import { Modal } from "./Modal";
import type { ToolkitSaved } from "./ToolkitDialog";

/** خادم تطبيق Figma على الجهاز. السحابي (mcp.figma.com) يقبل تطبيقات معتمدة عند Figma بس */
export const FIGMA_MCP: McpDraft = { name: "figma", url: "http://127.0.0.1:3845/mcp" };

/** نفس شرط الخادم (mcpServers.ts) */
export const validMcpName = (s: string) => /^[a-z0-9](?:[a-z0-9]|[-_](?![-_])){0,31}$/.test(s) && s !== "seework";

export function McpDialog(props: { figma: boolean; saved: ToolkitSaved; connected: boolean; send: (cmd: ClientCommand) => unknown; onClose: () => void; onSaved: () => void }) {
  const { figma, onSaved } = props;
  const [name, setName] = useState(figma ? FIGMA_MCP.name : "");
  const [byUrl, setByUrl] = useState(true);
  const [url, setUrl] = useState(figma ? FIGMA_MCP.url! : "");
  const [token, setToken] = useState("");
  const [command, setCommand] = useState("");
  const [env, setEnv] = useState("");
  const [saving, setSaving] = useState(false);
  const before = useRef(props.saved);
  const result = props.saved !== before.current ? props.saved : null;
  useEffect(() => {
    if (!result) return;
    setSaving(false);
    if (!result.error) onSaved();
  }, [result, onSaved]);
  const badName = !!name && !validMcpName(name);
  const ready = validMcpName(name) && !!(byUrl ? url : command).trim();
  return (
    <Modal title={figma ? tx("اربط Figma", "Connect Figma") : tx("خادم MCP جديد", "New MCP server")} onClose={props.onClose} className="review-dialog">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!ready || saving) return;
          before.current = props.saved;
          setSaving(true);
          props.send({ type: "add-mcp", draft: { name, ...(byUrl ? { url: url.trim(), ...(token.trim() ? { token: token.trim() } : {}) } : { command: command.trim(), ...(env.trim() ? { env } : {}) }) } });
        }}
      >
        <div className="modal-body">
          {figma ? (
            <ol className="mcp-steps">
              <li>{tx("افتح تطبيق Figma على الكمبيوتر، وافتح ملف تصميم.", "Open the Figma desktop app and a design file.")}</li>
              <li>{tx("ادخل إلى Dev Mode ‏(Shift+D)، دون تحديد أي شيء.", "Switch to Dev Mode (Shift+D) with nothing selected.")}</li>
              <li>{tx("في قسم MCP server على الجانب، اضغط Enable desktop MCP server.", "In the MCP server section on the side, click Enable desktop MCP server.")}</li>
              <li>{tx("عُد إلى هنا واضغط «أضف»، واترك Figma مفتوحاً أثناء عملك.", "Come back here and press Add. Keep Figma open while you work.")}</li>
            </ol>
          ) : (
            <p className="muted">{tx("يعمل مع كل الوكلاء في المحادثات الجديدة. أضف خوادم تثق بها فقط، لأن الأمر يعمل على جهازك.", "Works with every agent in new chats. Add only servers you trust, because a command runs on your computer.")}</p>
          )}
          {figma && <p className="muted">{tx("يحتاج إلى مقعد Dev أو Full في خطة Figma مدفوعة.", "Needs a Dev or Full seat on a paid Figma plan.")}</p>}
          {!figma && (
            <>
              <label className="pr-review-field">
                {tx("الاسم", "Name")}
                <input type="text" dir="ltr" required maxLength={32} value={name} placeholder="github" aria-invalid={badName} onChange={(e) => setName(e.target.value)} />
              </label>
              {badName && <p className="error-text" role="alert">{tx("حروف إنجليزية صغيرة وأرقام وشرطات فقط.", "Use only lowercase letters, numbers and hyphens.")}</p>}
              <fieldset className="review-choices">
                <legend>{tx("طريقة الاتصال", "Connection")}</legend>
                <label><input type="radio" name="mcp-kind" checked={byUrl} onChange={() => setByUrl(true)} /> {tx("رابط", "Link")}</label>
                <label><input type="radio" name="mcp-kind" checked={!byUrl} onChange={() => setByUrl(false)} /> {tx("أمر على جهازك", "Command on your computer")}</label>
              </fieldset>
              {byUrl ? (
                <>
                  <label className="pr-review-field">
                    {tx("رابط الخادم", "Server link")}
                    <input type="url" dir="ltr" required value={url} placeholder="https://example.com/mcp" onChange={(e) => setUrl(e.target.value)} />
                  </label>
                  <label className="pr-review-field">
                    {tx("رمز الدخول (اختياري)", "Access token (optional)")}
                    <input type="password" dir="ltr" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
                  </label>
                </>
              ) : (
                <>
                  <label className="pr-review-field">
                    {tx("أمر التشغيل", "Start command")}
                    <input type="text" dir="ltr" required value={command} placeholder="npx -y @scope/server" onChange={(e) => setCommand(e.target.value)} />
                  </label>
                  <label className="pr-review-field">
                    {tx("متغيّرات سرية (اختياري)", "Secret variables (optional)")}
                    <textarea dir="ltr" rows={3} autoComplete="off" spellCheck={false} value={env} placeholder="API_KEY=…" onChange={(e) => setEnv(e.target.value)} />
                  </label>
                </>
              )}
              <p className="muted">{tx("تُحفظ المفاتيح في مخزن كلمات المرور الخاص بالنظام، ولا تُعرض بعد الحفظ.", "Keys are kept in the system password store and are not shown again.")}</p>
            </>
          )}
          {result?.error && !saving && <p className="error-text" role="alert">{serverText(result.error)}</p>}
        </div>
        <footer className="modal-foot">
          <button type="button" className="btn" onClick={props.onClose}>{tx("إلغاء", "Cancel")}</button>
          <button type="submit" className="btn primary" disabled={!ready || saving || !props.connected}>{tx("أضف", "Add")}</button>
        </footer>
      </form>
    </Modal>
  );
}
