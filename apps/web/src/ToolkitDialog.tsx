import { useEffect, useRef, useState } from "react";
import { engineCaps, type ClientCommand, type ToolkitEditable, type ToolkitFile, type ToolkitItem } from "@seework/shared";
import { composerText as tx, serverText } from "./composerLocale";
import { Modal } from "./Modal";

export type ToolkitOpened = { file: string; content?: ToolkitFile; error?: string } | null;
export type ToolkitSaved = { file?: string; error?: string; at: number } | null;

/** نفس شرط الخادم (toolkitEdit.ts) */
export const validToolkitName = (s: string) => /^[a-z0-9][a-z0-9-]{0,63}$/.test(s);

/** إنشاء مهارة أو وكيل أو أمر، أو تعديل واحد من القائمة (item) */
export function ToolkitDialog(props: {
  kind: ToolkitEditable;
  item?: ToolkitItem;
  dir?: string;
  opened: ToolkitOpened;
  saved: ToolkitSaved;
  connected: boolean;
  send: (cmd: ClientCommand) => unknown;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { kind, item, dir, send, onSaved } = props;
  const [name, setName] = useState("");
  const [engine, setEngine] = useState<"claude-code" | "codex">(item?.engine ?? "claude-code");
  const [scope, setScope] = useState(item?.scope ?? "user");
  const [description, setDescription] = useState("");
  const [model, setModel] = useState("");
  const [body, setBody] = useState("");
  const [file, setFile] = useState<ToolkitFile | null>(null);
  const [saving, setSaving] = useState(false);
  // رد قديم من فتحة سابقة ما ينحسب
  const before = useRef(props.opened);
  const savedBefore = useRef(props.saved);

  useEffect(() => {
    if (item) send({ type: "read-toolkit", file: item.file, ...(dir ? { dir } : {}) });
  }, [item, dir, send]);
  const opened = item && props.opened !== before.current && props.opened?.file === item.file ? props.opened : null;
  useEffect(() => {
    if (!opened?.content) return;
    setFile(opened.content);
    setDescription(opened.content.description);
    setModel(opened.content.model);
    setBody(opened.content.body);
  }, [opened]);
  const result = props.saved !== savedBefore.current ? props.saved : null;
  useEffect(() => {
    if (!result) return;
    setSaving(false);
    if (!result.error) onSaved();
  }, [result, onSaved]);

  const claude = !!engineCaps(engine).agentFiles;
  const badName = !item && !!name && !validToolkitName(name);
  const ready = (item ? !!file : validToolkitName(name)) && !!body.trim() && (kind === "command" || !!description.trim());
  const error = opened?.error ?? result?.error;
  const title = item
    ? tx("عدّل {0}", "Edit {0}").replace("{0}", () => item.name)
    : { skill: tx("مهارة جديدة", "New skill"), agent: tx("وكيل جديد", "New agent"), command: tx("أمر جديد", "New command") }[kind];
  return (
    <Modal title={title} onClose={props.onClose} className="review-dialog">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!ready || saving) return;
          savedBefore.current = props.saved;
          setSaving(true);
          send({ type: "save-toolkit", draft: { kind, engine, scope, ...(dir ? { dir } : {}), name: item?.name ?? name, description, model, body, ...(file ? { file: file.file, hash: file.hash } : {}) } });
        }}
      >
        <div className="modal-body">
          {!item && (
            <label className="pr-review-field">
              {tx("الاسم", "Name")}
              <input type="text" dir="ltr" required maxLength={64} value={name} placeholder={kind === "agent" ? "code-reviewer" : "release-notes"} aria-invalid={badName} onChange={(e) => setName(e.target.value)} />
            </label>
          )}
          {badName && <p className="error-text" role="alert">{tx("حروف إنجليزية صغيرة وأرقام وشرطات فقط.", "Use only lowercase letters, numbers and hyphens.")}</p>}
          {!item && kind !== "agent" && (
            <fieldset className="review-choices">
              <legend>{tx("المحرّك", "Engine")}</legend>
              <label><input type="radio" name="toolkit-engine" checked={claude} onChange={() => setEngine("claude-code")} /> Claude</label>
              <label><input type="radio" name="toolkit-engine" checked={!claude} onChange={() => { setEngine("codex"); if (kind === "command") setScope("user"); }} /> Codex</label>
            </fieldset>
          )}
          {!item && dir && (
            <fieldset className="review-choices">
              <legend>{tx("يعمل في", "Works in")}</legend>
              <label><input type="radio" name="toolkit-scope" checked={scope === "user"} onChange={() => setScope("user")} /> {tx("كل المشاريع", "All projects")}</label>
              <label><input type="radio" name="toolkit-scope" checked={scope === "project"} disabled={!claude && kind === "command"} onChange={() => setScope("project")} /> {tx("هذا المشروع", "This project")}</label>
            </fieldset>
          )}
          {!item && scope === "project" && (
            <p className="muted">{tx("يُحفظ في مجلد المشروع. المحادثات التي لها نسخة مستقلة تراه بعد أن تحفظه في git.", "It is saved in the project folder. Chats with their own copy see it after you commit it.")}</p>
          )}
          <label className="pr-review-field">
            {kind === "command" ? tx("الوصف (اختياري)", "Description (optional)") : tx("متى يُستخدم؟", "When should it be used?")}
            <input type="text" dir="auto" maxLength={1024} required={kind !== "command"} disabled={!!item && !file} value={description} onChange={(e) => setDescription(e.target.value)} />
          </label>
          <label className="pr-review-field">
            {tx("التعليمات", "Instructions")}
            <textarea dir="auto" rows={10} required disabled={!!item && !file} value={body} onChange={(e) => setBody(e.target.value)} />
          </label>
          {claude && (
            <label className="pr-review-field">
              {tx("النموذج (اختياري)", "Model (optional)")}
              <input type="text" dir="ltr" maxLength={100} disabled={!!item && !file} value={model} placeholder="sonnet" onChange={(e) => setModel(e.target.value)} />
            </label>
          )}
          {item && !file && !error && <p className="muted" role="status">{tx("جارٍ قراءة الملف…", "Reading the file…")}</p>}
          {error && !saving && <p className="error-text" role="alert">{serverText(error)}</p>}
        </div>
        <footer className="modal-foot">
          <button type="button" className="btn" onClick={props.onClose}>{tx("إلغاء", "Cancel")}</button>
          <button type="submit" className="btn primary" disabled={!ready || saving || !props.connected}>{saving ? tx("جارٍ الحفظ…", "Saving…") : tx("احفظ", "Save")}</button>
        </footer>
      </form>
    </Modal>
  );
}
