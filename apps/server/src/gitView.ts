import { GIT_PAGE, MAX_GIT_FILES, type ChangedFile, type GitCommitRow, type GitOverview, type GitPull } from "@seework/shared";
import { assertSha, git, gitText } from "./git.js";
import { errorLines, githubRepo, githubRepoOf, PrError, type GhRunner } from "./pr.js";
import { parsePrStatus } from "./prWatch.js";
import { describeChanges, diffTrees, locateRepo, takeSnapshot, type RepoLocation } from "./snapshot.js";

/**
 * تبويب Git في صفحة المشروع. كله قراءة من مجلد المشروع: ما فيه commit ولا push ولا تبديل فرع.
 * الاستثناء الوحيد git fetch لما يضغط المستخدم «حدّث»: يغيّر مراجع الفروع البعيدة بس، مو ملفاته ولا فروعه.
 */

export class GitViewError extends Error {}

const READ_MS = 30_000;
const FETCH_MS = 60_000;
const SNAPSHOT_MS = 60_000;
const MAX_SKIP = 100_000;

async function repoAt(dir: string): Promise<RepoLocation> {
  const loc = await locateRepo(dir);
  if (!loc) throw new GitViewError("المجلد مو مستودع git.");
  // الفرع والسجل للمستودع كله، فالتغييرات كذلك حتى لو المشروع مجلد داخله
  return { top: loc.top, prefix: "" };
}

const STATUS: Record<string, ChangedFile["status"]> = { A: "added", D: "deleted" };

/** git status --porcelain=v2 --branch -z --no-renames */
export function parseStatus(out: string): Pick<GitOverview, "branch" | "upstream" | "ahead" | "behind" | "files" | "fileCount"> & { empty: boolean } {
  const r = { branch: null as string | null, files: [] as GitOverview["files"], fileCount: 0, empty: false } as ReturnType<typeof parseStatus>;
  for (const l of out.split("\0")) {
    let m: RegExpExecArray | null;
    if (l === "# branch.oid (initial)") r.empty = true;
    else if ((m = /^# branch\.head (.+)$/.exec(l))) r.branch = m[1] === "(detached)" ? null : m[1]!;
    else if ((m = /^# branch\.upstream (.+)$/.exec(l))) r.upstream = m[1]!;
    else if ((m = /^# branch\.ab \+(\d+) -(\d+)$/.exec(l))) Object.assign(r, { ahead: Number(m[1]), behind: Number(m[2]) });
    else {
      // 1 XY sub mH mI mW hH hI path  ·  u XY sub m1 m2 m3 mW h1 h2 h3 path (تعارض)  ·  ? path
      m = /^(?:1 (..)(?: \S+){6}|u (..)(?: \S+){8}|(\?)) (.+)$/s.exec(l);
      if (!m) continue;
      r.fileCount++;
      const xy = m[1] ?? "";
      // حالة الملف في المجلد نفسه، ولو ما تغيّر هناك فحالته المجهّزة
      const code = xy[1] === "." ? xy[0]! : xy[0] === "A" && xy[1] !== "D" ? "A" : xy[1]!;
      if (r.files.length < MAX_GIT_FILES) r.files.push({ path: m[4]!, status: m[3] ? "added" : STATUS[code] ?? "modified" });
    }
  }
  return r;
}

const FIELD = "\x1f";

export function parseLog(out: string): GitCommitRow[] {
  return out.split("\0").filter(Boolean).map((l) => {
    const [sha = "", at = "", author = "", refs = "", subject = ""] = l.split(FIELD);
    const names = refs.split(", ").map((x) => x.replace(/^HEAD -> /, "")).filter((x) => x && x !== "HEAD" && !x.endsWith("/HEAD"));
    return { sha: assertSha(sha), subject: subject.slice(0, 300), author: author.slice(0, 80), at: Number(at) * 1000 || 0, ...(names.length ? { refs: names.slice(0, 6) } : {}) };
  });
}

export async function gitOverview(dir: string, opts: { skip?: unknown; fetch?: boolean } = {}): Promise<GitOverview & { fetchError?: string }> {
  const { top } = await repoAt(dir);
  const read = (args: string[]) => git(args, { cwd: top, offline: true, hooks: false, timeoutMs: READ_MS });
  const remotes = (await gitText(["remote"], { cwd: top, offline: true, timeoutMs: READ_MS })).split(/\r?\n/).filter(Boolean);
  let fetchError: string | undefined;
  if (opts.fetch && remotes.length) {
    try {
      await git(["fetch", "--quiet", "--no-recurse-submodules"], { cwd: top, hooks: false, timeoutMs: FETCH_MS });
    } catch (err) {
      fetchError = errorLines((err as Error).message);
    }
  }
  const { empty, ...status } = parseStatus((await read(["status", "--porcelain=v2", "--branch", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=dirty"])).stdout.toString("utf8"));
  const skip = typeof opts.skip === "number" && Number.isInteger(opts.skip) && opts.skip > 0 ? Math.min(opts.skip, MAX_SKIP) : 0;
  // showSignature من إعداد المستخدم يشغّل gpg لكل سطر
  const commits = empty ? [] : parseLog((await read(["-c", "log.showSignature=false", "log", "-z", `--format=%H${FIELD}%at${FIELD}%an${FIELD}%D${FIELD}%s`, `--max-count=${GIT_PAGE + 1}`, `--skip=${skip}`, "HEAD"])).stdout.toString("utf8"));
  const more = commits.length > GIT_PAGE;
  commits.length = Math.min(commits.length, GIT_PAGE);
  if (remotes.length && commits.length) {
    const local = new Set((await read(["rev-list", `--max-count=${skip + GIT_PAGE}`, "HEAD", "--not", "--remotes"])).stdout.toString("utf8").split(/\r?\n/));
    for (const c of commits) if (local.has(c.sha)) c.unpushed = true;
  }
  const origin = remotes.includes("origin") ? githubRepoOf((await read(["remote", "get-url", "origin"])).stdout.toString("utf8")) : null;
  return { ...status, commits, more, ...(origin ? { repo: origin } : {}), ...(fetchError ? { fetchError } : {}) };
}

/** محتوى التغييرات: commit واحد (مقارنة بأبوه الأول)، أو اللي ما انحفظ في المجلد */
export async function gitFiles(dir: string, commit?: unknown): Promise<ChangedFile[]> {
  const loc = await repoAt(dir);
  const read = (args: string[], input?: string) => gitText(args, { cwd: loc.top, offline: true, timeoutMs: READ_MS, ...(input !== undefined ? { input } : {}) });
  const emptyTree = async () => assertSha(await read(["hash-object", "-t", "tree", "--stdin"], ""));
  if (commit === undefined) {
    const head = await git(["rev-parse", "-q", "--verify", "HEAD^{tree}"], { cwd: loc.top, allowFail: true, offline: true, timeoutMs: READ_MS });
    const before = head.code === 0 ? assertSha(head.stdout.toString("utf8").trim()) : await emptyTree();
    return describeChanges(loc, await diffTrees(loc, before, await takeSnapshot(loc.top, SNAPSHOT_MS)));
  }
  const sha = assertSha(String(commit));
  const parents = (await read(["-c", "log.showSignature=false", "log", "-1", "--format=%P", sha])).split(" ").filter(Boolean);
  return describeChanges(loc, await diffTrees(loc, parents[0] ? `${assertSha(parents[0])}^{tree}` : await emptyTree(), `${sha}^{tree}`));
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const REVIEW: Record<string, GitPull["review"]> = { APPROVED: "approved", CHANGES_REQUESTED: "changes", REVIEW_REQUIRED: "waiting" };

function parsePull(raw: unknown): GitPull | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  const url = str(r.url, 300);
  if (!Number.isInteger(r.number) || typeof r.title !== "string" || !/^https:\/\/[^\s"<>]+$/.test(url)) return null;
  let st;
  try {
    st = parsePrStatus(JSON.stringify(r));
  } catch {
    return null;
  }
  const checks = st.failed ? "failed" : st.pending ? "pending" : st.passed ? "passed" : undefined;
  const review = st.state === "open" ? REVIEW[str(r.reviewDecision, 40)] : undefined;
  return {
    number: r.number as number, title: str(r.title, 300), url, author: str((r.author as Record<string, unknown> | null)?.login, 60), head: str(r.headRefName, 250), base: str(r.baseRefName, 250),
    state: st.state === "open" && r.isDraft === true ? "draft" : st.state, updatedAt: str(r.updatedAt, 40),
    ...(checks ? { checks } : {}), ...(review ? { review } : {}), ...(st.conflicts ? { conflicts: true as const } : {}),
  };
}

/** طلبات الدمج في مستودع المشروع بأداة gh حقت المستخدم، الأحدث أول */
export async function gitPulls(dir: string, all: boolean, gh: GhRunner): Promise<{ pulls: GitPull[] }> {
  const ask = (repo?: string) => gh(["pr", "list", ...(repo ? ["--repo", repo] : []), "--state", all ? "all" : "open", "--limit", String(GIT_PAGE), "--json", "number,title,url,author,headRefName,baseRefName,state,isDraft,updatedAt,reviewDecision,mergeable,statusCheckRollup"], { cwd: dir });
  let r = await ask();
  if (r.code !== 0) {
    // نسأل عن gh والدخول والمستودع بعد الفشل بس: ثلاث طلبات تأخّر كل فتحة للتبويب
    const { repo } = await githubRepo(dir, gh);
    r = await ask(repo);
    if (r.code !== 0) throw new PrError(`ما قدرت أجيب طلبات الدمج من ${repo}: ${errorLines(r.stderr)}`);
  }
  let list: unknown;
  try {
    list = JSON.parse(r.stdout);
  } catch {
    throw new PrError("رد gh على طلبات الدمج غير مفهوم.");
  }
  return { pulls: (Array.isArray(list) ? list : []).map(parsePull).filter((x) => x !== null) };
}
