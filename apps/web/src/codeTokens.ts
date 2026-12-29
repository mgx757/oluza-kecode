/**
 * تلوين الكود داخل الردود: يقسم النص لتعليقات ونصوص وأرقام وكلمات محجوزة بتعبير نمطي واحد لكل لغة.
 * مو محلل لغة: الهدف قراءة أسهل، واللي ما نعرفه يبقى بلونه العادي. لغة غير معروفة = بدون تلوين.
 */
export type TokenKind = "com" | "str" | "num" | "kw" | "fn" | "typ" | "var" | "add" | "del";
export const TOKEN_KINDS: readonly TokenKind[] = ["com", "str", "num", "kw", "fn", "typ", "var", "add", "del"];
export interface Token {
  kind: TokenKind;
  from: number;
  to: number;
}

/** كود أطول من كذا يبقى بدون ألوان: الرد يتحدّث وهو ينكتب، والتلوين ينعاد كل مرة */
export const MAX_HIGHLIGHT_CHARS = 30_000;

/** الترتيب مهم: أول نوع يطابق في المكان ياخذه */
type Rules = [TokenKind, ...string[]][];

/** نهاية النص، مو نهاية السطر: التعبير كله بوضع m */
const END = "(?![\\s\\S])";
const LINE = "\\/\\/[^\\n]*";
const BLOCK = `\\/\\*[\\s\\S]*?(?:\\*\\/|${END})`;
/** # بداية سطر أو بعد مسافة: ‎$#‎ وروابط فيها # مو تعليق */
const HASH = "(?<!\\S)#[^\\n]*";
const DQ = '"(?:[^"\\\\\\n]|\\\\[\\s\\S])*"';
const SQ = "'(?:[^'\\\\\\n]|\\\\[\\s\\S])*'";
const TICK = `\`(?:[^\`\\\\]|\\\\[\\s\\S])*(?:\`|${END})`;
const NUM = "(?<![\\w$])(?:0[xX][\\da-fA-F_]+|0[bB][01_]+|\\d[\\d_]*(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)[a-zA-Z%]*";
const CALL = "(?<![\\w$])[A-Za-z_$][\\w$]*(?=\\()";
/** اسم نوع: أول حرفه كبير وفيه حرف صغير */
const TYPE = "(?<![\\w$])[A-Z]\\w*[a-z]\\w*";
const words = (list: string) => `(?<![\\w$.-])(?:${list.trim().split(/\s+/).join("|")})(?![\\w$-])`;

const cLike = (kw: string, more: Rules = [], strings = [DQ, SQ]): Rules => [["com", LINE, BLOCK], ["str", ...strings], ["num", NUM, words("true false null nil")], ...more, ["kw", words(kw)], ["fn", CALL], ["typ", TYPE]];

const JS_WORDS = `abstract as async await break case catch class const continue debugger declare default delete do else enum export extends finally for from function get
  if implements import in infer instanceof interface is keyof let namespace new of override private protected public readonly return satisfies set static super switch this throw
  try type typeof var void while with yield any boolean never number object string symbol unknown bigint`;
/** ‎/…/g‎ بعد علامة تسبق قيمة: القسمة ما تنحسب تعبير. الطول محدود: قوس ما انقفل ما يخلينا نقرأ الباقي كله من كل مكان */
const REGEX = "(?<=[=(,:;!&|?[{]\\s?)\\/(?![*/])(?:[^/\\\\\\n[]|\\\\.|\\[(?:[^\\]\\\\\\n]|\\\\.){0,200}\\]){1,300}\\/[dgimsuvy]*";
const js = (jsx: boolean): Rules => [
  ["com", LINE, BLOCK], ["str", DQ, SQ, TICK, REGEX], ["num", NUM, words("true false null undefined NaN Infinity")],
  ...(jsx ? ([["typ", "(?<=<\\/?)[A-Za-z][\\w.-]*(?=[\\s/>])"]] as Rules) : []),
  ["kw", words(JS_WORDS)], ["fn", CALL], ["typ", TYPE],
];

const HTML: Rules = [
  ["com", `<!--[\\s\\S]*?(?:-->|${END})`], ["str", '(?<==)"[^"]*"', "(?<==)'[^']*'"], ["kw", "<![A-Za-z][^>]*>"], ["typ", "<\\/?[A-Za-z][\\w:.-]*", "\\/?>"], ["var", "(?<=\\s)[@:#]?[A-Za-z][\\w:.-]*(?==)"],
];

const CSS: Rules = [
  ["com", BLOCK], ["str", DQ, SQ], ["kw", "@[\\w-]+", "![a-z]+"], ["var", "--[\\w-]+", "(?<![\\w.#-])-?[a-z][\\w-]*(?=\\s?:[^;{}\\n]*(?:[;}]|$))"],
  ["num", "(?<=[\\s:,(])#[\\da-fA-F]{3,8}(?=[\\s;,)])", "(?<![\\w#-])-?\\d*\\.?\\d+(?:[a-z]+|%)?"], ["fn", "(?<![\\w-])[a-z][\\w-]*(?=\\()"], ["typ", "[.#][A-Za-z_][\\w-]*", "::?[a-z-]+"],
];

const JSON_RULES: Rules = [["com", LINE, BLOCK], ["var", `${DQ}(?=\\s*:)`], ["str", DQ], ["num", "-?\\b\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b", "\\b(?:true|false|null)\\b"]];

const SHELL_WORDS = "if then else elif fi for while until do done case esac in function return export local set unset source sudo";
/** اسم الأمر: أول السطر (وبعد ‎$‎ أو ‎>‎ في الأمثلة) أو بعد | و && و ; */
const COMMAND = "(?<=^[ \\t]{0,8}(?:[$>] )?|[|;&] ?)[A-Za-z_.~/][\\w./~-]*(?![\\w=])";
const SHELL: Rules = [["com", HASH], ["str", '"(?:[^"\\\\]|\\\\[\\s\\S])*"', "'[^']*'"], ["var", "\\$\\{[^}\\n]*\\}", "\\$[\\w@#?*!]+", "(?<!\\S)[A-Za-z_]\\w*(?==)"], ["kw", words(SHELL_WORDS)], ["fn", COMMAND], ["typ", "(?<=\\s)--?[A-Za-z][\\w-]*"], ["num", "(?<=\\s)\\d+(?!\\S)"]];

const POWERSHELL: Rules = [
  ["com", `<#[\\s\\S]*?(?:#>|${END})`, HASH], ["str", `@"[\\s\\S]*?(?:"@|${END})`, `@'[\\s\\S]*?(?:'@|${END})`, '"(?:[^"`\\n]|`.|"")*"', "'(?:[^'\\n]|'')*'"], ["num", "\\$(?:true|false|null)\\b", NUM], ["var", "\\$(?:\\{[^}\\n]*\\}|[\\w:]+)"],
  ["kw", words("if else elseif foreach for while do until switch function param return try catch finally throw begin process end in break continue")],
  ["fn", "(?<![\\w$-])[a-z]+-[a-z]\\w*", COMMAND], ["typ", "(?<=\\s)--?[a-z][\\w-]*", "\\[[a-z][\\w.]*(?:\\[\\])?\\]"],
];

const PYTHON: Rules = [
  ["com", "#[^\\n]*"], ["str", `(?:\\b[rbfuRBFU]{1,2})?"""[\\s\\S]*?(?:"""|${END})`, `(?:\\b[rbfuRBFU]{1,2})?'''[\\s\\S]*?(?:'''|${END})`, `(?:\\b[rbfuRBFU]{1,2})?${DQ}`, `(?:\\b[rbfuRBFU]{1,2})?${SQ}`],
  ["num", NUM, words("True False None")], ["var", "^[ \\t]*@[\\w.]+", words("self cls")],
  ["kw", words("and as assert async await break class continue def del elif else except finally for from global if import in is lambda match case nonlocal not or pass raise return try while with yield")], ["fn", CALL], ["typ", TYPE],
];

const SQL: Rules = [
  ["com", "--[^\\n]*", BLOCK], ["str", "'(?:[^']|'')*'"], ["num", NUM, words("true false null")],
  ["kw", words(`select from where and or not in is like between exists insert into values update set delete create alter drop table view index unique primary key foreign references constraint default
    check join left right inner outer full cross on using group by order having limit offset as distinct union all case when then else end begin commit rollback transaction with recursive returning
    grant revoke if add column asc desc cascade trigger function returns language replace temporary int integer bigint smallint serial text varchar char boolean date timestamp timestamptz numeric decimal real float json jsonb uuid`)],
  ["fn", CALL],
];

const YAML: Rules = [["com", HASH], ["var", "^[ \\t]*(?:- +)*[\\w./$@*-]+(?=:(?:\\s|$))", `^[ \\t]*(?:- +)*${DQ}(?=:\\s)`], ["str", DQ, "'(?:[^'\\n]|'')*'"], ["num", "(?<=[\\s\\[,])-?\\d+(?:\\.\\d+)?(?=[\\s,\\]]|$)", "(?<=[\\s\\[,])(?:true|false|null|yes|no|on|off|~)(?=[\\s,\\]]|$)"], ["kw", "[&*][A-Za-z_]\\w*", "[|>][+-]?$"]];
const INI: Rules = [["com", "^[ \\t]*[#;][^\\n]*", "(?<=\\s)#[^\\n]*"], ["typ", "^[ \\t]*\\[[^\\]\\n]*\\]+"], ["var", "^[ \\t]*(?:export )?[\\w.\"-]+(?=[ \\t]*=)"], ["str", DQ, SQ], ["num", "(?<=[\\s=\\[,])-?\\d[\\w.:-]*", "\\b(?:true|false)\\b"]];
const DIFF: Rules = [["com", "^(?:diff |index |--- |\\+\\+\\+ |\\\\ )[^\\n]*"], ["kw", "^@@[^\\n]*"], ["add", "^\\+[^\\n]*"], ["del", "^-[^\\n]*"]];
const DOCKER: Rules = [["com", HASH], ["str", DQ, SQ], ["kw", "^[ \\t]*(?:FROM|RUN|CMD|LABEL|EXPOSE|ENV|ADD|COPY|ENTRYPOINT|VOLUME|USER|WORKDIR|ARG|HEALTHCHECK|SHELL)\\b", "\\bAS\\b"], ["var", "\\$\\{?\\w+\\}?"], ["typ", "(?<=\\s)--[\\w-]+"], ["num", "(?<=\\s)\\d+(?!\\S)"]];

/** [القواعد، أسماء اللغة في السياج، بدون فرق بين كبير وصغير] */
const LANGS: [Rules, string, boolean?][] = [
  [js(false), "ts typescript mts cts"],
  [js(true), "js javascript mjs cjs jsx tsx"],
  [JSON_RULES, "json jsonc json5"],
  [HTML, "html xml svg vue svelte xaml htm"],
  [CSS, "css scss less"],
  [SHELL, "sh bash zsh shell console fish"],
  [POWERSHELL, "ps ps1 powershell pwsh", true],
  [[["com", "^[ \\t]*(?:rem\\b|::)[^\\n]*"], ["str", DQ], ["var", "%[^%\\s]+%", "%%\\w"], ["kw", words("if else for in do set call goto exit setlocal endlocal not exist echo off on")], ["fn", COMMAND], ["typ", "(?<=\\s)\\/[a-z?]\\b"]], "bat cmd batch", true],
  [PYTHON, "py python python3"],
  [SQL, "sql postgres postgresql mysql sqlite", true],
  [YAML, "yaml yml"],
  [INI, "toml ini env dotenv conf properties"],
  [DIFF, "diff patch"],
  [DOCKER, "dockerfile docker"],
  [cLike("break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var string int int64 error bool byte any", [], [DQ, "`[^`]*`", "'(?:[^'\\\\\\n]|\\\\.)+'"]), "go golang"],
  // ‎'a‎ عمر مو نص
  [cLike("as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while bool u8 u16 u32 u64 usize i8 i16 i32 i64 isize f32 f64 str", [["var", "'[a-z]\\w*(?!')", "#!?\\[[^\\]\\n]*\\]"], ["fn", "\\b\\w+!(?=[\\s(\\[{])"]], [DQ, "'(?:[^'\\\\\\n]|\\\\[^'\\n]+|\\\\')'"]), "rust rs"],
  [cLike("abstract assert boolean break byte case catch char class continue default do double else enum extends final finally float for if implements import instanceof int interface long new package private protected public record return sealed short static super switch synchronized this throw throws transient try var void volatile while yield fun val when object companion data override open internal suspend lateinit by is in", [["var", "@\\w+"]]), "java kotlin kt kts groovy gradle"],
  [cLike("auto bool break case catch char class const constexpr continue default delete do double else enum explicit extern float for friend goto if inline int long namespace new noexcept nullptr operator private protected public return short signed sizeof static struct switch template this throw try typedef typename union unsigned using virtual void volatile while size_t", [["var", "^[ \\t]*#[ \\t]*\\w+"]]), "c cpp c++ cc h hpp cxx"],
  [cLike("abstract as async await base bool break byte case catch char class const continue decimal default delegate do double else enum event explicit extern finally fixed float for foreach get if implicit in init int interface internal is lock long namespace new object operator out override params private protected public readonly record ref required return sealed set short static string struct switch this throw try typeof uint ulong unsafe using var virtual void when where while yield"), "cs csharp c#"],
  [cLike("actor any as async await break case catch class continue default defer deinit do else enum extension fallthrough false fileprivate for func guard if import in init inout internal is let mutating open override private protocol public repeat rethrows return self Self some static struct subscript super switch throw throws try typealias var where while", [["var", "@\\w+"]], [`"""[\\s\\S]*?(?:"""|${END})`, DQ]), "swift"],
  [cLike("abstract as assert async await break case catch class const continue covariant default deferred do dynamic else enum export extends extension external factory final finally for get if implements import in interface is late library mixin new on operator part required return sealed set static super switch sync this throw try typedef var void while with yield int double bool num", [["var", "@\\w+"]]), "dart"],
  [[["com", LINE, BLOCK, HASH], ["str", DQ, SQ], ["num", NUM, words("true false null")], ["var", "\\$\\w+"], ["kw", "<\\?(?:php|=)?|\\?>", words("abstract and array as break case catch class const continue declare default do echo else elseif enum extends final finally fn for foreach function global if implements include include_once instanceof interface isset match namespace new or private protected public readonly require require_once return static switch throw trait try unset use var while yield int string bool float void")], ["fn", CALL], ["typ", TYPE]], "php"],
  [[["com", HASH], ["str", DQ, SQ], ["num", NUM, words("true false nil")], ["var", "@{1,2}\\w+", "(?<![\\w:]):[a-z_]\\w*[?!]?"], ["kw", words("alias and begin break case class def defined? do else elsif end ensure for if in module next not or redo rescue retry return self super then undef unless until when while yield require require_relative attr_accessor attr_reader puts").replace("defined?", "defined")], ["fn", CALL], ["typ", TYPE]], "ruby rb"],
  [[["com", `--\\[\\[[\\s\\S]*?(?:\\]\\]|${END})`, "--[^\\n]*"], ["str", DQ, SQ], ["num", NUM, words("true false nil")], ["kw", words("and break do else elseif end for function goto if in local not or repeat return then until while")], ["fn", CALL]], "lua"],
];

const byName = new Map(LANGS.flatMap((l) => l[1].split(" ").map((n) => [n, l] as const)));
const compiled = new Map<Rules, { re: RegExp; kinds: TokenKind[] }>();

/** «ts:src/a.ts» و«js{1,3}» وأمثالها: اسم اللغة أولها */
const langOf = (lang: string) => byName.get(lang.trim().toLowerCase().split(/[:{,]/)[0]!);

export function codeTokens(lang: string, text: string): Token[] {
  const l = text.length <= MAX_HIGHLIGHT_CHARS ? langOf(lang) : undefined;
  if (!l) return [];
  let c = compiled.get(l[0]);
  if (!c) {
    c = { re: new RegExp(l[0].map(([, ...parts]) => `(${parts.map((p) => `(?:${p})`).join("|")})`).join("|"), l[2] ? "gim" : "gm"), kinds: l[0].map(([k]) => k) };
    compiled.set(l[0], c);
  }
  const out: Token[] = [];
  for (const m of text.matchAll(c.re)) {
    if (!m[0]) continue;
    const i = m.findIndex((g, k) => k > 0 && g !== undefined);
    out.push({ kind: c.kinds[i - 1]!, from: m.index, to: m.index + m[0].length });
  }
  return out;
}
