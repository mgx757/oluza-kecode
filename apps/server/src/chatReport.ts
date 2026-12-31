import path from "node:path";
import { ENGINES, SHELL_TOOLS, type ChangedFile, type HistoryEvent, type ReportKind, type ReportLang } from "@seework/shared";
import { redactSecrets } from "./log.js";
import type { Session } from "./session.js";
import { workedMs } from "./sessionLimit.js";

/**
 * تقرير المحادثة (Markdown) من سجلها، بدون محرّك: «ملخص» = المطلوب والنتيجة والملفات والأوامر والفحوص،
 * و«كامل» يضيف كل الرسائل والردود. التفكير ومخرجات الأدوات ما تدخل، والأسرار تنمسح.
 */

export interface FileChange {
  path: string;
  action: "created" | "edited" | "deleted";
}

const actionOf = (f: ChangedFile): FileChange["action"] => (f.status === "added" ? "created" : f.status === "deleted" ? "deleted" : "edited");

/**
 * الملفات اللي تغيّرت فعلاً: تعديلات انقبلت، وأوامر غيّرت ملفات وما انرجعت. آخر حالة لكل ملف.
 * copy = فرق النسخة المستقلة من git: أدق من السجل، ويمسك اللي ما مر عليه
 */
export function changedFiles(events: readonly HistoryEvent[], cwd: string, copy: readonly ChangedFile[] = []): FileChange[] {
  const approved = new Set<string>();
  const undone = new Set<string>();
  for (const e of events) {
    if (e.type === "approval-resolved" && e.approved) approved.add(e.id);
    else if (e.type === "shell-undone" && e.ok) undone.add(e.id);
  }
  const files = new Map<string, FileChange>();
  const add = (file: string, action: FileChange["action"]) => {
    const rel = path.isAbsolute(file) ? path.relative(cwd, file) : file;
    const shown = (rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : file).replace(/\\/g, "/");
    const before = files.get(shown)?.action;
    // ملف انشأه الوكيل ثم عدّله يبقى جديد، ولو حذفه كأنه ما صار
    if (before === "created" && action === "deleted") files.delete(shown);
    else files.set(shown, { path: shown, action: before === "created" ? "created" : action });
  };
  for (const e of events) {
    if (e.type === "edit-request" && approved.has(e.edit.id)) {
      for (const f of [e.edit, ...(e.edit.more ?? [])]) {
        add(f.filePath, f.tool === "Delete" || f.movePath ? "deleted" : f.tool === "Write" && !f.before ? "created" : "edited");
        if (f.movePath) add(f.movePath, "created");
      }
    } else if (e.type === "shell-changes" && !undone.has(e.id)) {
      for (const f of e.files) add(f.path, actionOf(f));
    }
  }
  for (const f of copy) {
    const shown = f.path.replace(/\\/g, "/");
    files.set(shown, { path: shown, action: actionOf(f) });
  }
  return [...files.values()].sort((a, b) => a.path.localeCompare(b.path));
}

interface CommandRun {
  command: string;
  ok: boolean | null;
  code?: number;
}

function commandRuns(events: readonly HistoryEvent[]): CommandRun[] {
  const approved = new Set<string>();
  const exits = new Map<string, Extract<HistoryEvent, { type: "command-exit" }>>();
  for (const e of events) {
    if (e.type === "approval-resolved" && e.approved) approved.add(e.id);
    else if (e.type === "command-exit") exits.set(e.id, e);
  }
  const out: CommandRun[] = [];
  for (const e of events) {
    if (e.type !== "tool-request" || !approved.has(e.request.id) || !(SHELL_TOOLS as readonly string[]).includes(e.request.tool)) continue;
    const command = e.request.input.command;
    if (typeof command !== "string") continue;
    const exit = exits.get(e.request.id);
    out.push({
      command: command.replace(/\s+/g, " ").trim(),
      ok: !exit ? null : !exit.failed && (exit.exitCode ?? 0) === 0,
      ...(exit?.exitCode !== undefined ? { code: exit.exitCode } : {}),
    });
  }
  return out;
}

/** عناوين الرد تنزل تحت عناوين التقرير، بدون لمس الكود */
export function demoteHeadings(text: string, by: number): string {
  let fence: string | null = null;
  return text.split(/\r?\n/).map((line) => {
    const mark = line.match(/^\s{0,3}(`{3,}|~{3,})/)?.[1];
    if (mark) {
      if (!fence) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length) fence = null;
      return line;
    }
    if (fence) return line;
    return line.replace(/^(#{1,6})(?=\s)/, (h) => "#".repeat(Math.min(6, h.length + by)));
  }).join("\n");
}

/** سياج كود مفتوح (رد انقطع) ما يبلع باقي التقرير */
function closed(text: string): string {
  let fence: string | null = null;
  for (const line of text.split("\n")) {
    const mark = line.match(/^\s{0,3}(`{3,}|~{3,})/)?.[1];
    if (!mark) continue;
    if (!fence) fence = mark;
    else if (mark[0] === fence[0] && mark.length >= fence.length) fence = null;
  }
  return fence ? `${text}\n${fence}` : text;
}

const quote = (text: string) => text.trim().split(/\r?\n/).map((l) => (l ? `> ${l}` : ">")).join("\n");
/** اسم أو أمر داخل كود سطري، حتى لو فيه ` */
const code = (text: string) => {
  const ticks = "`".repeat(Math.max(0, ...(text.match(/`+/g) ?? []).map((m) => m.length)) + 1);
  return ticks.length > 1 ? `${ticks} ${text} ${ticks}` : `\`${text}\``;
};
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

const pad = (n: number) => String(n).padStart(2, "0");
const when = (at: number) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const MAX_LIST = 100;

export interface ChatReport {
  title: string;
  /** اسم ملف مقترح بدون امتداد */
  name: string;
  markdown: string;
}

export function chatReport(s: Session, kind: ReportKind, lang: ReportLang, copy: readonly ChangedFile[] = []): ChatReport {
  const t = (ar: string, en: string) => (lang === "en" ? en : ar);
  // التاريخ والمبلغ ما ينقلبون وسط السطر العربي
  const ltr = (text: string) => t(`\u2066${text}\u2069`, text);
  const events = s.store?.readEvents(s.id) ?? [];
  const users = events.filter((e): e is Extract<HistoryEvent, { type: "user-text" }> => e.type === "user-text");
  const replies = events.filter((e): e is Extract<HistoryEvent, { type: "assistant-text" }> => e.type === "assistant-text" && !e.sub && !!e.text.trim());
  const title = cut(redactSecrets(users[0]?.text.trim().split(/\r?\n/)[0]?.trim() ?? ""), 90) || t("محادثة", "Chat");
  const project = s.workspace.scratch ? null : (s.workspace.originalDir || s.cwd).split(/[\\/]/).filter(Boolean).pop() ?? null;
  const minutes = Math.round(workedMs(s) / 60_000);
  const cost = s.usage.costUsd;

  const facts: [string, string][] = [];
  if (project) facts.push([t("المشروع", "Project"), project]);
  facts.push([t("المحرّك", "Engine"), `${ENGINES.find((e) => e.id === s.engine)?.label ?? s.engine}${s.currentModel ? ` (${s.currentModel})` : ""}`]);
  facts.push([t("الفترة", "Period"), ltr(`${when(s.createdAt)} – ${when(s.lastActivity)}`)]);
  if (minutes >= 1) facts.push([t("مدة العمل", "Working time"), t(`${minutes} دقيقة`, `${minutes} min`)]);
  if (cost) facts.push([t("التكلفة", "Cost"), ltr(`$${cost.toFixed(2)}`)]);
  if (s.workspace.branch) facts.push([t("الفرع", "Branch"), code(s.workspace.branch)]);
  if (s.workspace.pr) facts.push([t("طلب الدمج", "Pull request"), `[${s.workspace.pr.url}](${s.workspace.pr.url})`]);

  const out: string[] = [`# ${title}`, facts.map(([k, v]) => `- **${k}:** ${v}`).join("\n")];

  if (users.length && kind === "summary") {
    const asked = users.filter((u) => !u.from).map((u) => cut(u.text.trim().replace(/\s+/g, " "), 300));
    if (asked.length) out.push(`## ${t("المطلوب", "What was asked")}`, asked.map((a, i) => `${i + 1}. ${a}`).join("\n"));
  }
  const result = replies.at(-1);
  if (result && kind === "summary") out.push(`## ${t("النتيجة", "Result")}`, closed(demoteHeadings(result.text.trim(), 2)));

  const files = changedFiles(events, s.cwd, copy);
  if (files.length) {
    const names = { created: t("جديد", "new"), edited: t("معدّل", "edited"), deleted: t("محذوف", "deleted") };
    out.push(`## ${t("الملفات", "Files")} (${files.length})`, [
      ...files.slice(0, MAX_LIST).map((f) => `- ${code(f.path)} — ${names[f.action]}`),
      ...(files.length > MAX_LIST ? [`- ${t(`و${files.length - MAX_LIST} غيرها`, `and ${files.length - MAX_LIST} more`)}`] : []),
    ].join("\n"));
  }

  const checks = events.filter((e): e is Extract<HistoryEvent, { type: "checks-result" }> => e.type === "checks-result").at(-1);
  if (checks) {
    out.push(`## ${t("آخر فحوص", "Latest checks")}`, checks.results.map((r) => `- ${code(r.command)} — ${r.ok ? t("نجح", "passed") : t("فشل", "failed")}`).join("\n"));
  }

  const commands = commandRuns(events);
  if (commands.length) {
    const state = (c: CommandRun) => (c.ok === null ? t("النتيجة غير معروفة", "result unknown") : c.ok ? t("نجح", "ok") : c.code !== undefined ? t(`فشل (${c.code})`, `failed (${c.code})`) : t("فشل", "failed"));
    const shown = commands.slice(-MAX_LIST);
    out.push(`## ${t("الأوامر", "Commands")} (${commands.length})`, [
      ...(commands.length > shown.length ? [`- ${t(`آخر ${shown.length} أمر`, `The latest ${shown.length}`)}`] : []),
      ...shown.map((c) => `- ${code(cut(c.command, 300))} — ${state(c)}`),
    ].join("\n"));
  }

  if (kind === "full") {
    out.push(`## ${t("المحادثة", "Conversation")}`);
    for (const e of events) {
      if (e.type === "user-text") {
        const who = e.from ? t(`وكيل محادثة «${e.from.title}»`, `Agent of chat “${e.from.title}”`) : t("أنت", "You");
        const names = e.files?.length ? `\n\n${t("المرفقات", "Attachments")}: ${e.files.map((f) => code(f.name)).join(t("، ", ", "))}` : "";
        out.push(`### ${who}`, `${quote(e.text)}${names}`);
      } else if (e.type === "assistant-text" && !e.sub && e.text.trim()) {
        out.push(`### ${t("الوكيل", "Agent")}`, closed(demoteHeadings(e.text.trim(), 3)));
      }
    }
  }
  if (!users.length) out.push(t("لا توجد رسائل في هذه المحادثة حتى الآن.", "There are no messages in this chat yet."));

  const slug = title.replace(/[\\/:*?"<>|\u0000-\u001f`#.]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 50).trim() || "seework";
  return { title, name: `${slug} ${when(s.lastActivity).slice(0, 10)}`, markdown: `${redactSecrets(out.join("\n\n"))}\n` };
}
