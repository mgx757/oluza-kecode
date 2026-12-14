import { Fragment } from "react";
import { composerText as tx } from "./composerLocale";

/**
 * حروف ما تبان أو تغيّر ترتيب العرض (Trojan Source وASCII smuggling): اللي ينعرض في بطاقة الموافقة لازم يكون اللي ينفّذ بالضبط.
 * - التحكم (Cc) ما عدا السطر الجديد: \r يرجّع لبداية السطر، ESC وBackspace في الطرفية…
 * - التنسيق (Cf): اتجاهات bidi (U+202A–U+202E، U+2066–U+2069، LRM/RLM/ALM)، عرض صفري (U+200B–U+200D، U+2060، U+FEFF)،
 *   حروف الوسوم U+E0000–U+E007F (نص مخفي يقرأه النموذج)، soft hyphen…
 * - فواصل الأسطر والفقرات (U+2028/U+2029)، والمسافات اللي مو المسافة العادية (NBSP، U+2000–U+200A، U+3000…)
 * - حروف «حشو» فاضية (Hangul filler) ومحدّدات التنويع
 * Tab يبان كعلامة بس ما يعتبر مخفي (ما يطلع تنبيه).
 */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}͏ᅟᅠ឴឵᠋-᠏⠀ㅤ︀-️ﾠ\u{E0100}-\u{E01EF}]/gu;

const NAMES: Record<number, string> = {
  0x0d: "CARRIAGE RETURN",
  0x1b: "ESCAPE",
  0x08: "BACKSPACE",
  0x00: "NULL",
  0xa0: "NO-BREAK SPACE",
  0xad: "SOFT HYPHEN",
  0x061c: "ARABIC LETTER MARK",
  0x200b: "ZERO WIDTH SPACE",
  0x200c: "ZERO WIDTH NON-JOINER",
  0x200d: "ZERO WIDTH JOINER",
  0x200e: "LEFT-TO-RIGHT MARK",
  0x200f: "RIGHT-TO-LEFT MARK",
  0x2028: "LINE SEPARATOR",
  0x2029: "PARAGRAPH SEPARATOR",
  0x202a: "LEFT-TO-RIGHT EMBEDDING",
  0x202b: "RIGHT-TO-LEFT EMBEDDING",
  0x202c: "POP DIRECTIONAL FORMATTING",
  0x202d: "LEFT-TO-RIGHT OVERRIDE",
  0x202e: "RIGHT-TO-LEFT OVERRIDE",
  0x2060: "WORD JOINER",
  0x2066: "LEFT-TO-RIGHT ISOLATE",
  0x2067: "RIGHT-TO-LEFT ISOLATE",
  0x2068: "FIRST STRONG ISOLATE",
  0x2069: "POP DIRECTIONAL ISOLATE",
  0xfeff: "ZERO WIDTH NO-BREAK SPACE",
};

const isVisibleWhitespace = (c: string) => c === "\n" || c === " ";

/** U+202E بأربع خانات على الأقل */
export const codeLabel = (c: string) => `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;

function charName(c: string): string {
  const cp = c.codePointAt(0)!;
  if (NAMES[cp]) return NAMES[cp];
  if (cp >= 0xe0000 && cp <= 0xe007f) return "TAG CHARACTER";
  if (/\p{Zs}/u.test(c)) return "SPACE VARIANT";
  if (/\p{Cc}/u.test(c)) return "CONTROL CHARACTER";
  return "INVISIBLE CHARACTER";
}

/** الحروف المخفية في النص (بدون Tab والسطر الجديد والمسافة العادية)، بالترتيب ومع التكرار */
export function hiddenChars(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(HIDDEN)) if (!isVisibleWhitespace(m[0]) && m[0] !== "\t") out.push(m[0]);
  return out;
}

/** فيه حروف مخفية في أي نص من هذي */
export const hasHiddenChars = (...texts: (string | null | undefined)[]) => texts.some((t) => !!t && hiddenChars(t).length > 0);

/**
 * يعرض النص وكل حرف مخفي فيه علامة ظاهرة ⟨U+202E⟩ (الاسم في title)، فما يقدر يقلب ترتيب العرض ولا يخبّي شي.
 * Tab يصير ⇥ قبل المسافة نفسها. النسخ يستخدم النص الأصلي، مو هذا العرض.
 */
export function Reveal({ text }: { text: string }) {
  if (!text) return null;
  const parts: React.ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(HIDDEN)) {
    const c = m[0];
    if (isVisibleWhitespace(c)) continue;
    if (m.index! > last) parts.push(<Fragment key={`t${i}`}>{text.slice(last, m.index)}</Fragment>);
    parts.push(
      c === "\t" ? (
        <Fragment key={`h${i}`}>
          <span className="hidden-char tab" title="TAB" aria-label="tab">⇥</span>
          {"\t"}
        </Fragment>
      ) : (
        <span key={`h${i}`} className="hidden-char" data-hidden-char={codeLabel(c)} title={`${codeLabel(c)} ${charName(c)}`} dir="ltr">
          ⟨{codeLabel(c)}⟩
        </span>
      ),
    );
    last = m.index! + c.length;
    i++;
  }
  if (!parts.length) return <>{text}</>;
  if (last < text.length) parts.push(<Fragment key="end">{text.slice(last)}</Fragment>);
  return <>{parts}</>;
}

/** تنبيه البطاقة: فيه حروف مخفية أو تغيّر الاتجاه، وانعرضت كعلامات */
export function HiddenCharsWarning({ texts }: { texts: (string | null | undefined)[] }) {
  const found = texts.flatMap((t) => (t ? hiddenChars(t) : []));
  if (!found.length) return null;
  const codes = [...new Set(found.map(codeLabel))];
  const list = codes.slice(0, 4).join("، ") + (codes.length > 4 ? "…" : "");
  const listEn = codes.slice(0, 4).join(", ") + (codes.length > 4 ? "…" : "");
  return (
    <p className="hidden-chars-warning" role="alert" data-hidden-warning="">
      {tx(
        `تنبيه: فيه ${found.length} حرف مخفي أو يغيّر اتجاه النص (${list}). انعرضت كعلامات ⟨U+…⟩: تأكد إن الأمر هو اللي تبيه قبل الموافقة.`,
        `Warning: ${found.length} invisible or direction-changing ${found.length === 1 ? "character" : "characters"} (${listEn}). They're shown as ⟨U+…⟩ markers: make sure this is what you mean to approve.`,
      )}
    </p>
  );
}
