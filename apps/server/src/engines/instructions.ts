import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { trustRoot } from "../projectTrust.js";

/** ملفات التعليمات في كل مجلد من جذر المستودع لين مجلد الجلسة، بنفس ترتيب Claude Code */
const DIR_FILES: readonly { name: string; label: string }[] = [
  { name: "CLAUDE.md", label: "project instructions, checked into the codebase" },
  { name: path.join(".claude", "CLAUDE.md"), label: "project instructions, checked into the codebase" },
  { name: "CLAUDE.local.md", label: "user's private project instructions, not checked in" },
];
/** تعليمات الوكلاء الموحّدة (يقرأها Codex وOpenCode بأنفسهم): SeeWork يعطيها لـ Claude ووكلاء ACP، ويعطي CLAUDE.md لـ Codex */
const AGENTS_FILE = { name: "AGENTS.md", label: "project instructions for coding agents (AGENTS.md), checked into the codebase" };

/**
 * agents = نضيف AGENTS.md من كل مجلد (للمحرّكات اللي ما تقرأه بنفسها).
 * skipAgents = المحرّك يقرأ AGENTS.md بنفسه: ما نضيفه ولو استورده CLAUDE.md بـ @، وCLAUDE.md اللي نصه نفس AGENTS.md ما يتكرر.
 */
export interface InstructionOptions {
  agents?: boolean;
  skipAgents?: boolean;
}

/** مجلد القواعد: ‎.claude/rules/**\/*.md */
const RULES_DIR = path.join(".claude", "rules");
/** نفس حد Claude Code لعمق الاستيراد بـ @ */
const MAX_IMPORT_DEPTH = 5;
/** حد أعلى لحجم التعليمات المضافة لتعليمات النظام (بالأحرف) */
export const MAX_INSTRUCTIONS_CHARS = 40_000;
/** حد حجم الملف الواحد (مثل حد ملفات md في نسخ إعدادات المشروع): ملف أكبر ما ينقرأ أبداً */
export const MAX_INSTRUCTION_FILE_BYTES = 256 * 1024;
/** حد عدد ملفات القواعد وعمق مجلداتها: مستودع غريب ما يغرقنا بآلاف الملفات */
const MAX_RULE_FILES = 100;
const MAX_RULE_DEPTH = 4;

/** `@path` في بداية سطر أو بعد مسافة، خارج كتل الكود */
const IMPORT_RE = /(?:^|\s)@((?:\.{1,2}[\\/]|[\\/])?[^\s@`'"()<>]+)/g;

function inside(root: string, p: string) {
  const rel = path.relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** المسار الحقيقي لملف حجمه ضمن الحد (الرابط الرمزي يُتبع، والمستدعي يتأكد إن الهدف داخل الجذر) */
function realFile(p: string): string | null {
  try {
    const real = realpathSync(p);
    const st = statSync(real);
    return st.isFile() && st.size <= MAX_INSTRUCTION_FILE_BYTES ? real : null;
  } catch {
    return null;
  }
}

/** مسارات @ في النص، مع تجاهل كتل الكود (``` و`سطري`) */
function importsIn(text: string): string[] {
  const out: string[] = [];
  const prose = text.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  for (const m of prose.matchAll(IMPORT_RE)) {
    const ref = m[1].replace(/[.,;:!?]+$/, "");
    if (ref) out.push(ref);
  }
  return out;
}

/** ملفات ‎.md في مجلد القواعد، مرتبة؛ ما ندخل مجلداً فرعياً عبر رابط رمزي، والملف المرتبط يتأكد المستدعي إن هدفه داخل المستودع */
function ruleFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string, depth: number) => {
    if (depth > MAX_RULE_DEPTH || out.length >= MAX_RULE_FILES) return;
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= MAX_RULE_FILES) return;
      // مجلد قواعد عبر رابط رمزي ما ندخله (حلقات أو مجلدات برا المستودع)
      const md = /\.md$/i.test(e.name);
      if (e.isSymbolicLink() && !md) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if ((e.isFile() || e.isSymbolicLink()) && md) out.push(p);
    }
  };
  walk(dir, 0);
  return out;
}

/** `paths:` في رأس ملف القاعدة (قائمة YAML أو قيمة وحدة): القاعدة تخص هذي الملفات بس */
function rulePaths(text: string): string[] {
  const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fm) return [];
  const lines = fm[1].split(/\r?\n/);
  const i = lines.findIndex((l) => /^paths\s*:/.test(l));
  if (i < 0) return [];
  const inline = lines[i].replace(/^paths\s*:\s*/, "").trim();
  const clean = (s: string) => s.trim().replace(/^["']|["']$/g, "");
  if (inline) return inline.replace(/^\[|\]$/g, "").split(",").map(clean).filter(Boolean);
  const out: string[] = [];
  for (const l of lines.slice(i + 1)) {
    const m = l.match(/^\s*-\s*(.+)$/);
    if (!m) break;
    out.push(clean(m[1]));
  }
  return out;
}

/** المجلدات من جذر المستودع لين مجلد الجلسة (الأعلى أولاً) */
function chain(repoRoot: string, cwd: string): string[] {
  const dirs: string[] = [];
  for (let d = cwd; ; d = path.dirname(d)) {
    dirs.unshift(d);
    if (d === repoRoot || path.dirname(d) === d || !inside(repoRoot, d)) break;
  }
  return dirs.filter((d) => inside(repoRoot, d));
}

/**
 * يقرأ تعليمات المشروع كنص يضاف لتعليمات النظام: من جذر المستودع (أقرب ‎.git) لين مجلد الجلسة،
 * في كل مجلد CLAUDE.md و‎.claude/CLAUDE.md وCLAUDE.local.md و‎.claude/rules/**\/*.md، والملفات اللي تستوردها بـ @.
 * نحتاجه لأن settingSources بدون "project" ما يحمّل CLAUDE.md، و"project" يحمّل معه
 * ‎.claude/settings.json (قواعد allow وhooks) اللي تتجاوز بطاقات الموافقة. ونسخة Claude منها مستبعدة
 * (claudeMdExcludes) فتنحمّل مرة وحدة.
 * القيود: الرابط الرمزي يُتبع بس لو هدفه داخل المستودع، وما ندخل مجلدات قواعد عبر روابط، والملف الواحد له حد حجم، والمجموع له حد، والاستيراد محصور داخل جذر
 * المستودع (نفس الجذر اللي ينحفظ له قرار الثقة): مستودع غريب ما يقدر يسحب ملفات من خارجه (مثل ~/.ssh).
 * نصوص فقط: ما فيه أوامر ولا إعدادات، فتنقرأ بنفس الطريقة في المجلد الموثوق وغيره.
 */
export function loadProjectInstructions(cwd: string, maxChars = MAX_INSTRUCTIONS_CHARS, opts: InstructionOptions = {}): string | null {
  let root: string;
  try {
    root = realpathSync(cwd);
  } catch {
    return null;
  }
  let repoRoot = trustRoot(root);
  try {
    repoRoot = realpathSync(repoRoot);
  } catch {
    repoRoot = root;
  }
  if (!inside(repoRoot, root)) repoRoot = root;
  const seen = new Set<string>();
  /** نصوص AGENTS.md اللي يقرأها المحرّك بنفسه (skipAgents): ملف بنفس النص ما يتكرر */
  const skipTexts = new Set<string>();
  const norm = (t: string) => t.replace(/\r\n/g, "\n").trim();
  if (opts.skipAgents) {
    for (const dir of chain(repoRoot, root)) {
      const file = realFile(path.join(dir, AGENTS_FILE.name));
      if (!file || !inside(repoRoot, file)) continue;
      seen.add(file);
      try {
        skipTexts.add(norm(readFileSync(file, "utf8")));
      } catch {
        /* ما ينقرأ */
      }
    }
  }
  const parts: string[] = [];
  const display = (file: string) => {
    const rel = path.relative(root, file).split(path.sep).join("/");
    return rel || path.basename(file);
  };

  const add = (file: string, depth: number, label: string, scopeNote = "") => {
    if (seen.has(file)) return;
    seen.add(file);
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      return;
    }
    if (skipTexts.has(norm(text))) return;
    parts.push(`Contents of ${display(file)} (${label}):${scopeNote}\n\n${text.trim()}`);
    if (depth >= MAX_IMPORT_DEPTH) return;
    for (const ref of importsIn(text)) {
      if (ref.startsWith("~")) continue;
      const target = realFile(path.resolve(path.dirname(file), ref));
      if (target && inside(repoRoot, target)) add(target, depth + 1, label);
    }
  };

  const files = opts.agents && !opts.skipAgents ? [...DIR_FILES, AGENTS_FILE] : DIR_FILES;
  for (const dir of chain(repoRoot, root)) {
    for (const { name, label } of files) {
      const file = realFile(path.join(dir, name));
      if (file && inside(repoRoot, file)) add(file, 0, label);
    }
    for (const rule of ruleFiles(path.join(dir, RULES_DIR))) {
      const file = realFile(rule);
      if (!file || !inside(repoRoot, file)) continue;
      let globs: string[] = [];
      try {
        globs = rulePaths(readFileSync(file, "utf8"));
      } catch {
        continue;
      }
      const note = globs.length ? `\nApplies only when working with files matching: ${globs.join(", ")}` : "";
      add(file, 0, "project rule, checked into the codebase", note);
    }
  }
  if (!parts.length) return null;

  let body = parts.join("\n\n");
  if (body.length > maxChars) {
    body = `${body.slice(0, maxChars)}\n\n[… project instructions truncated at ${maxChars} characters]`;
  }
  return `# Project instructions\n\nThe following project instructions override default behavior. Follow them.\n\n${body}`;
}
