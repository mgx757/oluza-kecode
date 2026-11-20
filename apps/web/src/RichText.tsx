import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { IconCheck, IconCopy } from "./icons";

/** أقصى ارتفاع للكتلة قبل «عرض الكل» (يطابق max-height في CSS) */
const CODE_MAX = 420;

/**
 * سطر فتح الكتلة: ```ts أو ```ts src/a.ts أو ```ts:src/a.ts أو ```ts title="a.ts" أو ```src/a.ts.
 * يرجّع اللغة واسم الملف لو معروف.
 */
export function parseFence(info: string): { lang?: string; file?: string } {
  const t = info.trim();
  if (!t) return {};
  const title = /(?:title|file|filename)=["']?([^"'\s]+)["']?/.exec(t);
  const [head, ...rest] = t.split(/\s+/);
  const colon = /^([\w+#-]+):(.+)$/.exec(head);
  if (colon) return { lang: colon[1], file: title?.[1] ?? colon[2] };
  // كلمة وحدة فيها نقطة أو / = اسم ملف بدون لغة؛ اللغة من الامتداد
  if (/[./\\]/.test(head) && !rest.length) return { lang: head.split(".").pop()?.toLowerCase(), file: head };
  const file = title?.[1] ?? rest.find((x) => /[./\\]/.test(x) && !x.includes("="));
  return { lang: head, ...(file ? { file } : {}) };
}

/** كتلة كود: رأس فيه اللغة واسم الملف وزر نسخ، وارتفاع أقصى 420px مع «عرض الكل»، وتمرير أفقي، والكود LTR دائماً */
function CodeBlock({ code, lang, file }: { code: string; lang?: string; file?: string }) {
  const [done, setDone] = useState(false);
  const [all, setAll] = useState(false);
  const [tall, setTall] = useState(false);
  const pre = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    const el = pre.current;
    if (el) setTall(el.scrollHeight > CODE_MAX + 4);
  }, [code]);
  return (
    <figure className={`code-fig ${tall && !all ? "clipped" : ""}`} dir="ltr">
      <figcaption className="code-head">
        <span className="code-lang mono">{lang || "code"}</span>
        {file && (
          <span className="code-file mono" title={file}>
            {file}
          </span>
        )}
        <button
          type="button"
          className="code-copy"
          aria-label={done ? "تم النسخ" : "نسخ الكود"}
          title={done ? "تم النسخ" : "نسخ الكود"}
          onClick={() => {
            void navigator.clipboard
              .writeText(code)
              .then(() => {
                setDone(true);
                setTimeout(() => setDone(false), 1500);
              })
              .catch(() => {});
          }}
        >
          {done ? <IconCheck size={13} /> : <IconCopy size={13} />}
          <span>{done ? "تم النسخ" : "نسخ"}</span>
        </button>
      </figcaption>
      <pre ref={pre} className="code-block" data-lang={lang || undefined} style={all ? { maxHeight: "none" } : undefined}>
        <code>{code}</code>
      </pre>
      {tall && (
        <button type="button" className="code-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? "عرض أقل" : "عرض الكل"}
        </button>
      )}
    </figure>
  );
}

/**
 * عرض مبسّط لنص Claude: كتل الكود ``` والكود المضمّن `x` تُعزل باتجاه LTR،
 * والباقي يأخذ اتجاهه تلقائياً من أول حرف (عربي → يمين، إنجليزي → يسار).
 * بدون هذا العزل، خوارزمية bidi تبعثر الكود داخل الجمل العربية.
 */
export function RichText({ text }: { text: string }) {
  const parts = text.split(/```([^\n`]*)\n?([\s\S]*?)```/g);
  const out: React.ReactNode[] = [];
  for (let i = 0; i < parts.length; i += 3) {
    const prose = parts[i];
    if (prose.trim()) {
      prose
        .trim()
        .split(/\n{2,}/)
        .forEach((para, j) =>
          out.push(
            <p key={`p${i}-${j}`} dir="auto">
              <Inline text={para} />
            </p>,
          ),
        );
    }
    if (i + 2 < parts.length) {
      const { lang, file } = parseFence(parts[i + 1] ?? "");
      out.push(<CodeBlock key={`c${i}`} code={parts[i + 2].replace(/\n$/, "")} lang={lang} file={file} />);
    }
  }
  return <div className="rich">{out}</div>;
}

function Inline({ text }: { text: string }) {
  const segs = text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g);
  return (
    <>
      {segs.map((s, i) => {
        if (s.startsWith("`") && s.endsWith("`") && s.length > 2) {
          return (
            <bdi key={i}>
              <code className="inline-code" dir="ltr">
                {s.slice(1, -1)}
              </code>
            </bdi>
          );
        }
        if (s.startsWith("**") && s.endsWith("**") && s.length > 4) return <strong key={i}>{s.slice(2, -2)}</strong>;
        return <Fragment key={i}>{s}</Fragment>;
      })}
    </>
  );
}
