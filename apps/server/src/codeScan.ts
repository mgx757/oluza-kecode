import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { CodeFinding } from "@seework/shared";
import { git } from "./git.js";
import { redactSecrets } from "./log.js";
import { excludeSpec, pendingEntries } from "./mergeGuard.js";
import { addedLines } from "./secretScan.js";

/**
 * أنماط كود خطرة في الأسطر اللي أضافتها الجلسة، قبل الدمج وطلب الدمج.
 * فحص سطر بسطر بأنماط قليلة وواضحة، مو تحليل كامل: ما يمسك اللي ينقسم على أكثر من سطر، والمستخدم يقرر.
 * ملفات الاختبارات والتعليقات ما تنفحص.
 */
type Kind = CodeFinding["kind"];
interface Rule {
  kind: Kind;
  re: RegExp;
  /** لو طابق السطر فهو سليم */
  safe?: RegExp;
}

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_LINE = 2000;
const MAX_FINDINGS = 50;
const SNIPPET = 160;

const SANITIZED = /sanitiz|DOMPurify|escapeHtml|htmlspecialchars/i;
/** نص SQL ينبني بالوصل أو بمتغير داخله. حرف قبل علامة النص = قالب آمن مثل sql`…` */
const SQL: Rule[] = [
  { kind: "sql", re: /(?<![\w>)\]])["'`]\s*(?:SELECT\s[^"'`]*\sFROM|INSERT\s+INTO|UPDATE\s+[^"'`\s]+\s+SET|DELETE\s+FROM)\s[^"`]*(?:["']\s*\+|\$\{|["']\s*\.\s*\$)/ },
];
const JS: Rule[] = [
  { kind: "command", re: /(?<![.\w$])(?:(?:child_process|cp)\.)?exec(?:Sync)?\(\s*(?:`[^`]*\$\{|"[^"]*"\s*\+|'[^']*'\s*\+)/ },
  { kind: "eval", re: /(?<![.\w$])(?:(?:window|globalThis|global)\.)?eval\(\s*(?!["'][^"']*["']\s*\)|\))/ },
  { kind: "eval", re: /\bnew\s+Function\(/ },
  { kind: "html", re: /\.(?:innerHTML|outerHTML)\s*\+?=(?!=)(?!\s*(?:["'][^"']*["']\s*(?:[;,)}]|$)|`[^`$]*`\s*(?:[;,)}]|$)|$))/, safe: SANITIZED },
  { kind: "html", re: /\bdangerouslySetInnerHTML\s*=|\bv-html\s*=|\{@html\s/, safe: SANITIZED },
  { kind: "sql", re: /\$(?:query|execute)RawUnsafe\(\s*(?:`[^`]*\$\{|["'][^"']*["']\s*\+|[A-Za-z_])/ },
  { kind: "tls", re: /\brejectUnauthorized["']?\s*:\s*false\b|\bNODE_TLS_REJECT_UNAUTHORIZED\b["'\]\s]*[:=]\s*["']?0/ },
];
const PY: Rule[] = [
  { kind: "command", re: /\bos\.(?:system|popen)\(\s*(?!["'][^"']*["']\s*\)|\))/ },
  { kind: "command", re: /\bsubprocess\.\w+\(\s*(?!["'][^"']*["']\s*,).*\bshell\s*=\s*True\b/, safe: /shlex\.quote/ },
  { kind: "eval", re: /(?<![.\w])(?:eval|exec)\(\s*(?!["'][^"']*["']\s*[),]|\))/ },
  { kind: "sql", re: /\.execute(?:many)?\(\s*(?:f["'][^\n]*\{|"[^"]*"\s*(?:%|\+|\.format\()|'[^']*'\s*(?:%|\+|\.format\())/ },
  { kind: "deserialize", re: /\b(?:pickle|cPickle|dill)\.loads?\(|\byaml\.(?:unsafe_load|load)\((?!.*Safe)/ },
  { kind: "tls", re: /\bverify\s*=\s*False\b/ },
];
const PHP: Rule[] = [
  { kind: "command", re: /(?<![\w>:$])(?:shell_exec|exec|system|passthru|popen|proc_open)\([^)]*\$/, safe: /escapeshell(?:arg|cmd)/ },
  { kind: "eval", re: /(?<![\w>:$])eval\(\s*(?!\))/ },
  { kind: "sql", re: /(?:query|exec|prepare)\([^"']*"\s*(?:SELECT|INSERT|UPDATE|DELETE)\b[^"]*\$\w/i },
  { kind: "deserialize", re: /(?<![\w>:$])unserialize\(\s*\$/ },
  { kind: "html", re: /\becho\b.*\$_(?:GET|POST|REQUEST|COOKIE)\b/, safe: SANITIZED },
];
const GO: Rule[] = [
  { kind: "sql", re: /\bfmt\.Sprintf\(\s*["`]\s*(?:SELECT|INSERT|UPDATE|DELETE)\b[^"`]*%[svdq]/i },
  { kind: "tls", re: /\bInsecureSkipVerify\s*:\s*true\b/ },
];
const CS: Rule[] = [{ kind: "sql", re: /\$@?"\s*(?:SELECT\s[^"]*\sFROM|INSERT\s+INTO|UPDATE\s+\S+\s+SET|DELETE\s+FROM)\s[^"]*\{/ }];

const BY_EXT = new Map<string, readonly Rule[]>([
  ...["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts", "vue", "svelte"].map((e): [string, readonly Rule[]] => [e, [...JS, ...SQL]]),
  ["py", [...PY, ...SQL]],
  ["php", [...PHP, ...SQL]],
  ["go", [...GO, ...SQL]],
  ["cs", [...CS, ...SQL]],
  ...["java", "kt", "rb", "rs", "swift", "dart"].map((e): [string, readonly Rule[]] => [e, SQL]),
]);
const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|__mocks__|spec|fixtures|e2e)\/|[._-](?:test|spec)\.\w+$|(?:^|\/)test_[^/]+\.py$|\.min\.js$/i;
const COMMENT = /^\s*(?:\/\/|\/?\*|<!--)/;
const HASH_COMMENT = /^\s*#/;

/** نوع الخطر في السطر، أو null */
export function riskInLine(line: string, file: string): Kind | null {
  const ext = path.posix.extname(file).slice(1).toLowerCase();
  const rules = BY_EXT.get(ext);
  if (!rules || TEST_FILE.test(file) || line.length > MAX_LINE || COMMENT.test(line)) return null;
  if ((ext === "py" || ext === "rb" || ext === "php") && HASH_COMMENT.test(line)) return null;
  return rules.find((r) => r.re.test(line) && !r.safe?.test(line))?.kind ?? null;
}

type Hits = Map<string, { path: string; text: string; kind: Kind }>;

export interface CodeScan {
  findings: CodeFinding[];
  /** بصمة اللي لقيناه، فاضية لو ما فيه شي */
  digest: string;
}

/**
 * bases = أصول المقارنة: السطر جديد لو ما كان في ولا واحد منها
 * (فرع الجلسة المرفوع أصل ثاني: اللي انرفع قبل راجعه المستخدم)
 */
export async function scanCode(worktree: string, bases: readonly string[], excludes: readonly string[] = []): Promise<CodeScan> {
  const opts = { cwd: worktree, timeoutMs: 60_000 };
  const specs = [":/", ...excludes.map(excludeSpec)];
  let hits: Hits | undefined;
  // دمج معلّق من الفرع الأصلي: كوده مو من شغل الجلسة
  const merging = await git(["rev-parse", "-q", "--verify", "MERGE_HEAD"], { ...opts, allowFail: true });
  for (const base of merging.code === 0 ? [...bases, merging.stdout.toString("utf8").trim()] : bases) {
    const r = await git(["-c", "core.quotepath=false", "diff", "-p", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", base, "--", ...specs], opts);
    const now: Hits = new Map();
    for (const l of addedLines(r.stdout.toString("utf8"))) {
      const text = l.text.trim();
      const kind = riskInLine(l.text, l.path);
      if (kind) now.set(`${l.path}\0${text}`, { path: l.path, text, kind });
    }
    if (hits) for (const k of [...now.keys()]) if (!hits.has(k)) now.delete(k);
    hits = now;
  }
  const found: Hits = hits ?? new Map();
  const read = (file: string) => {
    try {
      return readFileSync(path.join(worktree, ...file.split("/")), "utf8").split("\n");
    } catch {
      return [];
    }
  };
  for (const e of await pendingEntries(worktree, excludes)) {
    if (!e.untracked || e.link || e.dir || e.deleted || e.bytes > MAX_FILE_BYTES || !BY_EXT.has(path.posix.extname(e.path).slice(1).toLowerCase())) continue;
    for (const line of read(e.path)) {
      const kind = riskInLine(line, e.path);
      if (kind) found.set(`${e.path}\0${line.trim()}`, { path: e.path, text: line.trim(), kind });
    }
  }
  if (!found.size) return { findings: [], digest: "" };

  const lines = new Map<string, string[]>();
  const findings = [...found.values()].map(({ path: file, text, kind }): CodeFinding => {
    if (!lines.has(file)) lines.set(file, read(file));
    const at = lines.get(file)!.findIndex((l) => l.trim() === text);
    return { path: file, ...(at >= 0 ? { line: at + 1 } : {}), kind, code: redactSecrets(text).slice(0, SNIPPET) };
  });
  findings.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : (a.line ?? 0) - (b.line ?? 0)));
  const digest = createHash("sha256").update(JSON.stringify([...found.keys()].sort())).digest("hex").slice(0, 32);
  return { findings: findings.slice(0, MAX_FINDINGS), digest };
}
