import { Fragment, memo, useContext, useMemo } from "react";
import { mediaType } from "@seework/shared";
import { composerText as tx } from "./composerLocale";
import { blockText, leadParts, parseInline, parseMarkdown, replyDir, textDir, type Dir, type Inline, type MdBlock } from "./markdownModel";
import { EXTERNAL_REL, externalHref } from "./safeUrl";
import { FileLink } from "./DocView";
import { codeFile, inlineImage, localMedia } from "./media";
import { ReplyBlock } from "./ReplyBlock";
import { MediaRev, MediaScope, MediaView } from "./MediaView";

/**
 * رد الوكيل منسّقاً: عناوين وقوائم وجداول وكود وروابط، وكل كتلة باتجاه نصها (عربي من اليمين، إنجليزي من اليسار، والكود دايماً من اليسار).
 * النص اللي بينفّذ (خطة، مهمة تفويض) ما يمر من هنا: RichText يعرضه حرفياً ويبيّن حروفه المخفية
 */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  const page: Dir = typeof document !== "undefined" && document.documentElement.dir === "ltr" ? "ltr" : "rtl";
  const base = useMemo(() => replyDir(text, page), [text, page]);
  return <div className="rich md" dir={base}>{blocks.map((b, i) => <Block key={i} block={b} base={base} />)}</div>;
});

/** نص اتجاهه غير اتجاه مكانه: ينعزل وترتيبه الداخلي صح، ويبقى محاذياً لإخوانه (عنصر إنجليزي في قائمة عربية جنب نقطته) */
function Run({ text, dir }: { text: string; dir: Dir }) {
  const own = textDir(text, dir);
  const kids = <Inlines nodes={parseInline(text)} />;
  return own === dir ? kids : <bdi dir={own}>{kids}</bdi>;
}

function Block({ block: b, base }: { block: MdBlock; base: Dir }): React.ReactNode {
  switch (b.t) {
    case "p":
      return <>{leadParts(b.text).map((x, i) => (
        <Fragment key={i}>
          {x.label && <p className="md-label" dir={textDir(x.label, base)}>{x.label}</p>}
          <p className={x.label ? "md-label-text" : undefined} dir={textDir(x.text, base)}><Inlines nodes={parseInline(x.text)} /></p>
        </Fragment>
      ))}</>;
    case "h": {
      // عناوين الرد تحت عناوين الصفحة، وتبقى محاذية له حتى لو كلها إنجليزي
      const H = `h${Math.min(6, b.level + 2)}` as "h3";
      return <H className={`md-h md-h${Math.min(4, b.level)}`} dir={base}><Run text={b.text} dir={base} /></H>;
    }
    case "code":
      return <ReplyBlock lang={b.lang} text={b.text} />;
    case "hr":
      return <hr className="md-hr" />;
    case "quote": {
      const dir = textDir(blockText(b), base);
      return <blockquote className="md-quote" dir={dir}>{b.blocks.map((x, i) => <Block key={i} block={x} base={dir} />)}</blockquote>;
    }
    case "list": {
      const dir = textDir(blockText(b), base);
      const items = b.items.map((it, i) => (
        <li key={i} className={it.done === undefined ? undefined : "md-task"}>
          {it.done !== undefined && <span className={`md-check${it.done ? " done" : ""}`} role="img" aria-label={it.done ? tx("تم", "Done") : tx("ليس بعد", "Not done")}>{it.done ? "✓" : ""}</span>}
          {it.blocks.map((x, k) => (x.t === "p" ? <div key={k} className="md-item"><Run text={x.text} dir={dir} /></div> : <Block key={k} block={x} base={dir} />))}
        </li>
      ));
      return b.ordered ? <ol dir={dir} start={b.start}>{items}</ol> : <ul dir={dir}>{items}</ul>;
    }
    case "table": {
      const dir = textDir(blockText(b), base);
      const cell = (text: string, i: number, H: "th" | "td") => <H key={i} className={cellSize(text)} style={b.align[i] && b.align[i] !== "start" ? { textAlign: b.align[i] } : undefined}><Run text={text} dir={dir} /></H>;
      return (
        <div className="md-table" dir={dir} role="region" aria-label={tx("جدول", "Table")} tabIndex={0}>
          <table>
            <thead><tr>{b.head.map((c, i) => cell(c, i, "th"))}</tr></thead>
            <tbody>{b.rows.map((r, k) => <tr key={k}>{r.map((c, i) => cell(c, i, "td"))}</tr>)}</tbody>
          </table>
        </div>
      );
    }
  }
}

/** جدول عريض يتمرر: القيمة القصيرة تبقى سطراً، والكلام الطويل ما ينضغط كلمة كلمة */
function cellSize(text: string): string | undefined {
  const n = flat(parseInline(text)).length;
  return n > 24 ? "md-long" : n > 16 ? "md-mid" : undefined;
}

function Inlines({ nodes }: { nodes: Inline[] }): React.ReactNode {
  const media = useContext(MediaScope);
  const rev = useContext(MediaRev);
  return nodes.map((n, i) => {
    switch (n.t) {
      case "text":
        return <Fragment key={i}>{n.text}</Fragment>;
      case "br":
        return <br key={i} />;
      case "code":
        return <Code key={i} text={n.text} />;
      case "b":
        return <strong key={i}><Inlines nodes={n.kids} /></strong>;
      case "i":
        return <em key={i}><Inlines nodes={n.kids} /></em>;
      case "s":
        return <del key={i}><Inlines nodes={n.kids} /></del>;
      case "a": {
        const openedHref = externalHref(n.href);
        const label = flat(n.kids);
        if (n.img && media) {
          if (inlineImage(n.href)) return <img key={i} className="media-inline" src={n.href} alt={label} />;
          const path = localMedia(n.href);
          if (path) return <MediaView key={i} media={{ path, kind: mediaType(path)!.kind, rev }} alt={label === n.href ? "" : label} />;
        }
        // مسار ملف أو رابط بنوع ثاني (file:, javascript:): نص بس، ومساره في التلميح
        if (!openedHref) return <Code key={i} text={label} title={n.href} />;
        return <bdi key={i} dir={textDir(label, "ltr")}><a href={openedHref} title={openedHref} target="_blank" rel={EXTERNAL_REL}><Inlines nodes={n.kids} /></a></bdi>;
      }
    }
  });
}

const flat = (nodes: Inline[]): string => nodes.map((n) => (n.t === "br" ? " " : "kids" in n ? flat(n.kids) : n.text)).join("");

/** الكود معزول ومن اليسار، إلا لو كله عربي (نص زر مثلاً). ومسار ملف في المحادثة ينفتح بضغطة */
function Code({ text, title }: { text: string; title?: string }) {
  const scope = useContext(MediaScope);
  const file = scope && codeFile(title ?? text);
  if (file) return <bdi><FileLink text={text} path={file.path} line={file.line} /></bdi>;
  return <bdi><code className="inline-code" dir={textDir(text, "ltr")} title={title}>{text}</code></bdi>;
}
