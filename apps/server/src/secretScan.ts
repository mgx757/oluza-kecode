import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { LEGACY_NAME, type SecretFinding } from "@seework/shared";
import { assertSha, git } from "./git.js";
import { scope } from "./log.js";
import { pendingEntries } from "./mergeGuard.js";

/**
 * فحص الأسرار قبل الدمج وفتح الـ PR: السطور المضافة في commits الجلسة، والتعديلات غير المحفوظة، والملفات الجديدة.
 * commits الجلسة تنفحص لحالها لأن السر اللي انشال من الملف يبقى في التاريخ وينرفع معه.
 * النتيجة فيها المكان والنوع وأول حروف بس؛ السر نفسه ما يطلع من هنا (لا للواجهة ولا للسجل).
 */

const log = scope("project");

const MAX_FINDINGS = 50;
/** ملف جديد أكبر من كذا ما ينفحص (فحص الحجم ينبّه عن الكبيرة) */
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

/** صيغ معروفة، بالطول الفعلي للمفتاح حتى ما نمسك الأمثلة المقصوصة */
const KEYS: readonly [label: string, re: RegExp][] = [
  ["Anthropic", /\bsk-ant-[\w-]{24,}/g],
  ["OpenAI", /\bsk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/g],
  ["GitHub", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_\w{50,})/g],
  ["GitLab", /\bglpat-[\w-]{20,}/g],
  ["AWS", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ["Google", /\bAIza[\w-]{35}/g],
  ["Stripe", /\b(?:sk|rk)_live_[0-9A-Za-z]{20,}/g],
  ["Slack", /\bxox[abeprs]-[A-Za-z0-9-]{20,}|https:\/\/hooks\.slack\.com\/services\/T\w+\/B\w+\/\w{16,}/g],
  ["npm", /\bnpm_[A-Za-z0-9]{36}\b/g],
  ["xAI", /\bxai-[A-Za-z0-9]{40,}/g],
  ["Hugging Face", /\bhf_[A-Za-z]{30,}/g],
  ["SendGrid", /\bSG\.[\w-]{20,}\.[\w-]{40,}/g],
  ["Telegram", /\b\d{8,10}:AA[\w-]{33}\b/g],
];
const PRIVATE_KEY = /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/;
const NAME = "(?:api[_-]?key|access[_-]?key|private[_-]?key|secret(?:[_-]?key)?|token|passw(?:or)?d|pwd)";
/** password = "…" */
const QUOTED = new RegExp(`${NAME}\\w{0,30}["'\`]?\\s*(?::=|[:=])\\s*(["'\`])([^"'\`\\s]{12,200})\\1`, "gi");
/** ملفات الإعداد تكتب القيمة بدون علامات تنصيص */
const BARE = new RegExp(`${NAME}\\w{0,30}\\s*[:=]\\s*([^\\s"'\`#,;]{12,200})\\s*(?:#.*)?$`, "gi");
const CONFIG_FILE = /(^|\/)\.env(\.|$)|\.(ya?ml|toml|ini|properties|conf|cfg|env|tfvars)$/i;
/** https://user:pass@host */
const URL_LOGIN = /\b[a-z][a-z0-9+.-]{0,20}:\/\/([^\s:/@"'`]{1,100}):([^\s:/@"'`]{6,200})@([\w.-]+)/gi;
const TEST_FILE = /(^|\/)(tests?|__tests__|specs?|fixtures?|mocks?|__mocks__|examples?|docs?)\/|\.(test|spec)\.|\.(md|mdx|example|sample|template)$/i;

const PLACEHOLDER = /example|placeholder|your[-_]|change[-_]?me|dummy|fake|sample|redacted|x{4,}|\*{3,}|\.{3}|(.)\1{7,}|0123456789|1234567890|abcdefgh/i;
const REFERENCE = /[{}()<>[\]]|^[$%]|^(process|env|os|config|secrets?|vars?)\./i;

function entropy(s: string): number {
  const n = new Map<string, number>();
  for (const c of s) n.set(c, (n.get(c) ?? 0) + 1);
  return [...n.values()].reduce((h, k) => h - (k / s.length) * Math.log2(k / s.length), 0);
}

/** قيمة تشبه كلمة سر أو رمز، مو اسماً مثل reset-token-v2 */
function looksSecret(v: string): boolean {
  if (PLACEHOLDER.test(v) || REFERENCE.test(v) || !/\d/.test(v) || !/[A-Za-z]/.test(v) || entropy(v) < 3) return false;
  return !v.split(/[-_.:/]/).every((p) => /^[A-Za-z]*\d{0,3}$/.test(p) || /^\d+$/.test(p));
}

interface Hit {
  value: string;
  kind: SecretFinding["kind"];
  label?: string;
}

/** الأسرار في سطر واحد */
export function secretsInLine(line: string, file = ""): Hit[] {
  const hits: Hit[] = [];
  const add = (h: Hit) => {
    if (!hits.some((x) => x.value.includes(h.value) || h.value.includes(x.value))) hits.push(h);
  };
  const pem = PRIVATE_KEY.exec(line);
  if (pem) add({ value: pem[0], kind: "private-key" });
  for (const [label, re] of KEYS) for (const m of line.matchAll(re)) if (!PLACEHOLDER.test(m[0])) add({ value: m[0], kind: "key", label });
  // الأمثلة وملفات الاختبار فيها كلمات سر وهمية كثير؛ المفاتيح المعروفة فوق تنفحص فيها عادي
  if (TEST_FILE.test(file)) return hits;
  for (const m of line.matchAll(QUOTED)) if (looksSecret(m[2]!)) add({ value: m[2]!, kind: "password" });
  if (CONFIG_FILE.test(file)) for (const m of line.matchAll(BARE)) if (looksSecret(m[1]!)) add({ value: m[1]!, kind: "password" });
  for (const m of line.matchAll(URL_LOGIN)) {
    const [, user, pass, host] = m as unknown as [string, string, string, string];
    if (user !== pass && !/^(localhost|127\.|0\.0\.0\.0|db$|postgres$|mysql$|redis$)/i.test(host) && !PLACEHOLDER.test(pass + host) && !REFERENCE.test(pass) && !/^pass(word)?$/i.test(pass)) add({ value: pass, kind: "password" });
  }
  return hits;
}

/** السطور المضافة في مخرجات git diff/log -p؛ العدّ من ترويسة @@ فسطر يبدأ بـ ++ ما ينحسب اسم ملف */
export function addedLines(patch: string): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  let file = "";
  let minus = 0;
  let plus = 0;
  for (const line of patch.split("\n")) {
    if (minus > 0 && line[0] === "-") minus--;
    else if (plus > 0 && line[0] === "+") {
      plus--;
      out.push({ path: file, text: line.slice(1) });
    } else if (line.startsWith("+++ ")) {
      const p = line.slice(4).replace(/\t$/, "").replace(/^"(.*)"$/, "$1");
      file = p.replace(/^b\//, "");
    } else {
      const m = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      if (m) {
        minus = Number(m[1] ?? 1);
        plus = Number(m[2] ?? 1);
      }
    }
  }
  return out;
}

export interface SecretScan {
  findings: SecretFinding[];
  /** بصمة اللي لقيناه: موافقة المستخدم تنطبق عليه هو بس */
  digest: string;
}

const PATCH = ["-p", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/"];

/** excludes = مسارات ما بتدخل الـ commit؛ text = نص بينرفع مع الـ PR (العنوان والوصف) */
export async function scanSecrets(worktree: string, baseCommit: string, excludes: readonly string[] = [], text = ""): Promise<SecretScan> {
  const found = new Map<string, Hit & { path: string }>();
  const take = (file: string, line: string) => {
    for (const h of secretsInLine(line, file)) found.set(`${file}\0${h.value}`, { ...h, path: file });
  };
  const opts = { cwd: worktree, timeoutMs: TIMEOUT_MS };
  const patch = async (args: string[]) => {
    const r = await git(["-c", "core.quotepath=false", ...args], opts);
    for (const l of addedLines(r.stdout.toString("utf8"))) take(l.path, l.text);
  };
  const newFiles = async () => {
    for (const e of await pendingEntries(worktree, excludes)) {
      if (!e.untracked || e.link || e.dir || e.deleted || e.bytes > MAX_FILE_BYTES) continue;
      const body = readFileSync(path.join(worktree, ...e.path.split("/")));
      // PowerShell القديم يكتب الملفات بـ UTF-16 (تبدأ بـ FF FE)، وفيها أصفار مثل الثنائية
      const utf16 = body[0] === 0xff && body[1] === 0xfe;
      if (utf16 || !body.subarray(0, 8000).includes(0)) for (const l of body.toString(utf16 ? "utf16le" : "utf8").split("\n")) take(e.path, l);
    }
  };
  // ننتظر الكل حتى لو فشل واحد: git شغّال يقفل مجلد النسخة على ويندوز، واللي نجح تنعرض نتيجته
  const done = await Promise.allSettled([
    // اللي جاء من الـ remote (مثل دمج main في الفرع) مو من شغل الجلسة؛ فرع الجلسة المرفوع ينفحص
    (async () => patch(["log", "--no-merges", "--format=", ...PATCH, "HEAD", "--not", assertSha(baseCommit), "--exclude=*/seework/*", `--exclude=*/${LEGACY_NAME}/*`, "--remotes"]))(),
    // دمج معلّق (تحديث من الفرع الأصلي): المقارنة بالفرع الأصلي، فما ينفحص شغله كأنه شغل الجلسة
    (async () => patch(["diff", ...PATCH, (await git(["rev-parse", "-q", "--verify", "MERGE_HEAD"], { ...opts, allowFail: true })).code === 0 ? assertSha(baseCommit) : "HEAD"]))(),
    newFiles(),
  ]);
  // ما نعرف وش في اللي ما انفحص: نوقف للمراجعة بدل ما نقول نظيف
  const errors = done.flatMap((d) => (d.status === "rejected" ? [d.reason] : []));
  const failed = errors.length > 0;
  for (const err of errors) log.warn("تعذّر فحص الأسرار", { err });
  for (const l of text.split("\n")) take("", l);

  const files = new Map<string, string[] | null>();
  const linesOf = (file: string) => {
    if (!files.has(file)) {
      const abs = path.join(worktree, ...file.split("/"));
      try {
        files.set(file, statSync(abs).size > MAX_FILE_BYTES ? null : readFileSync(abs, "utf8").split("\n"));
      } catch {
        files.set(file, []); // انحذف من بعد
      }
    }
    return files.get(file)!;
  };
  const h = createHash("sha256");
  for (const k of [...found.keys()].sort()) h.update(k).update("\n");
  if (failed) h.update("failed");
  const findings = [...found.values()].map((f): SecretFinding => {
    const at = f.path ? linesOf(f.path) : null;
    const line = at ? at.findIndex((l) => l.includes(f.value)) : -1;
    return {
      path: f.path, kind: f.kind, ...(f.label ? { label: f.label } : {}),
      ...(f.kind === "private-key" ? {} : { hint: `${f.value.slice(0, f.kind === "password" ? 2 : 6)}…` }),
      ...(line >= 0 ? { line: line + 1 } : at ? { past: true as const } : {}),
    };
  });
  findings.sort((a, b) => Number(!!a.past) - Number(!!b.past) || (a.path < b.path ? -1 : a.path > b.path ? 1 : (a.line ?? 0) - (b.line ?? 0)));
  if (failed) findings.unshift({ path: "", kind: "unscanned" });
  return { findings: findings.slice(0, MAX_FINDINGS), digest: found.size || failed ? h.digest("hex").slice(0, 32) : "" };
}
