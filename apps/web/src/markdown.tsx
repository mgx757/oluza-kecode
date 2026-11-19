import { Fragment, type ReactNode } from "react";

/**
 * Markdown آمن لعرض SKILL.md: يبني عناصر React بنفسه (بدون dangerouslySetInnerHTML)، فأي HTML خام
 * (وسوم، سكربتات، onclick) يظهر نصاً مهرّباً ولا يُنفَّذ أبداً. الروابط http/https/mailto بس (والباقي نص)،
 * والصور تظهر كنص بديل (ما نحمّل موارد خارجية).
 */

export type Block =
  | { t: "h"; level: number; text: string }
  | { t: "p"; text: string }
  | { t: "code"; lang: string; code: string }
  | { t: "ul" | "ol"; items: string[] }
  | { t: "quote"; text: string }
  | { t: "hr" }
  | { t: "table"; head: string[]; rows: string[][] };

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());

/** يقسّم النص لكتل (عناوين، كود، قوائم، اقتباس، جداول، فقرات) */
export function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const out: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({ t: "p", text: para.join(" ").trim() });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^\s*(```+|~~~+)\s*([\w+-]*)/.exec(line);
    if (fence) {
      flush();
      const mark = fence[1][0];
      const body: string[] = [];
      for (i++; i < lines.length && !new RegExp(`^\\s*${mark}{3,}\\s*$`).test(lines[i]); i++) body.push(lines[i]);
      out.push({ t: "code", lang: fence[2], code: body.join("\n") });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      flush();
      out.push({ t: "h", level: h[1].length, text: h[2] });
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      out.push({ t: "hr" });
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const q: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) q.push(lines[i].replace(/^\s*>\s?/, ""));
      i--;
      out.push({ t: "quote", text: q.join(" ").trim() });
      continue;
    }
    const li = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      flush();
      const ordered = /\d/.test(li[1]);
      const items: string[] = [];
      for (; i < lines.length; i++) {
        const m = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (m && /\d/.test(m[1]) === ordered) items.push(m[2]);
        else if (/^\s{2,}\S/.test(lines[i]) && items.length) items[items.length - 1] += " " + lines[i].trim();
        else break;
      }
      i--;
      out.push({ t: ordered ? "ol" : "ul", items });
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      flush();
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) rows.push(cells(lines[i]));
      i--;
      out.push({ t: "table", head, rows });
      continue;
    }
    para.push(line.trim());
  }
  flush();
  return out;
}

/** رابط مسموح؟ (http/https/mailto فقط؛ javascript: وdata: وغيرها لا) */
export function safeHref(raw: string): string | null {
  const u = raw.trim();
  if (!/^(https?:\/\/|mailto:)/i.test(u)) return null;
  try {
    const url = new URL(u);
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/** النص داخل السطر: `كود`، **غامق**، *مائل*، [نص](رابط)، ![بديل](صورة) → نص */
export function Inline({ text }: { text: string }): ReactNode {
  const re = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\*\*([^*]+)\*\*|__([^_]+)__|(?<![*\w])\*([^*\s][^*]*)\*(?!\w)|!\[([^\]]*)\]\(([^)\s]*)[^)]*\)|\[([^\]]+)\]\(([^)\s]*)[^)]*\)/g;
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    if (m[2] !== undefined) {
      out.push(
        <code key={k++} dir="ltr" className="md-code">
          {m[2].trim()}
        </code>,
      );
    } else if (m[3] !== undefined || m[4] !== undefined) out.push(<strong key={k++}>{m[3] ?? m[4]}</strong>);
    else if (m[5] !== undefined) out.push(<em key={k++}>{m[5]}</em>);
    else if (m[6] !== undefined) out.push(<Fragment key={k++}>{m[6] ? `[صورة: ${m[6]}]` : "[صورة]"}</Fragment>);
    else {
      const href = safeHref(m[9]);
      out.push(
        href ? (
          <a key={k++} href={href} target="_blank" rel="noopener noreferrer nofollow">
            {m[8]}
          </a>
        ) : (
          <Fragment key={k++}>{m[8]}</Fragment>
        ),
      );
    }
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}

/** عرض الكتل. العناوين تنزل مستوى (h1 → h3) عشان ما تنافس عنوان الصفحة */
export function Markdown({ source }: { source: string }) {
  const blocks = parseBlocks(source);
  return (
    <div className="md">
      {blocks.map((b, i) => {
        switch (b.t) {
          case "h": {
            const Tag = `h${Math.min(6, b.level + 2)}` as "h3";
            return (
              <Tag key={i} dir="auto">
                <Inline text={b.text} />
              </Tag>
            );
          }
          case "p":
            return (
              <p key={i} dir="auto">
                <Inline text={b.text} />
              </p>
            );
          case "code":
            return (
              <pre key={i} className="md-pre" dir="ltr" data-lang={b.lang || undefined}>
                <code>{b.code}</code>
              </pre>
            );
          case "ul":
          case "ol": {
            const Tag = b.t;
            return (
              <Tag key={i} dir="auto">
                {b.items.map((it, j) => (
                  <li key={j}>
                    <Inline text={it} />
                  </li>
                ))}
              </Tag>
            );
          }
          case "quote":
            return (
              <blockquote key={i} dir="auto">
                <Inline text={b.text} />
              </blockquote>
            );
          case "hr":
            return <hr key={i} />;
          case "table":
            return (
              <div key={i} className="md-table" dir="auto">
                <table>
                  <thead>
                    <tr>
                      {b.head.map((c, j) => (
                        <th key={j}>
                          <Inline text={c} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, j) => (
                      <tr key={j}>
                        {r.map((c, n) => (
                          <td key={n}>
                            <Inline text={c} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
        }
      })}
    </div>
  );
}
