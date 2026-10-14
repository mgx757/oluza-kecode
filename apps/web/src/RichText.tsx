import { Fragment } from "react";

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
      out.push(
        <pre key={`c${i}`} className="code-block" dir="ltr" data-lang={parts[i + 1] || undefined}>
          <code>{parts[i + 2].replace(/\n$/, "")}</code>
        </pre>,
      );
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
