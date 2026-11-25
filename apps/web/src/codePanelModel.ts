import { diffLines } from "diff";
import type { EditFile, SessionInfo } from "@seework/shared";
import type { FeedItem } from "./useServer";

/**
 * منطق «لوحة الكود» في Kecode (بدون React): عرض اللوحة، ربط مسارات التعديلات بنسخة الجلسة،
 * الملفات اللي الوكيل يعدّلها الحين (القفل)، والأسطر اللي عدّلها الوكيل في هذي الجلسة.
 */

// ---------------------------------------------------------------- العرض

export const CODE_WIDTH_KEY = "seework.kecode.codeWidth";
export const CODE_WIDTH = { min: 28, max: 64, initial: 46, step: 2 } as const;

export const clampWidth = (v: number) => Math.min(CODE_WIDTH.max, Math.max(CODE_WIDTH.min, Math.round(v * 10) / 10));

export function loadWidth(raw: string | null): number {
  const v = raw === null ? NaN : Number(raw);
  return Number.isFinite(v) && v > 0 ? clampWidth(v) : CODE_WIDTH.initial;
}

// ---------------------------------------------------------------- المسارات

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
const under = (p: string, base: string) => p.toLowerCase().startsWith(`${base.toLowerCase()}/`);

/** مجلد الجلسة داخل نسختها ("" = جذر النسخة؛ غير كذا الجلسة بدأت من مجلد فرعي في المستودع) */
function cwdPrefix(s: SessionInfo): string {
  const wt = norm(s.workspace.worktreePath ?? "");
  const cwd = norm(s.cwd);
  return wt && under(cwd, wt) ? cwd.slice(wt.length + 1) : "";
}

/** مسار من المحادثة (نسبي لمجلد الجلسة) ← مسار نسبي لجذر النسخة؛ null = برا النسخة */
export function toRootPath(s: SessionInfo, file: string): string | null {
  const p = norm(file).replace(/^(\.\/)+/, "");
  if (/^([A-Za-z]:)?\//.test(p)) {
    const wt = norm(s.workspace.worktreePath ?? "");
    return wt && under(p, wt) ? p.slice(wt.length + 1) : null;
  }
  const prefix = cwdPrefix(s);
  const full = prefix ? `${prefix}/${p}` : p;
  return p && !full.split("/").includes("..") ? full : null;
}

/** مسار نسبي لجذر النسخة ← كما يعرفه الوكيل (نسبي لمجلد الجلسة لو الملف داخله) */
export function toAgentPath(s: SessionInfo, file: string): string {
  const prefix = cwdPrefix(s);
  return prefix && under(file, prefix) ? file.slice(prefix.length + 1) : file;
}

// ---------------------------------------------------------------- تعديلات الوكيل

export interface AgentFiles {
  /** تعديلات نزلت فعلاً لكل ملف، بترتيبها */
  edits: Map<string, EditFile[]>;
  /** ملفات الوكيل يعدّلها الحين (أداة Edit/Write ما خلصت) */
  locked: Set<string>;
  /** عدّاد ما نزل على القرص لكل ملف: يزيد = نعيد قراءته */
  landed: Map<string, number>;
}

const filesOf = (f: EditFile & { more?: EditFile[] }): EditFile[] => [f, ...(f.more ?? [])];

export function agentFiles(s: SessionInfo, feed: readonly FeedItem[], busy: boolean): AgentFiles {
  const out: AgentFiles = { edits: new Map(), locked: new Set(), landed: new Map() };
  const bump = (p: string) => out.landed.set(p, (out.landed.get(p) ?? 0) + 1);
  // أي تعديل قبل آخر نهاية دور خلص أكيد
  let turn = -1;
  feed.forEach((it, i) => it.kind === "turn" && (turn = i));
  feed.forEach((it, i) => {
    if (it.kind === "shell") {
      for (const f of it.files) {
        const p = toRootPath(s, f.path);
        if (!p) continue;
        bump(p);
        if (it.undo?.ok) bump(p);
      }
      return;
    }
    if (it.kind !== "edit" || (it.state !== "pending" && it.state !== "approved")) return;
    // العناصر المعادة من السجل (بدون وقت) موافقتها قديمة؛ الحية تنتظر edit-done
    const inFlight = busy && i > turn && (it.state === "pending" || (!it.done && it.at !== undefined));
    for (const f of filesOf(it.edit)) {
      for (const raw of f.movePath ? [f.filePath, f.movePath] : [f.filePath]) {
        const p = toRootPath(s, raw);
        if (!p) continue;
        if (inFlight) out.locked.add(p);
        else if (it.state === "approved") {
          bump(p);
          if (raw === (f.movePath ?? f.filePath) && f.tool !== "Delete" && f.raw === undefined && !f.truncated) out.edits.set(p, [...(out.edits.get(p) ?? []), f]);
        }
      }
    }
  });
  return out;
}

/** آخر كم تعديل نتتبّع أسطره (الأقدم يُحسب «قبل الوكيل»): سقف لكلفة المقارنة */
const MAX_TRACKED = 30;
const lf = (t: string) => t.replace(/\r\n/g, "\n");

/**
 * أرقام أسطر المحتوى الحالي (1-based) اللي جابتها تعديلات الوكيل. نمشي على التعديلات بالترتيب: السطر المضاف في تعديل
 * يتعلّم ويبقى معلّماً ما دام موجوداً، وأي فرق بين تعديل والثاني (أو بعد آخرهم) مو من الوكيل فما يتعلّم.
 */
export function agentLines(edits: readonly Pick<EditFile, "before" | "after">[], content: string): number[] {
  const list = edits.slice(-MAX_TRACKED);
  if (!list.length) return [];
  let text = lf(list[0].before);
  let flags: boolean[] = text.split("\n").map(() => false);
  const step = (next: string, mark: boolean) => {
    const to = lf(next);
    if (to === text) return;
    const out: boolean[] = [];
    let i = 0;
    for (const part of diffLines(text, to)) {
      const n = part.count ?? 0;
      for (let k = 0; k < n; k++) {
        if (part.added) out.push(mark);
        else if (part.removed) i++;
        else out.push(flags[i++] ?? false);
      }
    }
    text = to;
    flags = out;
  };
  for (const e of list) {
    step(e.before, false);
    step(e.after, true);
  }
  step(content, false);
  return flags.flatMap((on, i) => (on ? [i + 1] : []));
}

// ---------------------------------------------------------------- تعديلات المستخدم

/** ملفات عدّلها المستخدم بنفسه ولسا ما راحت للوكيل؛ told = انكتبت في مربع الكتابة وتنتظر الإرسال */
export interface ManualEdits {
  files: string[];
  told: string[];
}

export const addManual = (m: ManualEdits | undefined, file: string): ManualEdits => ({
  files: [...(m?.files ?? []).filter((f) => f !== file), file],
  told: (m?.told ?? []).filter((f) => f !== file),
});

export const untold = (m: ManualEdits | undefined): string[] => (m ? m.files.filter((f) => !m.told.includes(f)) : []);

export const manualPrompt = (files: readonly string[]) => `عدّلت يدوياً: ${files.join("، ")}. خذ تعديلاتي بالحسبان.`;
