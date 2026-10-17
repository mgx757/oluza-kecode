import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

/** ملفات تعليمات المشروع اللي يقرأها Claude Code من جذر المجلد */
const ROOT_FILES = ["CLAUDE.md", path.join(".claude", "CLAUDE.md")];
/** نفس حد Claude Code لعمق الاستيراد بـ @ */
const MAX_IMPORT_DEPTH = 5;
/** حد أعلى لحجم التعليمات المضافة لتعليمات النظام (بالأحرف) */
export const MAX_INSTRUCTIONS_CHARS = 40_000;

/** `@path` في بداية سطر أو بعد مسافة، خارج كتل الكود */
const IMPORT_RE = /(?:^|\s)@((?:\.{1,2}[\\/]|[\\/])?[^\s@`'"()<>]+)/g;

function inside(root: string, p: string) {
  const rel = path.relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function realFile(p: string): string | null {
  try {
    const real = realpathSync(p);
    return statSync(real).isFile() ? real : null;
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

/**
 * يقرأ CLAUDE.md حق المشروع (والملفات اللي يستوردها بـ @) كنص يضاف لتعليمات النظام.
 * نحتاجه لأن settingSources بدون "project" ما يحمّل CLAUDE.md، و"project" يحمّل معه
 * .claude/settings.json (قواعد allow وhooks) اللي تتجاوز بطاقات الموافقة.
 * الاستيراد محصور داخل مجلد الجلسة: مستودع غريب ما يقدر يسحب ملفات من خارجه (مثل ~/.ssh) إلى المحادثة.
 */
export function loadProjectInstructions(cwd: string, maxChars = MAX_INSTRUCTIONS_CHARS): string | null {
  let root: string;
  try {
    root = realpathSync(cwd);
  } catch {
    return null;
  }
  const seen = new Set<string>();
  const parts: string[] = [];

  const add = (file: string, depth: number) => {
    if (seen.has(file)) return;
    seen.add(file);
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      return;
    }
    const rel = path.relative(root, file).split(path.sep).join("/");
    parts.push(`Contents of ${rel} (project instructions, checked into the codebase):\n\n${text.trim()}`);
    if (depth >= MAX_IMPORT_DEPTH) return;
    for (const ref of importsIn(text)) {
      if (ref.startsWith("~")) continue;
      const target = realFile(path.resolve(path.dirname(file), ref));
      if (target && inside(root, target)) add(target, depth + 1);
    }
  };

  for (const name of ROOT_FILES) {
    const file = realFile(path.join(root, name));
    if (file && inside(root, file)) add(file, 0);
  }
  if (!parts.length) return null;

  let body = parts.join("\n\n");
  if (body.length > maxChars) {
    body = `${body.slice(0, maxChars)}\n\n[… project instructions truncated at ${maxChars} characters]`;
  }
  return `# Project instructions\n\nThe following project instructions override default behavior. Follow them.\n\n${body}`;
}
