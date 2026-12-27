import type { GithubIssue, ProjectTask, TaskIssue } from "@seework/shared";
import { errorLines, githubRepo, PrError, type GhRunner } from "./pr.js";
import { addTasks, MAX_TASK_DETAIL, readTasks, taskSessions, TasksError } from "./tasks.js";

/**
 * GitHub Issues: عرض المفتوحة في مستودع المشروع وتحويلها لمهام، بأداة gh حقت المستخدم (قراءة بس، ما نغيّر شي في GitHub).
 * نص الـ Issue يكتبه أي أحد لو المستودع عام، فينرسل للوكيل كبيانات (taskPrompt)، وما تبدأ مهمته لحالها.
 */

export const MAX_ISSUES = 50;
const FIELDS = "number,title,labels,author,updatedAt,url";

type Raw = Record<string, unknown>;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

function parse(raw: unknown): (GithubIssue & { url: string }) | null {
  const r = (raw ?? {}) as Raw;
  if (!Number.isInteger(r.number) || (r.number as number) < 1 || typeof r.title !== "string") return null;
  return {
    number: r.number as number,
    title: str(r.title, 300),
    labels: Array.isArray(r.labels) ? r.labels.map((l) => str((l as Raw | null)?.name, 50)).filter(Boolean).slice(0, 6) : [],
    author: str((r.author as Raw | null)?.login, 60),
    updatedAt: str(r.updatedAt, 40),
    url: str(r.url, 300),
  };
}

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new PrError("رد gh على الـ Issues غير مفهوم.");
  }
}

/** الـ Issues المفتوحة، الأحدث أول؛ search بصيغة بحث GitHub */
export async function listIssues(dir: string, search: unknown, gh: GhRunner): Promise<{ repo: string; issues: GithubIssue[] }> {
  const { repo } = await githubRepo(dir, gh);
  const q = typeof search === "string" ? search.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  // --search= بنفس الوسيط: نص يبدأ بـ - ما يصير خياراً
  const r = await gh(["issue", "list", "--repo", repo, "--state", "open", "--limit", String(MAX_ISSUES), "--json", FIELDS, ...(q ? [`--search=${q}`] : [])], { cwd: dir });
  if (r.code !== 0) throw new PrError(`ما قدرت أجيب الـ Issues من ${repo}: ${errorLines(r.stderr)}`);
  const list = json(r.stdout);
  return { repo, issues: (Array.isArray(list) ? list : []).map(parse).filter((x) => x !== null).map(({ url: _, ...x }) => x) };
}

const same = (t: ProjectTask, repo: string, number: number) => t.issue?.number === number && t.issue.repo.toLowerCase() === repo.toLowerCase();

/** يضيف الـ Issues المختارة للوحة؛ الموجود فيها من قبل ما يتكرر */
export async function addIssues(scope: string, dir: string, numbers: unknown, gh: GhRunner): Promise<{ tasks: ProjectTask[]; added: number }> {
  const wanted = Array.isArray(numbers) ? [...new Set(numbers.filter((n): n is number => Number.isInteger(n) && n > 0))].slice(0, MAX_ISSUES) : [];
  if (!wanted.length) throw new TasksError("اختر Issue واحد على الأقل.");
  const { repo } = await githubRepo(dir, gh);
  const missing = wanted.filter((n) => !readTasks(scope).some((t) => same(t, repo, n)));
  const items: { title: string; detail: string }[] = [];
  const issues: TaskIssue[] = [];
  for (let i = 0; i < missing.length; i += 5) {
    const got = await Promise.all(missing.slice(i, i + 5).map((n) => gh(["issue", "view", String(n), "--repo", repo, "--json", `${FIELDS},body`], { cwd: dir })));
    for (const r of got) {
      if (r.code !== 0) throw new PrError(`ما قدرت أجيب الـ Issues من ${repo}: ${errorLines(r.stderr)}`);
      const raw = json(r.stdout);
      const it = parse(raw);
      if (!it) throw new PrError("رد gh على الـ Issues غير مفهوم.");
      items.push({ title: it.title, detail: str((raw as Raw).body, MAX_TASK_DETAIL * 2) });
      issues.push({ repo, number: it.number, url: /^https:\/\/[^\s"<>]+$/.test(it.url) ? it.url : `https://github.com/${repo}/issues/${it.number}`, ...(it.author ? { author: it.author } : {}) });
    }
  }
  // انضاف واحد منها من نافذة ثانية وإحنا نجيبها
  const now = readTasks(scope);
  const keep = issues.map((x) => !now.some((t) => same(t, repo, x.number)));
  const fresh = items.filter((_, i) => keep[i]);
  if (!fresh.length) return { tasks: now, added: 0 };
  return { tasks: addTasks(scope, dir, fresh, undefined, undefined, issues.filter((_, i) => keep[i])), added: fresh.length };
}

/** سطر يقفل الـ Issue لما يندمج الطلب، لو الجلسة بدأت من مهمتها ونفس المستودع */
export function closesLine(scope: string, sessionId: string, repo: string): string {
  const t = readTasks(scope).find((x) => x.issue?.repo.toLowerCase() === repo.toLowerCase() && taskSessions(x).includes(sessionId));
  return t ? `Closes #${t.issue!.number}` : "";
}
