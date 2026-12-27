/**
 * تحليل ردود الوكيل (markdown) إلى كتل: عناوين، قوائم، جداول، كود، اقتباس، وفقرات. بدون HTML: أي وسم يبقى نصاً.
 * الاتجاه ينحسب لكل كتلة من نصها (بدون الكود والروابط)، لأن الرد الواحد يخلط عربي وإنجليزي.
 */
export type Dir = "rtl" | "ltr";
export type Align = "start" | "center" | "end";
export interface ListItem {
  /** عنصر «- [x]»: تم أو لا */
  done?: boolean;
  blocks: MdBlock[];
}
export type MdBlock =
  | { t: "p"; text: string }
  | { t: "h"; level: number; text: string }
  | { t: "code"; lang: string; text: string }
  | { t: "hr" }
  | { t: "quote"; blocks: MdBlock[] }
  | { t: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { t: "table"; head: string[]; align: Align[]; rows: string[][] };

/** تداخل أعمق من كذا (قوائم داخل قوائم) ينعرض فقرة عادية */
const MAX_DEPTH = 8;

/** «وش فيه: …» أول السطر: عنوان قصير وبعده كلام. بخط عريض ينقبل أطول، وبدونه ثلاث كلمات بالكثير */
const BOLD_LEAD = /^\*\*([^*\n]{2,48}?)\s*(?:[:：]\*\*|\*\*\s*[:：])\s+(\S.*)$/;
const PLAIN_LEAD = /^(\p{L}[\p{L}\p{M}\p{N}]*(?: [\p{L}\p{M}\p{N}]+){0,2})[:：]\s+(\S.*)$/u;
/** كلام أقصر من كذا يبقى مع عنوانه في سطر واحد */
const MIN_LEAD_TEXT = 24;

/** الفقرة مقسومة عند كل سطر يبدأ بعنوان قصير، فينعرض العنوان أكبر وكلامه تحته */
export function leadParts(text: string): { label?: string; text: string }[] {
  const out: { label?: string; text: string }[] = [];
  for (const line of text.split("\n")) {
    const m = BOLD_LEAD.exec(line) ?? PLAIN_LEAD.exec(line);
    const last = out.at(-1);
    if (m && m[2]!.length >= MIN_LEAD_TEXT) out.push({ label: m[1]!.trim(), text: m[2]! });
    else if (last) last.text += `\n${line}`;
    else out.push({ text: line });
  }
  return out;
}

/** وسم نطلبه من الوكيل للنص اللي كتبه عشان تستخدمه في مكان ثاني (draftBlock.ts في الخادم) */
const DRAFT_LANG = /^draft$/i;
const PLAIN_LANG = /^(?:|text|txt|plaintext)$/i;

/** كتلة فيها نص للقراءة مو كود: ينعرض بخط عادي ويلتف. المخططات والأوامر والمخرجات تبقى كوداً */
export const isDraftBlock = (lang: string, text: string): boolean =>
  DRAFT_LANG.test(lang.trim()) ||
  (PLAIN_LANG.test(lang.trim()) && /\p{Script=Arabic}{2,}\s+\p{Script=Arabic}{2,}\s+\p{Script=Arabic}{2,}/u.test(text) && !/[\u2500-\u257f{};=<>|\\]| {3,}|\t|^\s*[$>#]/mu.test(text));

const FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^`]*)$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(\S.*)$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}>/;
/** علامة العنصر: نقطة، أو رقم إنجليزي أو عربي (١.) */
const ITEM = /^([ \t]*)([-*+•]|[0-9]{1,9}[.)]|[\u0660-\u0669]{1,4}[.)])([ \t]+)(\S.*)$/;
const DELIMITER = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

const blank = (l: string | undefined) => l === undefined || !l.trim();
const indentOf = (l: string) => {
  let n = 0;
  for (const ch of l) {
    if (ch === " ") n++;
    else if (ch === "\t") n += 4;
    else break;
  }
  return n;
};
/** يشيل لحد n مسافة من أول السطر */
const dedent = (l: string, n: number) => {
  let i = 0;
  for (let got = 0; i < l.length && got < n; i++) {
    if (l[i] === " ") got++;
    else if (l[i] === "\t") got += 4;
    else break;
  }
  return l.slice(i);
};
const digits = (s: string) => Number(s.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660)));
const isBullet = (marker: string) => /^[-*+•]$/.test(marker);

/** خلايا سطر جدول: «|» داخل كود `…` أو بعد \ جزء من النص */
export function splitRow(line: string): string[] {
  const s = line.trim();
  const cells: string[] = [];
  let cell = "";
  let code = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === "\\" && s[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (ch === "|" && !code) {
      cells.push(cell.trim());
      cell = "";
    } else {
      if (ch === "`" && (code || s.indexOf("`", i + 1) >= 0)) code = !code;
      cell += ch;
    }
  }
  cells.push(cell.trim());
  if (s.startsWith("|")) cells.shift();
  if (cells.length > 1 && cells[cells.length - 1] === "" && s.endsWith("|")) cells.pop();
  return cells;
}

const isTable = (lines: string[], i: number) =>
  lines[i]!.includes("|") && !!lines[i + 1] && DELIMITER.test(lines[i + 1]!) && splitRow(lines[i]!).length === splitRow(lines[i + 1]!).length;

export const parseMarkdown = (text: string): MdBlock[] => parse(text.replace(/\r\n?/g, "\n").split("\n"), 0);

function parse(lines: string[], depth: number): MdBlock[] {
  const out: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (blank(line)) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const [, mark, info] = fence;
      const pad = indentOf(line);
      const body: string[] = [];
      // سياج ما انقفل (الرد لسه ينكتب): الباقي كله كود
      for (i++; i < lines.length; i++) {
        const l = lines[i]!.trim();
        if (l.length >= mark!.length && l === mark![0]!.repeat(l.length)) {
          i++;
          break;
        }
        body.push(dedent(lines[i]!, pad));
      }
      out.push({ t: "code", lang: info!.trim().split(/\s+/)[0] ?? "", text: body.join("\n") });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      out.push({ t: "h", level: heading[1]!.length, text: heading[2]!.trimEnd().replace(/[ \t]#+$/, "").trimEnd() });
      i++;
      continue;
    }
    if (RULE.test(line)) {
      out.push({ t: "hr" });
      i++;
      continue;
    }
    if (depth < MAX_DEPTH && QUOTE.test(line)) {
      const body: string[] = [];
      for (; i < lines.length && QUOTE.test(lines[i]!); i++) body.push(lines[i]!.replace(/^ {0,3}> ?/, ""));
      out.push({ t: "quote", blocks: parse(body, depth + 1) });
      continue;
    }
    if (isTable(lines, i)) {
      const head = splitRow(line);
      const align = splitRow(lines[i + 1]!).map((c): Align => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "end" : "start"));
      const rows: string[][] = [];
      for (i += 2; i < lines.length && !blank(lines[i]) && lines[i]!.includes("|"); i++) {
        const cells = splitRow(lines[i]!);
        rows.push(head.map((_, c) => cells[c] ?? ""));
      }
      out.push({ t: "table", head, align, rows });
      continue;
    }
    if (depth < MAX_DEPTH && ITEM.test(line)) {
      const [list, next] = parseList(lines, i, depth);
      out.push(list);
      i = next;
      continue;
    }
    const para: string[] = [];
    do para.push(lines[i++]!.trim());
    while (i < lines.length && !blank(lines[i]) && !startsBlock(lines, i, depth));
    out.push({ t: "p", text: para.join("\n") });
  }
  return out;
}

/** سطر يقطع الفقرة اللي قبله بدون سطر فاضي بينهم */
function startsBlock(lines: string[], i: number, depth: number): boolean {
  const l = lines[i]!;
  if (FENCE.test(l) || HEADING.test(l) || RULE.test(l) || isTable(lines, i)) return true;
  if (depth >= MAX_DEPTH) return false;
  if (QUOTE.test(l)) return true;
  // رقم وسط فقرة («في\n2024. كذا») مو قائمة، إلا لو بدأت من 1
  const item = ITEM.exec(l);
  return !!item && (isBullet(item[2]!) || digits(item[2]!.slice(0, -1)) === 1);
}

function parseList(lines: string[], from: number, depth: number): [MdBlock, number] {
  const first = ITEM.exec(lines[from]!)!;
  const ordered = !isBullet(first[2]!);
  const base = indentOf(first[1]!);
  const items: ListItem[] = [];
  let i = from;
  while (i < lines.length) {
    const m = ITEM.exec(lines[i]!);
    if (!m || isBullet(m[2]!) === ordered || indentOf(m[1]!) > base + 1 || indentOf(m[1]!) + 1 < base || RULE.test(lines[i]!)) break;
    const content = indentOf(m[1]!) + m[2]!.length + 1;
    const task = /^\[([ xX])\][ \t]+(\S.*)$/.exec(m[4]!);
    const body = [task ? task[2]! : m[4]!];
    for (i++; i < lines.length; i++) {
      const l = lines[i]!;
      if (blank(l)) {
        // سطر فاضي: العنصر يكمّل لو اللي بعده داخل عنه بمسافة
        let j = i + 1;
        while (j < lines.length && blank(lines[j])) j++;
        if (j >= lines.length || indentOf(lines[j]!) < base + 2) break;
        body.push("");
        continue;
      }
      // سطر داخل عن العلامة يتبع العنصر؛ واللي بدون مسافة يكمّل الفقرة بس لو ما بدأ كتلة ثانية
      if (indentOf(l) >= base + 2) body.push(dedent(l, content));
      else if (blank(lines[i - 1]) || ITEM.test(l) || startsBlock(lines, i, depth)) break;
      else body.push(l.trim());
    }
    items.push({ ...(task ? { done: task[1] !== " " } : {}), blocks: parse(body, depth + 1) });
    while (i < lines.length && blank(lines[i])) i++;
  }
  return [{ t: "list", ordered, start: ordered ? digits(first[2]!.slice(0, -1)) : 1, items }, i];
}

const RTL_CHARS = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/g;
const LTR_CHARS = /[A-Za-z\u00C0-\u024F\u0370-\u052F]/g;
/** لغة أول حرف في السطر */
const strong = (s: string): Dir | null => {
  const rtl = s.search(RTL_CHARS);
  const ltr = s.search(LTR_CHARS);
  return rtl < 0 && ltr < 0 ? null : ltr < 0 || (rtl >= 0 && rtl < ltr) ? "rtl" : "ltr";
};
/** الكود والروابط ما تقرر اتجاه الجملة اللي حولها */
const prose = (s: string) => s.replace(/`[^`\n]*`/g, " ").replace(/\]\([^)\s]*\)/g, " ").replace(/https?:\/\/\S+/g, " ");

/**
 * اتجاه نص: لغة وحدة تقرره. والمخلوط يتبع الرد: في رد عربي أي جملة فيها عربي من اليمين حتى لو بدأت بكلمة إنجليزية
 * («React هو…»)، وفي رد إنجليزي لازم يغلب العربي
 */
export function textDir(text: string, base: Dir): Dir {
  const s = prose(text);
  const rtl = s.match(RTL_CHARS)?.length ?? 0;
  const ltr = s.match(LTR_CHARS)?.length ?? 0;
  if (!rtl && !ltr) return base;
  if (!rtl || !ltr) return rtl ? "rtl" : "ltr";
  return base === "rtl" || rtl > ltr ? "rtl" : "ltr";
}

/**
 * اتجاه الرد كله: اللغة الغالبة. وبين الثُمن والنصف عربي (رد عربي مليان أسماء تقنية، أو إنجليزي فيه جملة عربية)
 * يقررها أول سطر كلام. العناوين ما تنحسب: كثير من الردود العربية عناوينها إنجليزية
 */
export function replyDir(text: string, fallback: Dir): Dir {
  const all = prose(text.replace(/```[\s\S]*?(?:```|$)/g, " ")).split("\n");
  const lines = all.filter((l) => !/^\s*#/.test(l) && strong(l));
  const s = (lines.length ? lines : all).join("\n");
  const rtl = s.match(RTL_CHARS)?.length ?? 0;
  const ltr = s.match(LTR_CHARS)?.length ?? 0;
  if (!rtl && !ltr) return fallback;
  if (rtl >= ltr) return "rtl";
  if (rtl * 7 < ltr) return "ltr";
  const first = lines[0] ?? s;
  return strong(first) === "rtl" ? "rtl" : textDir(first, "ltr");
}

/** نص الكتلة كله، لحساب اتجاه القائمة والجدول */
export function blockText(b: MdBlock): string {
  switch (b.t) {
    case "p":
    case "h":
      return b.text;
    case "quote":
      return b.blocks.map(blockText).join("\n");
    case "list":
      return b.items.map((it) => it.blocks.map(blockText).join("\n")).join("\n");
    case "table":
      return [b.head, ...b.rows].flat().join("\n");
    default:
      return "";
  }
}

export type Inline =
  | { t: "text" | "code"; text: string }
  | { t: "b" | "i" | "s"; kids: Inline[] }
  /** img = مكتوبة كصورة ‎![]()‎ */
  | { t: "a"; href: string; kids: Inline[]; img?: true }
  | { t: "br" };

/**
 * التنسيق داخل السطر، بالترتيب: حرف مهروب، كود، رابط أو صورة، عنوان URL، غامق، مشطوب، مائل، <br>.
 * النجمة بعد حرف إنجليزي أو / ما تفتح تنسيقاً: مسارات مثل src/** /*.ts وعمليات مثل 2*3 تبقى مثل ما هي.
 * والشرطة المائلة في مسارات ويندوز (D:\_x) مو حرف هروب
 */
const INLINE = new RegExp(
  [
    /(?<![\w:\\])\\([*_`#[\]|~>-])/,
    /``([^\n]+?)``|`([^`\n]+)`/,
    /!?\[([^[\]\n]*)\]\((?:<([^<>\n]*)>|([^()\s]*(?:\([^()\s]*\)[^()\s]*)*))(?:[ \t]+"[^"\n]*")?\)/,
    /<?(https?:\/\/[^\s<>"'`\u060C\u061B]+)>?/,
    /(?<![\w/*\\])\*\*(?=[^\s/*])((?:[^*\n]|\*(?!\*))+?)(?<=\S)\*\*/,
    /(?<!\w)__(?=\S)([^_\n]*[^\w\n][^_\n]*)(?<=\S)__(?!\w)/,
    /~~(?=\S)([^~\n]+)(?<=\S)~~/,
    /(?<![\w/*\\])\*(?=[^\s/*.])([^*\n]+)(?<=\S)\*(?![\w*/])/,
    /(?<![\p{L}\p{N}_/\\])_(?=[^\s_])([^_\n]+)(?<=\S)_(?![\p{L}\p{N}_/\\])/u,
    /<(br)\s*\/?>/,
  ].map((r) => r.source).join("|"),
  "gu",
);

export function parseInline(text: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  let from = 0;
  const plain = (s: string) => {
    if (!s) return;
    const last = out[out.length - 1];
    if (last?.t === "text") last.text += s;
    else out.push({ t: "text", text: s });
  };
  const kids = (s: string) => (depth < 4 ? parseInline(s, depth + 1) : [{ t: "text" as const, text: s }]);
  for (const m of text.matchAll(INLINE)) {
    const [all, esc, code2, code1, label, angled, target, url, bold, bold2, strike, em, em2, br] = m;
    plain(text.slice(from, m.index));
    from = m.index + all.length;
    if (esc !== undefined) plain(esc);
    else if (code2 !== undefined || code1 !== undefined) out.push({ t: "code", text: (code2 ?? code1)!.trim() || (code2 ?? code1)! });
    else if (label !== undefined) {
      const href = (angled ?? target ?? "").trim();
      // الصورة رابط: Markdown يعرض اللي على الجهاز بس، وما نحمّل شي من الشبكة لحاله
      if (href) out.push({ t: "a", href, kids: kids(label || href), ...(all.startsWith("!") ? { img: true as const } : {}) });
      else plain(all);
    } else if (url !== undefined) {
      // علامات آخر الجملة مو من الرابط، والقوس يبقى لو انفتح داخله
      let end = url.length;
      while (end && (/[.,;:!?\u061F\u00BB\]}*_~|]/.test(url[end - 1]!) || (url[end - 1] === ")" && !url.slice(0, end - 1).includes("(")))) end--;
      const clean = url.slice(0, end);
      const wrapped = all.startsWith("<") && all.endsWith(">");
      if (!wrapped && all.startsWith("<")) plain("<");
      out.push({ t: "a", href: clean, kids: [{ t: "text", text: clean }] });
      plain(url.slice(end));
      if (!wrapped && all.endsWith(">")) plain(">");
    } else if (bold !== undefined || bold2 !== undefined) out.push({ t: "b", kids: kids((bold ?? bold2)!) });
    else if (strike !== undefined) out.push({ t: "s", kids: kids(strike) });
    else if (em !== undefined || em2 !== undefined) out.push({ t: "i", kids: kids((em ?? em2)!) });
    else if (br !== undefined) out.push({ t: "br" });
  }
  plain(text.slice(from));
  return out;
}
