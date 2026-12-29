import { codeTokens, type TokenKind } from "./codeTokens";

/**
 * يلوّن كتلة الكود بـ CSS Custom Highlight: النص يبقى نصاً عادياً بدون وسوم داخله، لأن المستخدم يكتب في الكتلة نفسها،
 * والنسخ ياخذه مثل ما هو. متصفح ما يدعمها يعرض الكود بلون واحد مثل قبل.
 */
const supported = () => typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight === "function";

function registry(kind: TokenKind): Highlight {
  const name = `sw-${kind}`;
  let h = CSS.highlights.get(name);
  if (!h) CSS.highlights.set(name, (h = new Highlight()));
  return h;
}

/** يلوّن اللي داخل العنصر الحين، ويرجع اللي يشيل ألوانه */
export function highlightCode(el: HTMLElement, lang: string): () => void {
  if (!supported()) return () => {};
  // الكتابة داخل الكتلة ممكن تقسم النص لأكثر من عقدة
  const nodes: { node: Text; at: number }[] = [];
  let text = "";
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    nodes.push({ node: n, at: text.length });
    text += n.data;
  }
  const added: [Highlight, Range][] = [];
  let k = 0;
  for (const t of codeTokens(lang, text)) {
    while (nodes[k + 1] && nodes[k + 1]!.at <= t.from) k++;
    let e = k;
    while (nodes[e + 1] && nodes[e + 1]!.at < t.to) e++;
    const range = new Range();
    range.setStart(nodes[k]!.node, t.from - nodes[k]!.at);
    range.setEnd(nodes[e]!.node, t.to - nodes[e]!.at);
    const h = registry(t.kind);
    h.add(range);
    added.push([h, range]);
  }
  return () => {
    for (const [h, r] of added) h.delete(r);
  };
}

