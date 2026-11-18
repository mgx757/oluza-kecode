import { Fragment, useState } from "react";
import { IconCheck, IconCopy } from "./icons";

/** كتلة كود: رأس فيه اسم اللغة وزر نسخ، والكود LTR دائماً */
function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  const [done, setDone] = useState(false);
  return (
    <figure className="code-fig" dir="ltr">
      <figcaption className="code-head">
        <span className="code-lang mono">{lang || "code"}</span>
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
      <pre className="code-block" data-lang={lang || undefined}>
        <code>{code}</code>
      </pre>
    </figure>
  );
}

/**
 * عرض مبسّط لنص Claude: كتل الكود ``` والكود المضمّن `x` تُعزل باتجاه LTR،
 * والباقي يأخذ اتجاهه تلقائياً من أول حرف (عربي → يمين، إنجليزي → يسار).
 * بدون هذا العزل، خوارزمية bidi تبعثر الكود داخل الجمل العربية.
 */
export function RichText({ text }: { text: string }) {
  const parts = text.split(/```(\w*)\n?([\s\S]*?)```/g);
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
      out.push(<CodeBlock key={`c${i}`} code={parts[i + 2].replace(/\n$/, "")} lang={parts[i + 1] || undefined} />);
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
