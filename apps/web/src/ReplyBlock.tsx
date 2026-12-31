import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { composerText as tx } from "./composerLocale";
import { editedBlock, saveBlockEdit } from "./blockEdits";
import { highlightCode } from "./codeHighlight";
import { isDraftBlock } from "./markdownModel";
import { Ms } from "./seework/Ms";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
/** بعد آخر حرف */
const SAVE_MS = 400;

/** كتلة كود أو نص جاهز داخل الرد: تضغط داخلها وتكتب مباشرة، والتعديل ينحفظ لحاله. النسخ ياخذ النص بعد تعديله */
export function ReplyBlock({ lang, text }: { lang: string; text: string }) {
  const draft = isDraftBlock(lang, text);
  const [edited, setEdited] = useState<{ of: string; text: string | null }>(() => ({ of: text, text: editedBlock(text) }));
  // الرد وهو ينكتب يكبر تحت نفس الكتلة: التعديل المحفوظ يخص نصاً واحداً
  if (edited.of !== text) setEdited({ of: text, text: editedBlock(text) });
  const now = (edited.of === text ? edited.text : null) ?? text;
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  // النص في الصفحة ملك المستخدم وهو يكتب: ما نلمسه إلا لو اختلف (رجوع للأصل، أو الرد لسه ينكتب)
  useIsoLayoutEffect(() => {
    if (box.current && box.current.textContent !== now) box.current.textContent = now;
  }, [now]);
  // بعد ما يتحدّث النص فوق: الألوان على مواضع في النص نفسه
  useIsoLayoutEffect(() => (box.current && !draft ? highlightCode(box.current, lang) : undefined), [now, lang, draft]);
  const keep = (next: string | null) => {
    clearTimeout(timer.current);
    timer.current = undefined;
    const value = next === text ? null : next;
    saveBlockEdit(text, value);
    setEdited({ of: text, text: value });
  };
  const typed = () => box.current?.textContent ?? now;
  const flush = () => {
    if (timer.current !== undefined) keep(typed());
  };
  // طلع من المحادثة قبل ما ينحفظ آخر حرف
  const leave = useRef(() => {});
  leave.current = () => {
    if (timer.current !== undefined) saveBlockEdit(text, typed() === text ? null : typed());
    clearTimeout(timer.current);
  };
  useIsoLayoutEffect(() => () => leave.current(), []);
  const name = draft ? tx("نص", "Text") : lang || tx("كود", "Code");
  const button = (icon: Parameters<typeof Ms>[0]["n"], label: string, onClick: () => void) => (
    <button type="button" aria-label={label} title={label} onClick={onClick}><Ms n={icon} className="text-icon-md" /></button>
  );
  const field = {
    ref: (el: HTMLElement | null) => { box.current = el; },
    contentEditable: "plaintext-only" as const,
    suppressContentEditableWarning: true,
    role: "textbox",
    "aria-multiline": true,
    "aria-label": tx(`${name}: اكتب مباشرة ويُحفظ التعديل`, `${name}: type here and your edit is saved`),
    spellCheck: false,
    onInput: () => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => keep(typed()), SAVE_MS);
    },
    onBlur: flush,
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
      // الحروف تبقى داخل الكتلة، ما توصل لاختصارات التطبيق
      e.stopPropagation();
      if (e.key === "Escape") e.currentTarget.blur();
    },
  };
  return (
    <div className={`reply-block${draft ? " draft" : ""}`} dir={draft ? undefined : "ltr"}>
      <div className="reply-block-head">
        <span>{name}{edited.text !== null && <small> · {tx("معدّل", "edited")}</small>}</span>
        <span className="reply-block-tools">
          {edited.text !== null && button("undo", tx("استعادة النص الأصلي", "Restore the original"), () => keep(null))}
          {button(copied ? "check" : "content_copy", copied ? tx("تم النسخ", "Copied") : tx("نسخ", "Copy"), () => {
            void navigator.clipboard.writeText(typed()).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }).catch(() => {});
          })}
        </span>
      </div>
      {draft
        ? <div className="reply-block-text" dir="auto" {...field}>{now}</div>
        : <pre className="code-block" dir="ltr"><code {...field}>{now}</code></pre>}
    </div>
  );
}
