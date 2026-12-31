import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { INSTRUCTION_FILES, type ClientCommand, type InstructionFile } from "@seework/shared";
import { composerText as tx, serverText } from "./composerLocale";
import { instructionsStore } from "./instructionsStore";

/** تعليمات المشروع: الملف اللي يقراه الوكيل مع كل محادثة. تنحفظ في مجلد المشروع نفسه */
export function ProjectInstructions(props: { dir: string; connected: boolean; send: (cmd: ClientCommand) => boolean }) {
  const { dir, connected, send } = props;
  const last = useSyncExternalStore(instructionsStore.subscribe, instructionsStore.get, instructionsStore.get);
  const loaded = last?.dir === dir ? last : null;
  const [name, setName] = useState<InstructionFile["name"]>("CLAUDE.md");
  /** كل مسودة مع بصمة النسخة اللي بدأت منها: تحديث الملفات بعدها ما يخليها تكتب فوق تغيير من برا */
  const [drafts, setDrafts] = useState<Partial<Record<InstructionFile["name"], { text: string; hash?: string | undefined }>>>({});
  const submitted = useRef<{ name: InstructionFile["name"]; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (connected) send({ type: "read-instructions", dir });
  }, [dir, connected]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setSaving(false);
    // الرد ممكن ضاع مع انقطاع الاتصال: الملف فيه نفس اللي أرسلناه = انحفظ
    const sent = submitted.current;
    const lost = sent && loaded?.files?.some((f) => f.name === sent.name && f.text.trimEnd() === sent.text.replace(/\r\n/g, "\n").trimEnd()) ? sent.name : undefined;
    const done = loaded?.saved ?? lost;
    // كتب شي بعد ما ضغط حفظ: يبقى، وبصمته النسخة اللي انحفظت
    if (done) setDrafts((d) => ({ ...d, [done]: d[done] && d[done].text !== sent?.text ? { text: d[done].text, hash: loaded?.files?.find((f) => f.name === done)?.hash } : undefined }));
  }, [loaded]);
  const file = loaded?.files?.find((f) => f.name === name);
  const draft = drafts[name];
  const text = draft?.text ?? file?.text ?? "";
  const hash = draft ? draft.hash : file?.hash;
  const changed = !!draft && draft.text !== file?.text;
  return (
    <section aria-labelledby="set-instructions" className="field">
      <strong id="set-instructions">{tx("تعليمات المشروع", "Project instructions")}</strong>
      <small className="muted">{tx("يقرؤها الوكيل مع كل محادثة جديدة: طريقة تشغيل المشروع، والقواعد، والممنوع. تُحفظ في مجلد المشروع، والمحادثات التي لها نسخة مستقلة ترى التعديل بعد أن تحفظه في git.", "The agent reads them in every new chat: how to run the project, its rules and what to avoid. They are saved in the project folder. Chats with their own copy see changes after you commit them.")}</small>
      <div role="radiogroup" aria-label={tx("الملف", "File")} className="memory-kinds memory-tabs">
        {INSTRUCTION_FILES.map((n) => (
          <button key={n} type="button" role="radio" aria-checked={name === n} onClick={() => setName(n)}>
            <bdi>{n}</bdi><small>{n === "CLAUDE.md" ? "Claude" : tx("Codex وOpenCode وغيرها", "Codex, OpenCode and others")}</small>
          </button>
        ))}
      </div>
      {!loaded && <p className="muted" role="status">{tx("جارٍ قراءة الملف…", "Reading the file…")}</p>}
      {loaded?.files && (
        <>
          <textarea className="textarea" dir={text ? "auto" : undefined} rows={14} spellCheck={false} aria-label={name} value={text} placeholder={tx("مثال:\nنشغّل المشروع بـ pnpm dev.\nنصوص الواجهة بالعربية.\nلا تعدّل مجلد migrations.", "Example:\nRun the project with pnpm dev.\nKeep functions small.\nDon't edit the migrations folder.")} onChange={(e) => setDrafts({ ...drafts, [name]: { text: e.target.value, hash } })} />
          <div className="row">
            <button type="button" className="btn small primary" disabled={!connected || saving || !changed || !text.trim()} onClick={() => { if (send({ type: "save-instructions", dir, name, text, ...(hash ? { hash } : {}) })) { submitted.current = { name, text }; setSaving(true); } }}>
              {saving ? tx("جارٍ الحفظ…", "Saving…") : file?.hash ? tx("احفظ التعليمات", "Save instructions") : tx("أنشئ الملف", "Create the file")}
            </button>
            {loaded.saved === name && !changed && <span className="muted small-text" role="status">{tx("حُفظت.", "Saved.")}</span>}
          </div>
        </>
      )}
      {loaded?.error && <p className="form-error" role="alert">{serverText(loaded.error)}</p>}
    </section>
  );
}
