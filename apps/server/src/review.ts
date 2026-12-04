import path from "node:path";
import { createTwoFilesPatch } from "diff";
import type { ChangedFile, HistoryEvent, ReviewScope } from "@kecode/shared";
import type { ScopedLogger } from "./log.js";
import type { ApprovalDecision, ApprovalRequest, EngineAdapter, EngineHost } from "./engines/types.js";

/**
 * «راجع بمحرّك ثاني»: محرّك غير محرّك الجلسة يقرأ تغييراتها (diff) ويكتب ملاحظاته، بوضع التخطيط (قراءة فقط):
 * أي أداة تكتب أو تشغّل أوامر تنرفض تلقائياً، والقراءة (Read وGlob وGrep) مسموحة داخل مجلد الجلسة بس.
 * المراجع جلسة محرّك مؤقتة تنقفل بعد الرد، وما تنحفظ ولا تستأنف. النتيجة بطاقة في سجل الجلسة الأصلية.
 */

/** حد نص الـ diff في رسالة المراجعة؛ الملفات اللي بعده تنذكر بأسمائها بس */
export const MAX_REVIEW_DIFF_CHARS = 60_000;
export const REVIEW_TIMEOUT_MS = 10 * 60_000;
export const REVIEW_READ_ONLY = "Kecode review is read-only: only reading files inside the session folder is allowed.";

const READ_TOOLS = new Set(["Read", "Glob", "Grep"]);

export interface ReviewFile {
  path: string;
  before: string;
  after: string;
  status: "added" | "modified" | "deleted";
  /** المحتوى مو كامل (ملف كبير انحفظ بدون محتواه، أو ثنائي): نذكر الملف بدون diff */
  partial?: boolean;
}

/**
 * التغييرات من سجل الجلسة: التعديلات اللي وافق عليها المستخدم وملفات أوامر shell.
 * turn = آخر دور فقط (من آخر رسالة مستخدم فيها تغييرات)، session = كل الجلسة.
 * لكل ملف: المحتوى قبل أول تغيير وبعد آخر تغيير.
 */
export function changesFromHistory(events: readonly HistoryEvent[], scope: ReviewScope): ReviewFile[] {
  let list = events;
  if (scope === "turn") {
    // آخر دور فيه تغييرات (الدور الأخير ممكن يكون سؤال بلا تعديل)
    const starts = events.flatMap((e, i) => (e.type === "user-text" ? [i] : []));
    for (let k = starts.length - 1; k >= 0; k--) {
      const slice = events.slice(starts[k], k + 1 < starts.length ? starts[k + 1] : events.length);
      if (changesFromHistory(slice, "session").length) {
        list = slice;
        break;
      }
      list = [];
    }
  }
  const approved = new Set(list.flatMap((e) => (e.type === "approval-resolved" && e.approved ? [e.id] : [])));
  const files = new Map<string, ReviewFile>();
  const touch = (p: string, before: string, after: string, partial: boolean, status?: ReviewFile["status"]) => {
    const prev = files.get(p);
    const first = prev ? prev.before : before;
    const st: ReviewFile["status"] = status === "deleted" ? "deleted" : prev ? (prev.status === "added" ? "added" : "modified") : (status ?? (before ? "modified" : "added"));
    files.set(p, { path: p, before: first, after, status: st, ...(partial || prev?.partial ? { partial: true } : {}) });
  };
  for (const e of list) {
    if (e.type === "edit-request" && approved.has(e.edit.id)) {
      for (const f of [e.edit, ...(e.edit.more ?? [])]) {
        const partial = !!(f as { truncated?: unknown }).truncated;
        if (f.tool === "Delete") touch(f.filePath, f.before, "", partial, "deleted");
        else touch(f.movePath ?? f.filePath, f.before, f.after, partial, f.before ? "modified" : "added");
      }
    }
    if (e.type === "shell-changes") for (const f of e.files) touch(f.path, f.before, f.after, !!(f.binary || f.truncated), f.status);
  }
  return [...files.values()];
}

/** من لوحة التغييرات (worktree: كل ما تغيّر في النسخة مقارنة بنقطة البداية) */
export function changesFromWorkspace(files: readonly ChangedFile[]): ReviewFile[] {
  return files.map((f) => ({ path: f.path, before: f.before, after: f.after, status: f.status, ...(f.binary || f.truncated ? { partial: true } : {}) }));
}

/** diff موحّد لكل الملفات ضمن الحد؛ الملفات اللي بعد الحد أو بدون محتوى تنذكر بأسمائها */
export function buildDiff(files: readonly ReviewFile[], max = MAX_REVIEW_DIFF_CHARS): { diff: string; omitted: string[] } {
  let diff = "";
  const omitted: string[] = [];
  for (const f of files) {
    if (f.partial) {
      omitted.push(`${f.path} (${f.status}; content not available: binary or too large)`);
      continue;
    }
    const patch = createTwoFilesPatch(f.status === "added" ? "/dev/null" : `a/${f.path}`, f.status === "deleted" ? "/dev/null" : `b/${f.path}`, f.before, f.after, "", "", { context: 3 });
    if (diff.length + patch.length > max) {
      omitted.push(`${f.path} (${f.status}; left out to keep the review short — read it yourself if needed)`);
      continue;
    }
    diff += patch;
  }
  return { diff, omitted };
}

/** رسالة المراجعة للمحرّك المراجِع (بالإنجليزي للنموذج، والرد بلغة الواجهة) */
export function reviewPrompt(opts: { diff: string; omitted: string[]; scope: ReviewScope; goal?: string; author: string; lang: "ar" | "en" }): string {
  const lines = [
    `You are reviewing code changes made by another coding agent (${opts.author}) in this folder. You are a reviewer only: do not edit files, do not run commands, and do not write a plan. You may read files in this folder for context.`,
    "",
    `Scope: ${opts.scope === "turn" ? "the changes from the agent's latest turn" : "all changes in this session"}.`,
    ...(opts.goal ? [`The user's request to the agent: ${opts.goal}`] : []),
    "",
    "Report real problems, most severe first: bugs and wrong behavior, security issues, missing error handling, broken edge cases, missing or weak tests, and mismatches with the request. For each finding give the file and line, what is wrong, and a concrete fix. Skip style nits. If you find nothing significant, say so plainly in one line.",
    `Write the review in ${opts.lang === "ar" ? "Arabic" : "English"}, short and direct.`,
    "",
    "```diff",
    opts.diff.trimEnd(),
    "```",
  ];
  if (opts.omitted.length) lines.push("", "Files changed but not shown above:", ...opts.omitted.map((o) => `- ${o}`));
  return lines.join("\n");
}

/** أداة قراءة داخل المجلد؟ (المسار اللي تطلبه داخل cwd) */
function readInside(req: ApprovalRequest, cwd: string): boolean {
  if (req.kind !== "tool" || !READ_TOOLS.has(req.tool)) return false;
  const raw = req.input.file_path ?? req.input.path;
  if (raw === undefined || raw === null || raw === "") return req.tool !== "Read";
  if (typeof raw !== "string") return false;
  const rel = path.relative(path.resolve(cwd), path.resolve(cwd, raw));
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

export class ReviewCancelled extends Error {}

/**
 * يشغّل المراجعة على محوّل جديد: start بوضع التخطيط، رسالة وحدة، ونجمع الرد لين ينتهي الدور. يقفل المحوّل دائماً.
 * signal = إلغاء من المستخدم.
 */
export async function runReview(adapter: EngineAdapter, opts: { cwd: string; uploadsDir: string; prompt: string; log: ScopedLogger; signal: AbortSignal; timeoutMs?: number; model?: string }): Promise<string> {
  let text = "";
  let settle!: { resolve: (s: string) => void; reject: (e: Error) => void };
  const done = new Promise<string>((resolve, reject) => (settle = { resolve, reject }));
  // الرفض ممكن يجي قبل ما ننتظر done (إلغاء أثناء send): نعلّمه معالَجاً
  done.catch(() => {});
  const host: EngineHost = {
    onText: (t) => {
      text += (text && !text.endsWith("\n") ? "\n\n" : "") + t;
    },
    onToolUse: () => {},
    requestApproval: async (req): Promise<ApprovalDecision> => {
      if (readInside(req, opts.cwd) && req.kind === "tool") return { approved: true, input: req.input };
      opts.log.info("رفضت المراجعة أداة (قراءة فقط)", { data: { tool: req.kind === "tool" ? req.tool : "edit" } });
      return { approved: false, reason: REVIEW_READ_ONLY };
    },
    onToolDone: () => {},
    onTurnDone: (r) => {
      if (r.isError) settle.reject(new Error(r.errorMessage ?? "انتهى دور المراجعة بخطأ."));
      else settle.resolve((text.trim() || r.plan?.trim() || "").trim());
    },
    onError: (message) => settle.reject(new Error(message)),
    onEnded: () => settle.reject(new Error("توقف محرّك المراجعة قبل ما يرد.")),
    onEngineSessionId: () => {},
    onResumeFailed: () => {},
  };
  const timer = setTimeout(() => settle.reject(new Error("تجاوزت المراجعة المهلة (10 دقائق) فأوقفتها.")), opts.timeoutMs ?? REVIEW_TIMEOUT_MS);
  const onAbort = () => settle.reject(new ReviewCancelled("أُلغيت المراجعة."));
  if (opts.signal.aborted) onAbort();
  opts.signal.addEventListener("abort", onAbort);
  try {
    adapter.start({ cwd: opts.cwd, uploadsDir: opts.uploadsDir, log: opts.log, planMode: true, ...(opts.model ? { model: opts.model } : {}) }, host);
    await adapter.send(opts.prompt, []);
    return await done;
  } finally {
    clearTimeout(timer);
    opts.signal.removeEventListener("abort", onAbort);
    await Promise.resolve(adapter.close()).catch(() => {});
  }
}
