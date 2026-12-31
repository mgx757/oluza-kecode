import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EDIT_TOOLS, EMPTY_POLICY, NETWORK_TOOLS, SHELL_TOOLS, isReadOnlyCommand, isSensitiveRead, type ProjectPolicy } from "@seework/shared";
import { userDataDir } from "./datadir.js";
import { memoryScope } from "./projectMemory.js";
import { ProjectConfigError } from "./projects.js";
import type { Session } from "./session.js";
import { hostOf, isLoopback, siteListed, siteRule, sitesInCommand } from "./sitePolicy.js";

/**
 * سياسة المشروع: أوامر تشتغل بدون سؤال، وأوامر تسأل دائماً، وأوامر ممنوعة، وملفات ما تتعدّل.
 * الملف في مجلد بيانات SeeWork مو في المستودع: مستودع منسوخ أو وكيل يعدّل ملفاته ما يقدر يوسّع صلاحياته.
 *
 * ومواقع يفتحها الوكيل بدون سؤال، واللي برا القائمة يسأل أو ينرفض (sitePolicy.ts).
 *
 * المبدأ: السماح مطابقة ضيقة (أي شي ما نفهمه يسأل)، والمنع والسؤال مطابقة واسعة.
 * المنع يقرأ نص الأمر بس، فسكربت يشغّل الأمر من داخله ما ينكشف: قاعدة عمل، مو عزل.
 */

export const MAX_RULES = 100;
const MAX_RULE_CHARS = 200;
const FIELDS = ["allow", "ask", "deny", "protect"] as const;

const fileFor = (scope: string) => path.join(userDataDir(), "policy", `${scope}.json`);

const lines = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string").map((x) => x.trim().replace(/\s+/g, " ")).filter(Boolean))] : []);

/** null = الملف موجود وما ينقرأ: ما نوافق تلقائياً على شي لين ينصلح */
export function readPolicy(scope: string): ProjectPolicy | null {
  let text: string;
  try {
    text = readFileSync(fileFor(scope), "utf8");
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? EMPTY_POLICY : null;
  }
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    if (!FIELDS.every((f) => Array.isArray(raw[f]))) return null;
    // ملف قديم ما فيه مواقع: القائمة فاضية ومطفّية
    if (raw.sites !== undefined && !Array.isArray(raw.sites)) return null;
    return { allow: lines(raw.allow), ask: lines(raw.ask), deny: lines(raw.deny), protect: lines(raw.protect), sites: lines(raw.sites), otherSites: raw.otherSites === "block" ? "block" : "ask" };
  } catch {
    return null;
  }
}

/** علامات تركّب أمراً ثانياً أو تحوّل الإخراج أو تحط قيمة ما نشوفها */
const COMPOSED = /[;&|<>()`$%{}^\r\n\u0000-\u0008]/;

export function writePolicy(dir: string, value: unknown): ProjectPolicy {
  const v = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const policy: ProjectPolicy = { allow: lines(v.allow), ask: lines(v.ask), deny: lines(v.deny), protect: lines(v.protect), sites: [], otherSites: v.otherSites === "block" ? "block" : "ask" };
  for (const site of lines(v.sites)) {
    const rule = siteRule(site);
    if (!rule) throw new ProjectConfigError(`اكتب اسم موقع واحد في كل سطر، مثل example.com أو *.example.com: ${site.slice(0, 60)}`);
    if (!policy.sites.includes(rule)) policy.sites.push(rule);
  }
  for (const f of [...FIELDS, "sites"] as const) {
    if (policy[f].length > MAX_RULES) throw new ProjectConfigError(`الحد ${MAX_RULES} سطر لكل قائمة في السياسة.`);
    const long = policy[f].find((r) => r.length > MAX_RULE_CHARS);
    if (long) throw new ProjectConfigError(`سطر أطول من ${MAX_RULE_CHARS} حرف في السياسة: ${long.slice(0, 40)}…`);
  }
  for (const f of ["allow", "ask", "deny"] as const) {
    const bad = policy[f].find((r) => COMPOSED.test(r) || /["']/.test(r) || r.replace(/ \*$/, "").includes("*"));
    if (bad) throw new ProjectConfigError(`اكتب أمراً واحداً في كل سطر، والنجمة في آخره فقط: ${bad}`);
  }
  const outside = policy.protect.find((r) => path.isAbsolute(r) || /^[a-z]:|(^|[\\/])\.\.([\\/]|$)/i.test(r) || !/[^\s*?\\/.]/.test(r));
  if (outside) throw new ProjectConfigError(`اكتب اسم ملف أو مسار داخل المشروع: ${outside}`);
  const file = fileFor(memoryScope(dir));
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ dir, ...policy, updatedAt: Date.now() }, null, 1));
  renameSync(tmp, file);
  return policy;
}

// ------------------------------------------------------------------ قراءة الأمر

const SHELLS = new Set(["bash", "sh", "zsh", "dash", "cmd", "powershell", "pwsh"]);
/** كلمات قبل الأمر الفعلي */
const PREFIXES = new Set(["sudo", "env", "nohup", "time", "command", "exec", "call", "start", "xargs", "eval", "&", ".", "do", "then", "else", "!", "invoke-expression", "iex"]);
const programName = (w: string) => w.replace(/^.*[\\/]/, "").replace(/\.(exe|cmd|bat|ps1)$/i, "").toLowerCase();

/** يقسم النص لأوامر، وكل أمر لكلماته بدون علامات التنصيص */
function split(text: string): string[][] {
  const out: string[][] = [];
  let words: string[] = [];
  let word = "";
  let started = false;
  let quote = "";
  const endWord = () => {
    if (started) words.push(word);
    word = "";
    started = false;
  };
  const endCall = () => {
    endWord();
    if (words.length) out.push(words);
    words = [];
  };
  for (const c of text) {
    if (quote) {
      if (c === quote) quote = "";
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      started = true;
    } else if (/[;&|(){}\r\n]/.test(c)) endCall();
    else if (/[\s<>]/.test(c)) endWord();
    else {
      word += c;
      started = true;
    }
  }
  endCall();
  return out;
}

export interface Call {
  program: string;
  args: string[];
}

/** كل الأوامر داخل النص، ومعها اللي داخل bash -c و$(…)؛ hidden = فيه جزء ما نقدر نقرأه */
export function commandCalls(text: string, depth = 0): { calls: Call[]; hidden: boolean } {
  if (depth > 4) return { calls: [], hidden: true };
  const calls: Call[] = [];
  let hidden = false;
  const inner = (t: string) => {
    const r = commandCalls(t, depth + 1);
    calls.push(...r.calls);
    hidden ||= r.hidden;
  };
  // & $x: متغيّر يشتغل كأمر
  if (/&\s*\$/.test(text)) hidden = true;
  for (const m of text.matchAll(/\$\(([^()]*(?:\([^()]*\)[^()]*)*)\)|`([^`]+)`/g)) inner(m[1] ?? m[2] ?? "");
  for (const words of split(text)) {
    let i = 0;
    while (i < words.length) {
      // PowerShell: $x = git push
      if (/^\$[\w:]+$/.test(words[i]!) && words[i + 1] === "=") i += 2;
      else if (PREFIXES.has(programName(words[i]!)) || /^\$?(env:)?\w+=/i.test(words[i]!) || (i > 0 && words[i]!.startsWith("-"))) i++;
      else break;
    }
    if (i >= words.length) continue;
    const program = programName(words[i]!);
    const args = words.slice(i + 1);
    // eval "git push": الأمر كله كلمة وحدة بين علامتين
    if (/\s/.test(words[i]!) && i > 0) inner(words.slice(i).join(" "));
    // القيمة نفسها متغيّر: ما نعرف وش بيشتغل
    if (/^[$%]\w+%?$/.test(program) && args.length) hidden = true;
    calls.push({ program, args });
    if (!SHELLS.has(program)) continue;
    if (args.some((a) => /^[-/]e(c|n\w*)?$/i.test(a) && program !== "cmd" && !/^(ba|z|da)?sh$/.test(program))) hidden = true;
    const at = args.findIndex((a) => /^(-\w*c|\/[ck]|-command)$/i.test(a));
    if (at >= 0) inner(args.slice(at + 1).join(" "));
    // PowerShell بدون -Command ياخذ الباقي كأمر
    else if (/^(pwsh|powershell)$/.test(program)) inner(args.filter((a) => !a.startsWith("-")).join(" "));
  }
  return { calls, hidden };
}

/**
 * كلمات القاعدة بالترتيب؛ ما بينها خيارات (وقيمة بعد الخيار) بس، فـ git -C x push يطابق git push.
 * وخيارات القاعدة في أي مكان، فـ git push origin main --force يطابق git push --force
 */
export function matchesRule(call: Call, rule: string): boolean {
  const [program, ...rest] = rule.replace(/ \*$/, "").toLowerCase().split(" ");
  if (call.program !== programName(program!)) return false;
  const args = call.args.map((a) => a.toLowerCase());
  if (!rest.filter((w) => w.startsWith("-")).every((w) => args.some((a) => a === w || a.startsWith(`${w}=`)))) return false;
  let at = 0;
  for (const w of rest.filter((x) => !x.startsWith("-"))) {
    while (at < args.length && args[at] !== w && (args[at]!.startsWith("-") || (at > 0 && args[at - 1]!.startsWith("-")))) at++;
    if (args[at] !== w) return false;
    at++;
  }
  return true;
}

/** Codex يغلّف الأمر بـ pwsh -Command أو bash -lc: نرجّع اللي داخله لو الغلاف معروف بالكامل */
export function unwrapShell(command: string): string {
  const m = /^(?:"([^"]+)"|'([^']+)'|(\S+))\s+(?:-(?:NoProfile|NoLogo|NonInteractive)\s+)*(?:-Command|-l?c)\s+([^]+)$/i.exec(command.trim());
  if (!m) return command.trim();
  const shell = m[1] ?? m[2] ?? m[3]!;
  const known = /^(pwsh|powershell|bash|sh|zsh)(\.exe)?$/i.test(shell) || /^(\/usr)?\/bin\/(ba|z)?sh$/.test(shell) || /^c:\\(program files|windows)\\[^:]*\\(pwsh|powershell|bash)\.exe$/i.test(shell);
  if (!known || shell.includes("..")) return command.trim();
  const body = m[4]!.trim();
  const q = body[0];
  return (q === '"' || q === "'") && body.endsWith(q) && body.length > 1 && !body.slice(1, -1).includes(q) ? body.slice(1, -1).trim() : body;
}

/** السماح: الأمر كله بالضبط، أو يبدأ بالقاعدة لو آخرها *. أي تركيب أو تحويل أو متغيّر يسأل */
export function allowed(command: string, rules: readonly string[]): boolean {
  const cmd = unwrapShell(command);
  if (!cmd || COMPOSED.test(cmd)) return false;
  const text = cmd.replace(/[ \t]+/g, " ");
  return rules.some((r) => (r.endsWith(" *") ? text === r.slice(0, -2) || text.startsWith(r.slice(0, -1)) : text === r));
}

// ------------------------------------------------------------------ الملفات

const slash = (p: string) => p.replace(/\\/g, "/");

/** اسم بدون / يطابق أي جزء من المسار، والمسار من جذر المشروع؛ والمجلد يشمل اللي داخله. * داخل الجزء، و** لأي عمق */
export function protectedBy(relative: string, rules: readonly string[]): string | undefined {
  const parts = slash(relative).split("/").filter((p) => p && p !== ".");
  return rules.find((rule) => {
    const r = slash(rule).replace(/^\.?\/+|\/+$/g, "");
    const body = r.split(/(\*\*\/|\*\*|\*|\?)/).map((t) => (t === "**/" ? "(?:.*/)?" : t === "**" ? ".*" : t === "*" ? "[^/]*" : t === "?" ? "[^/]" : t.replace(/[.+^${}()|[\]\\]/g, "\\$&"))).join("");
    const re = new RegExp(`^${body}$`, "i");
    return r.includes("/") ? parts.some((_, i) => re.test(parts.slice(0, i + 1).join("/"))) : parts.some((p) => re.test(p));
  });
}

function protectedFile(file: string, cwd: string, rules: readonly string[]): string | undefined {
  const abs = path.resolve(cwd, file);
  const found = protectedBy(path.relative(cwd, abs), rules);
  if (found) return found;
  // رابط داخل المشروع يوصل لملف محمي باسم ثاني
  for (const [known, rest] of [[abs, ""], [path.dirname(abs), path.basename(abs)]] as const) {
    try {
      return protectedBy(path.relative(realpathSync.native(cwd), path.join(realpathSync.native(known), rest)), rules);
    } catch {
      // ملف جديد: نشوف مجلده
    }
  }
  return undefined;
}

// ------------------------------------------------------------------ القرار

export type PolicyRequest = { kind: "tool"; tool: string; input: Record<string, unknown> } | { kind: "edit"; files: readonly { filePath: string; movePath?: string }[] };
export type Verdict = { action: "deny"; rule: string; what: "command" | "file" | "site" } | { action: "ask" } | { action: "allow" } | null;

const isShell = (t: string) => (SHELL_TOOLS as readonly string[]).includes(t);
const PLAIN_INPUT = new Set(["command", "description", "cwd", "timeout", "run_in_background"]);

function editedFiles(req: PolicyRequest): string[] {
  if (req.kind === "edit") return req.files.flatMap((f) => [f.filePath, ...(f.movePath ? [f.movePath] : [])]);
  const { tool, input } = req;
  // تعديل ما انعرض له diff (الوصول الكامل) يوصل بقائمة ملفاته
  if (tool === "edit" && Array.isArray(input.files)) return input.files.filter((f): f is string => typeof f === "string");
  if (!(EDIT_TOOLS as readonly string[]).includes(tool) && tool !== "NotebookEdit") return [];
  return [input.file_path, input.notebook_path, input.path].filter((f): f is string => typeof f === "string" && !!f);
}

/** القائمة ما تشتغل لين يكتب المستخدم موقعاً أو يختار منع الباقي */
export const sitesActive = (p: ProjectPolicy | null): boolean => !!p && (p.sites.length > 0 || p.otherSites === "block");

/** أدوات الويب: في القائمة يسمح، وبراها يسأل أو يرفض. البحث ما له موقع واحد، فيسأل مع المنع */
function webVerdict(policy: ProjectPolicy, tool: string, input: Record<string, unknown>): Verdict {
  if (tool === "WebSearch") {
    const only = Array.isArray(input.allowed_domains) ? input.allowed_domains.map((d) => siteRule(String(d))) : [];
    if (only.length && only.every((d) => d && siteListed(d, policy.sites))) return { action: "allow" };
    return policy.otherSites === "block" ? { action: "ask" } : null;
  }
  const urls = Array.isArray(input.urls) ? input.urls : [input.url];
  const hosts = urls.map((u) => (typeof u === "string" && /^https?:/i.test(u.trim()) ? hostOf(u) : null));
  if (hosts.length && hosts.every((h) => h !== null && siteListed(h, policy.sites))) return { action: "allow" };
  // جهازك نفسه (خادم التطوير): يمشي على وضع الموافقات
  const outside = hosts.filter((h) => h === null || (!isLoopback(h) && !siteListed(h, policy.sites)));
  if (hosts.length && !outside.length) return null;
  const known = outside.find((h) => h !== null);
  return policy.otherSites === "block" && known ? { action: "deny", rule: known, what: "site" } : { action: "ask" };
}

/** null = السياسة ما تقول شي، فيمشي وضع الموافقات */
export function policyVerdict(policy: ProjectPolicy | null, req: PolicyRequest, cwd: string): Verdict {
  if (!policy) return { action: "ask" };
  for (const f of editedFiles(req)) {
    const rule = protectedFile(f, cwd, policy.protect);
    if (rule) return { action: "deny", rule, what: "file" };
  }
  if (req.kind === "tool" && sitesActive(policy) && (NETWORK_TOOLS as readonly string[]).includes(req.tool)) return webVerdict(policy, req.tool, req.input);
  if (req.kind !== "tool" || !isShell(req.tool)) return null;
  const command = typeof req.input.command === "string" ? req.input.command : "";
  if (policy.deny.length || policy.ask.length || policy.protect.length || sitesActive(policy)) {
    const { calls, hidden } = commandCalls(command);
    const denied = policy.deny.find((r) => calls.some((c) => matchesRule(c, r)));
    if (denied) return { action: "deny", rule: denied, what: "command" };
    const outside = sitesActive(policy) && !isReadOnlyCommand(command) ? sitesInCommand(command, calls, hidden).filter((x) => x.host === null || !siteListed(x.host, policy.sites)) : [];
    const blocked = policy.otherSites === "block" ? outside.find((x) => x.connects && x.host !== null) : undefined;
    if (blocked) return { action: "deny", rule: blocked.host!, what: "site" };
    if (outside.length) return { action: "ask" };
    if (hidden || policy.ask.some((r) => calls.some((c) => matchesRule(c, r)))) return { action: "ask" };
    const execDir = typeof req.input.cwd === "string" && req.input.cwd ? path.resolve(cwd, req.input.cwd) : cwd;
    const named = calls.flatMap((c) => c.args).flatMap((a) => a.split(/[=,:]/)).filter((a) => a && !a.startsWith("-"));
    if (policy.protect.length && !isReadOnlyCommand(command) &&
        named.some((a) => protectedBy(path.relative(cwd, path.resolve(execDir, a)), policy.protect))) return { action: "ask" };
  }
  if (!allowed(command, policy.allow) || isSensitiveRead(req.tool, req.input)) return null;
  return Object.keys(req.input).every((k) => PLAIN_INPUT.has(k)) ? { action: "allow" } : null;
}

/** قرار سياسة مشروع الجلسة؛ المحادثة السريعة ما لها مشروع. الملف ينقرأ مع كل طلب، فالتعديل يمشي فوراً */
export const projectVerdict = (s: Session, req: PolicyRequest): Verdict => (s.memory.dir ? policyVerdict(readPolicy(s.memory.scope), req, s.cwd) : null);

export const projectSitesActive = (s: Session): boolean => !!s.memory.dir && sitesActive(readPolicy(s.memory.scope));

export const deniedReason = (v: Extract<Verdict, { action: "deny" }>): string =>
  v.what === "site" ? `هذا الموقع خارج قائمة المواقع المسموحة في سياسة المشروع: ${v.rule}` : v.what === "file" ? `سياسة المشروع تمنع تعديل هذا الملف: ${v.rule}` : `سياسة المشروع تمنع هذا الأمر: ${v.rule}`;
