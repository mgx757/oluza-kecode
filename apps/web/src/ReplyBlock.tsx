import { useLayoutEffect, useRef, useState } from "react";
import { composerText as tx } from "./composerLocale";
import { editedBlock, saveBlockEdit } from "./blockEdits";
import { isDraftBlock } from "./markdownModel";
import { Ms } from "./seework/Ms";

/** كتلة كود أو نص جاهز داخل الرد: اسم اللغة، ومقابله تعديل ونسخ. النسخ ياخذ النص بعد تعديله */
export function ReplyBlock({ lang, text }: { lang: string; text: string }) {
  const draft = isDraftBlock(lang, text);
  const [edited, setEdited] = useState<{ of: string; text: string | null }>(() => ({ of: text, text: editedBlock(text) }));
  // الرد وهو ينكتب يكبر تحت نفس الكتلة: التعديل المحفوظ يخص نصاً واحداً
  if (edited.of !== text) setEdited({ of: text, text: editedBlock(text) });
  const now = (edited.of === text ? edited.text : null) ?? text;
  const [typing, setTyping] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [typing]);
  const keep = (next: string | null) => {
    saveBlockEdit(text, next);
    setEdited({ of: text, text: next === text ? null : next });
    setTyping(null);
  };
  const name = draft ? tx("نص", "Text") : lang || tx("كود", "Code");
  const button = (icon: Parameters<typeof Ms>[0]["n"], label: string, onClick: () => void) => (
    <button type="button" aria-label={label} title={label} onClick={onClick}><Ms n={icon} className="text-[16px]" /></button>
  );
  return (
    <div className={`reply-block${draft ? " draft" : ""}`} dir={draft ? undefined : "ltr"}>
      <div className="reply-block-head">
        <span>{name}{edited.text !== null && typing === null && <small> · {tx("معدّل", "edited")}</small>}</span>
        <span className="reply-block-tools">
          {typing !== null ? (
            <>
              {button("close", tx("إلغاء التعديل", "Cancel edit"), () => setTyping(null))}
              {button("check", tx("حفظ التعديل", "Save edit"), () => keep(typing))}
            </>
          ) : (
            <>
              {edited.text !== null && button("undo", tx("رجّع النص الأصلي", "Restore the original"), () => keep(null))}
              {button("edit", tx("تعديل", "Edit"), () => setTyping(now))}
              {button(copied ? "check" : "content_copy", copied ? tx("تم النسخ", "Copied") : tx("نسخ", "Copy"), () => {
                void navigator.clipboard.writeText(now).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }).catch(() => {});
              })}
            </>
          )}
        </span>
      </div>
      {typing !== null ? (
        <textarea
          ref={area}
          className="reply-block-edit"
          aria-label={tx(`تعديل: ${name}`, `Edit: ${name}`)}
          dir={draft ? "auto" : "ltr"}
          spellCheck={draft}
          autoFocus
          value={typing}
          onChange={(e) => setTyping(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") {
              e.stopPropagation();
              setTyping(null);
            } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) keep(typing);
          }}
        />
      ) : draft ? (
        <div className="reply-block-text">{now.split("\n").map((line, i) => <p key={i} dir="auto">{line || "\u00a0"}</p>)}</div>
      ) : (
        <pre className="code-block" dir="ltr"><code>{now}</code></pre>
      )}
    </div>
  );
}
