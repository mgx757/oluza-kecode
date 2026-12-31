import { ASK_TOOL } from "./chat.ts";
import type { ApprovalMode } from "./session.ts";

export const EDIT_TOOLS = ["Edit", "MultiEdit", "Write"] as const;

/** أدوات تشغّل أوامر shell (Claude: Bash وPowerShell، وCodex: Shell)؛ نأخذ لقطة قبلها وبعدها */
export const SHELL_TOOLS = ["Bash", "PowerShell", "Shell"] as const;

// ---------------------------------------------------------------- تحليل أوامر shell (تقريبي، للعرض فقط)
// ما يعتمد عليه أي قرار أمني: الموافقة دائماً بيد المستخدم. الهدف تنبيهه (شارة خطر) وتخفيف الضجيج (أوامر القراءة).

/** تحويل الإخراج للعدم (2>&1، ‎>$null، ‎>/dev/null، ‎>NUL) ما يكتب في ملف */
const NULL_REDIRECT = /\d?>&\d|\d?>>?\s*(\$null|\/dev\/null|nul)(?=\s|$|[;|&)])/gi;

/** أجزاء الأمر عند ; && || | والأسطر وفتح الأقواس (ما يحترم علامات التنصيص؛ تقريبي) */
const segments = (cmd: string) =>
  cmd
    .split(/\r?\n|;|&&|\|\||\||\{|\(/)
    .map((s) => s.trim().replace(/^(&|\.|sudo)\s+/i, ""))
    .filter(Boolean);
const firstWords = (seg: string) => seg.split(/\s+/).map((w) => w.toLowerCase());

const READ_ONLY_COMMANDS = new Set([
  "ls", "dir", "cat", "type", "head", "tail", "pwd", "echo", "grep", "rg", "wc", "which", "where", "where.exe", "stat", "du", "df", "tree", "less", "more", "file",
  "test-path", "get-childitem", "gci", "get-content", "gc", "get-item", "gi", "get-itemproperty", "get-location", "gl", "resolve-path", "select-string", "sls",
  "get-command", "gcm", "measure-object", "select-object", "sort-object", "where-object", "format-table", "format-list", "out-string", "write-output", "write-host",
  "get-date", "get-filehash", "split-path", "join-path", "get-process",
]);
const READ_ONLY_GIT = new Set(["status", "log", "diff", "show", "rev-parse", "ls-files", "blame", "describe", "shortlog", "grep"]);

/** الأمر يقرأ بس (ls، cat، Test-Path، Get-ChildItem، git status…): ما يغيّر ملفات، فما نحتاج نقارن قبله وبعده */
export function isReadOnlyCommand(command: string): boolean {
  const cmd = command.replace(NULL_REDIRECT, " ");
  // أي تحويل لملف أو تنفيذ أمر داخل أمر: مو قراءة مضمونة
  if (!cmd.trim() || />|`|\$\(|<\(/.test(cmd)) return false;
  return segments(cmd).every((seg) => {
    const [w, sub = ""] = firstWords(seg);
    if (w === "git") return READ_ONLY_GIT.has(sub);
    if (w === "find") return !/\s-(delete|exec|execdir|ok|fprint)\b/i.test(seg);
    return READ_ONLY_COMMANDS.has(w);
  });
}

export type CommandRiskKind = "delete" | "overwrite" | "git" | "outside";
/** danger = حذف أو كتابة فوق ملفات أو git هدّام (أو أي كتابة برا المجلد)؛ outside = قراءة بس برا مجلد الجلسة (تنبيه، مو خطر) */
export type RiskLevel = "danger" | "outside";
export interface CommandRisk {
  kind: CommandRiskKind;
  level: RiskLevel;
  /** وصف قصير بالعربي يظهر في شارة الخطر */
  label: string;
  /** المسار برا مجلد الجلسة (لما kind = outside) */
  path?: string;
}

/** أعلى مستوى في قائمة مخاطر: خطر، أو خارج المشروع فقط، أو null بدون مخاطر */
export function riskLevel(risks: readonly CommandRisk[]): RiskLevel | null {
  if (risks.some((r) => r.level === "danger")) return "danger";
  return risks.length ? "outside" : null;
}

/** أدوات قراءة بس (Claude): على مسار برا المجلد تنبيه «خارج المشروع» مو خطر */
export const READ_REQUEST_TOOLS = ["Read", "Grep", "Glob", "LS", "NotebookRead"] as const;

/** طلب أداة يقرأ بس: أداة قراءة، أو أمر طرفية للقراءة (ls، Test-Path، git status…) */
export function isReadRequest(tool: string, input: Record<string, unknown>): boolean {
  if ((READ_REQUEST_TOOLS as readonly string[]).includes(tool)) return true;
  return (SHELL_TOOLS as readonly string[]).includes(tool) && typeof input.command === "string" && isReadOnlyCommand(input.command);
}

const DELETE_FIRST = new Set(["rm", "rmdir", "rd", "del", "erase", "ri", "unlink", "shred", "remove-item", "clear-content", "clc"]);
const DELETE_ANYWHERE = /\b(remove-item|clear-content)\b/i;
const OVERWRITE_FIRST = new Set(["mv", "move", "move-item", "mi", "set-content", "out-file", "truncate", "dd"]);
const OVERWRITE_ANYWHERE = /\b(set-content|out-file)\b/i;
const GIT_RISKS: [RegExp, string][] = [
  [/\bgit\s+reset\b[^;&|\n]*\s--hard\b/i, "git reset --hard"],
  [/\bgit\s+push\b[^;&|\n]*\s(--force(-with-lease)?|-f)\b/i, "git push --force"],
  [/\bgit\s+clean\b[^;&|\n]*\s-[a-z]*f/i, "git clean -f"],
  [/\bgit\s+checkout\s+(--\s+)?\.(\s|$)/i, "git checkout ."],
  [/\bgit\s+restore\b/i, "git restore"],
  [/\bgit\s+branch\b[^;&|\n]*\s-D\b/, "git branch -D"],
  [/\bgit\s+stash\s+(drop|clear)\b/i, "git stash drop"],
];

/** مسار مطلق موحّد (شرطات أمامية، بدون . و..، حروف صغيرة لمسارات ويندوز)؛ /c/x في Git Bash = C:/x */
export function normalizePath(p: string, base = ""): string {
  let s = p.replace(/\\/g, "/");
  const bash = s.match(/^\/([a-zA-Z])(\/|$)/);
  if (bash) s = `${bash[1]}:/${s.slice(3)}`;
  const absolute = /^[a-zA-Z]:/.test(s) || s.startsWith("/");
  if (!absolute && base) s = `${normalizePath(base)}/${s}`;
  const win = /^[a-zA-Z]:/.test(s);
  const head = win ? s.slice(0, 2) : s.startsWith("//") ? "/" : "";
  const parts: string[] = [];
  for (const part of s.slice(win ? 2 : 0).split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  const out = `${head}/${parts.join("/")}`;
  return win ? out.toLowerCase() : out;
}

/** الجزء داخل المجلد (أو هو نفسه) */
export function isInside(p: string, dir: string): boolean {
  const a = normalizePath(p, dir);
  const d = normalizePath(dir);
  return a === d || a.startsWith(d.endsWith("/") ? d : `${d}/`);
}

/** المسارات المكتوبة في الأمر: المطلقة (C:\، ‎\\server، ‎/a/b، ‎~) والنسبية اللي تطلع لفوق (..) */
function commandPaths(cmd: string): string[] {
  const tokens = cmd.match(/"[^"]*"|'[^']*'|[^\s"';|&<>(){}]+/g) ?? [];
  const out: string[] = [];
  for (let t of tokens) {
    t = t.replace(/^["']|["']$/g, "");
    if (t.includes("://")) continue;
    // -Path:C:\x أو --out=C:\x
    const eq = t.match(/^-{1,2}[\w-]+[:=](.+)$/);
    if (eq) t = eq[1];
    if (/^(\$null|nul|\/dev\/null)$/i.test(t)) continue;
    const isPath =
      /^[a-zA-Z]:[\\/]/.test(t) ||
      t.startsWith("\\\\") ||
      /^~([\\/]|$)/.test(t) ||
      (t.startsWith("/") && (t.indexOf("/", 1) > 0 || t.length >= 5)) ||
      /^\.\.([\\/]|$)/.test(t);
    if (isPath) out.push(t);
  }
  return out;
}

/**
 * مخاطر أمر shell قبل الموافقة: حذف، كتابة فوق ملفات، أوامر git تمسح شغلاً، أو مسار برا مجلد الجلسة (cwd).
 * تقريبي وواسع عن قصد: الهدف شارة تنبّه المستخدم، مو منع.
 */
export function commandRisks(command: string, cwd: string): CommandRisk[] {
  const risks: CommandRisk[] = [];
  const add = (kind: CommandRiskKind, label: string, level: RiskLevel = "danger", path?: string) => {
    if (!risks.some((r) => r.kind === kind && r.label === label)) risks.push({ kind, level, label, ...(path ? { path } : {}) });
  };
  const cmd = command.replace(NULL_REDIRECT, " ");
  const segs = segments(cmd);
  if (DELETE_ANYWHERE.test(cmd) || segs.some((s) => DELETE_FIRST.has(firstWords(s)[0])) || /\bfind\b[^;&|\n]*\s-delete\b/i.test(cmd)) add("delete", "يحذف ملفات");
  if (
    OVERWRITE_ANYWHERE.test(cmd) ||
    segs.some((s) => OVERWRITE_FIRST.has(firstWords(s)[0])) ||
    // تحويل لملف (‎>)، مو ‎>> ولا => ولا >= ولا ->
    /(^|[^>\d&=-])>(?![>=])\s*[^\s&]/.test(cmd) ||
    /\bsed\s+(-[a-z]*i|--in-place)\b/i.test(cmd) ||
    /\b(copy-item|cp|copy)\b[^;&|\n]*\s-(force|f)\b/i.test(cmd)
  )
    add("overwrite", "يكتب فوق ملفات");
  for (const [re, label] of GIT_RISKS) if (re.test(cmd)) add("git", label);
  if (cwd) {
    // أمر قراءة بس على مسار برا المجلد = تنبيه «خارج المشروع»؛ أي أمر ثاني (يكتب أو يشغّل شي) برا المجلد = خطر
    const level: RiskLevel = isReadOnlyCommand(command) ? "outside" : "danger";
    for (const p of commandPaths(cmd)) {
      if (p.startsWith("~") || !isInside(p, cwd)) add("outside", `مسار خارج مجلد الجلسة: ${p}`, level, p);
    }
  }
  return risks;
}

/** نص الأمر في طلب أداة (Bash/PowerShell/Shell)، أو null لو الأداة مو أمر */
export const requestCommand = (r: { id?: string; input: Record<string, unknown> }): string | null => (typeof r.input.command === "string" ? r.input.command : null);

/** المسار المستهدف في مدخلات أداة ملفات (Read/Grep/Glob/LS/NotebookEdit…) */
export function requestPath(r: { id?: string; input: Record<string, unknown> }): string | null {
  for (const k of ["file_path", "notebook_path", "path"] as const) {
    const p = r.input[k];
    if (typeof p === "string" && p) return p;
  }
  return null;
}

/**
 * مخاطر طلب أداة: مخاطر الأمر، ومسار ملف برا مجلد الجلسة.
 * أداة قراءة (Read/Grep/Glob/LS) على مسار برا = «خارج المشروع» (تنبيه)، وأي أداة ثانية تكتب برا = خطر.
 */
export function requestRisks(r: { id?: string; tool: string; input: Record<string, unknown> }, cwd: string): CommandRisk[] {
  const command = requestCommand(r);
  const risks = command ? commandRisks(command, cwd) : [];
  const p = requestPath(r);
  if (p && cwd && !isInside(p, cwd) && !risks.some((x) => x.kind === "outside")) {
    const read = (READ_REQUEST_TOOLS as readonly string[]).includes(r.tool);
    risks.push({ kind: "outside", level: read ? "outside" : "danger", label: `مسار خارج مجلد الجلسة: ${p}`, path: p });
  }
  return risks;
}

// ---------------------------------------------------------------- الملفات الحساسة (أسرار ومفاتيح)

/**
 * أسماء ملفات فيها أسرار (بعد تصغير الحروف): ما تدخل في أي موافقة جماعية، وتبان عليها شارة «ملف حساس».
 * القائمة الوحيدة؛ أي ملف جديد يتضاف هنا ومعه حالة في apps/web/test/sensitive-files.test.ts.
 */
export const SENSITIVE_FILE_NAMES: readonly RegExp[] = [
  /^\.env(\..*)?$/,
  /^(?!(process|import\.meta)\.env$).*\.env$/,
  /^\.envrc$/,
  /\.(pem|key|p12|pfx|jks|keystore|ppk|kdbx)$/,
  // مفاتيح SSH (بدون .pub)
  /^(?!.*\.pub$)id_(rsa|dsa|ecdsa|ed25519|xmss)(_sk)?([_.-].*)?$/,
  /^(\.npmrc|\.netrc|_netrc|\.pypirc|\.git-credentials|\.pgpass|\.htpasswd|\.dockercfg|\.token|token\.txt|dev-token)$/,
  /^\.credentials$|^\.?credentials\.(json|ya?ml|toml|ini|xml|db)$|[_-]credentials\.json$/,
  /^(client_secret.*|service[-_]?account.*|secrets?|tokens?|auth)\.(json|ya?ml|toml)$/,
];

/** مسارات حساسة بمجلدها (بشرطات أمامية وحروف صغيرة) */
export const SENSITIVE_PATHS: readonly RegExp[] = [
  // أي شي في .ssh ما عدا المفاتيح العامة وknown_hosts
  /(^|\/)\.ssh(\/(?!.*\.pub$|known_hosts$).*)?$/,
  /(^|\/)\.aws\/(credentials|config)$/,
  /(^|\/)\.docker\/config\.json$/,
  /(^|\/)\.kube\/config$/,
  /(^|\/)\.config\/gh\/hosts\.yml$/,
];

export function isSensitivePath(p: string): boolean {
  const path = p.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
  // ويندوز يتجاهل النقاط والمسافات في آخر الاسم، و«::$DATA» نفس الملف
  const name = path.slice(path.lastIndexOf("/") + 1).split(":")[0].replace(/[. ]+$/, "");
  if (!name) return false;
  return SENSITIVE_FILE_NAMES.some((r) => r.test(name)) || SENSITIVE_PATHS.some((r) => r.test(path));
}

/** أسماء نجرّب عليها نمط فيه * أو ?: لو النمط ممكن يطابق واحد منها فهو حساس */
const SENSITIVE_SAMPLES = [".env", ".env.local", ".envrc", "server.pem", "server.key", "cert.p12", "cert.pfx", "id_rsa", "id_ed25519", "id_ecdsa", ".npmrc", ".netrc", ".pypirc", ".git-credentials", "credentials.json"];

function globMayBeSensitive(token: string): boolean {
  const name = token.replace(/\\/g, "/").toLowerCase().split("/").pop() ?? "";
  if (!/[*?[{]/.test(name)) return false;
  const body = name.replace(/\[[^\]]*\]|\{[^}]*\}|\*+|\?|[.+^$()|\\[\]{}]/g, (m) => {
    if (m[0] === "*") return ".*";
    if (m === "?") return ".";
    if (m.length > 1 && m[0] === "[") return m.replace(/^\[!/, "[^");
    if (m.length > 1 && m[0] === "{") return `(${m.slice(1, -1).split(",").map((x) => x.replace(/[.*+?^$()|[\]\\]/g, "\\$&")).join("|")})`;
    return `\\${m}`;
  });
  try {
    const re = new RegExp(`^${body}$`);
    return SENSITIVE_SAMPLES.some((s) => re.test(s));
  } catch {
    return false;
  }
}

/**
 * الملفات الحساسة اللي يذكرها طلب أداة: مسار الأداة، وglob الـ Grep، وكل كلمة في أمر الطرفية.
 * يقرأ النص بس: أمر يقرأ مجلد كامل (grep -r، git diff) ممكن يطلّع سر بدون ما يذكر اسمه.
 */
export function sensitiveTargets(r: { tool: string; input: Record<string, unknown> }): string[] {
  const found: string[] = [];
  const check = (value: string) => {
    if (isSensitivePath(value) || globMayBeSensitive(value)) found.push(value);
  };
  for (const k of ["file_path", "notebook_path", "path", ...(r.tool === "Grep" ? ["glob"] : [])]) {
    const v = r.input[k];
    if (typeof v === "string" && v) check(v);
  }
  const command = requestCommand(r);
  // علامات التنصيص تنشال (.e"n"v)، والفاصلة داخل {a,b} تبقى
  if (command) command.replace(/["'`]/g, "").split(/[\s;|&<>()=:]+|,(?![^{}]*\})/).filter(Boolean).forEach(check);
  return [...new Set(found)];
}

/** قراءة ممكن تطلّع سر: أداة قراءة، أو أمر طرفية، يذكر ملفاً حساساً */
export function isSensitiveRead(tool: string, input: Record<string, unknown>): boolean {
  if (!(READ_REQUEST_TOOLS as readonly string[]).includes(tool) && !(SHELL_TOOLS as readonly string[]).includes(tool)) return false;
  return sensitiveTargets({ tool, input }).length > 0;
}

// ---------------------------------------------------------------- الموافقة التلقائية (وضع الموافقات)

/** أدوات الشبكة (Claude)؛ في الوصول الجزئي تسأل دائماً */
export const NETWORK_TOOLS = ["WebFetch", "WebSearch"] as const;

/** مسار داخل .git (مو .gitignore ولا .github) */
const touchesGitDir = (p: string) => /(^|\/)\.git(\/|$)/.test(normalizePath(p));

/** ما يحتاجه قرار الموافقة التلقائية من الطلب */
export type AutoApprovalRequest =
  | { kind: "tool"; tool: string; input: Record<string, unknown> }
  /** تعديل ملفات (Claude: Edit/Write/MultiEdit، Codex: تغيير ملفات)؛ raw = تعذّر حساب التغيير، delete = يحذف ملفاً */
  | { kind: "edit"; files: { filePath: string; movePath?: string; raw?: boolean; delete?: boolean }[] };

/**
 * هل يوافق الخادم تلقائياً على الطلب في هذا الوضع؟ (false = يسأل المستخدم كالعادة)
 * - partial: القراءة والبحث داخل المجلد، وتعديل ملفات داخل المجلد (والخادم يقصره على نسخة المحادثة: approvalScope.ts). الأوامر والشبكة وما برا المجلد وأي خطر = يسأل.
 * - full: كل شي بدون سؤال (مثل وضع تجاوز الصلاحيات في Claude Code والوصول الكامل في Codex).
 * أسئلة الوكيل (AskUserQuestion) تنتظر المستخدم دائماً، والتغيير اللي ما قدرنا نحسبه (raw) يسأل في الوصول الجزئي.
 */
export function autoApprove(mode: ApprovalMode | undefined, req: AutoApprovalRequest, cwd: string): boolean {
  if (!mode || !cwd) return false;
  // الوصول الكامل مثل Claude Code (bypassPermissions) وCodex (Full access): كل شي بدون سؤال إلا أسئلة الوكيل لك
  if (mode === "full") return req.kind === "edit" ? req.files.length > 0 : req.tool !== ASK_TOOL;
  if (req.kind === "edit") {
    if (!req.files.length) return false;
    return req.files.every((f) => {
      const paths = [f.filePath, ...(f.movePath ? [f.movePath] : [])];
      if (f.raw || paths.some((p) => !isInside(p, cwd) || touchesGitDir(p))) return false;
      return !f.delete && !f.movePath;
    });
  }
  const { tool, input } = req;
  if (tool === ASK_TOOL) return false;
  if ((EDIT_TOOLS as readonly string[]).includes(tool)) {
    const p = requestPath(req);
    return !!p && isInside(p, cwd) && !touchesGitDir(p);
  }
  const path = requestPath(req);
  // Codex يرسل مجلد التنفيذ مع الأمر
  const execDir = typeof input.cwd === "string" && input.cwd ? input.cwd : null;
  if (path && (!isInside(path, cwd) || touchesGitDir(path))) return false;
  if (execDir && !isInside(execDir, cwd)) return false;
  // ملف أسرار أو مفتاح: يسأل دائماً، ولو داخل المجلد
  if (isSensitiveRead(tool, input)) return false;
  if ((READ_REQUEST_TOOLS as readonly string[]).includes(tool)) return (tool !== "Read" && tool !== "NotebookRead") || !!path;
  // الأوامر والشبكة تسأل في الوصول الجزئي
  return false;
}
