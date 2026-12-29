import { useEffect, useState, useSyncExternalStore } from "react";
import { INSTRUCTION_FILES, type ClientCommand, type InstructionFile } from "@seework/shared";
import { composerText as tx, serverText } from "./composerLocale";
import { instructionsStore } from "./instructionsStore";

/** تعليمات المشروع: الملف اللي يقراه الوكيل مع كل محادثة. تنحفظ في مجلد المشروع نفسه */
export function ProjectInstructions(props: { dir: string; connected: boolean; send: (cmd: ClientCommand) => boolean }) {
  const { dir, connected, send } = props;
  const last = useSyncExternalStore(instructionsStore.subscribe, instructionsStore.get, instructionsStore.get);
  const loaded = last?.dir === dir ? last : null;
  const [name, setName] = useState<InstructionFile["name"]>("CLAUDE.md");
  const [drafts, setDrafts] = useState<Partial<Record<InstructionFile["name"], string>>>({});
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (connected) send({ type: "read-instructions", dir });
  }, [dir, connected]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setSaving(false);
    const done = loaded?.saved;
    if (done) setDrafts((d) => ({ ...d, [done]: undefined }));
  }, [loaded]);
  const file = loaded?.files?.find((f) => f.name === name);
  const text = drafts[name] ?? file?.text ?? "";
  const changed = drafts[name] !== undefined && drafts[name] !== file?.text;
  return (
    <section aria-labelledby="set-instructions" className="field">
      <strong id="set-instructions">{tx("تعليمات المشروع", "Project instructions")}</strong>
      <small className="muted">{tx("الوكيل يقراها مع كل محادثة جديدة: طريقة تشغيل المشروع، والقواعد، والممنوع. تنحفظ في مجلد المشروع، والمحادثات اللي لها نسخة مستقلة تشوف التعديل بعد ما تحفظه في git.", "The agent reads them in every new chat: how to run the project, its rules and what to avoid. They are saved in the project folder. Chats with their own copy see changes after you commit them.")}</small>
      <div role="radiogroup" aria-label={tx("الملف", "File")} className="memory-kinds memory-tabs">
        {INSTRUCTION_FILES.map((n) => (
          <button key={n} type="button" role="radio" aria-checked={name === n} onClick={() => setName(n)}>
            <bdi>{n}</bdi><small>{n === "CLAUDE.md" ? "Claude" : tx("Codex وOpenCode وغيرهم", "Codex, OpenCode and others")}</small>
          </button>
        ))}
      </div>
      {!loaded && <p className="muted" role="status">{tx("نقرأ الملف…", "Reading the file…")}</p>}
      {loaded?.files && (
        <>
          <textarea className="textarea" dir={text ? "auto" : undefined} rows={14} spellCheck={false} aria-label={name} value={text} placeholder={tx("مثال:\nنشغّل المشروع بـ pnpm dev.\nنصوص الواجهة بالعربي.\nلا تعدّل مجلد migrations.", "Example:\nRun the project with pnpm dev.\nKeep functions small.\nDon't edit the migrations folder.")} onChange={(e) => setDrafts({ ...drafts, [name]: e.target.value })} />
          <div className="row">
            <button type="button" className="btn small primary" disabled={!connected || saving || !changed || !text.trim()} onClick={() => { if (send({ type: "save-instructions", dir, name, text, ...(file?.hash ? { hash: file.hash } : {}) })) setSaving(true); }}>
              {saving ? tx("نحفظ…", "Saving…") : file?.hash ? tx("احفظ التعليمات", "Save instructions") : tx("أنشئ الملف", "Create the file")}
            </button>
            {loaded.saved === name && !changed && <span className="muted small-text" role="status">{tx("انحفظت.", "Saved.")}</span>}
          </div>
        </>
      )}
      {loaded?.error && <p className="form-error" role="alert">{serverText(loaded.error)}</p>}
    </section>
  );
}
