import { MAX_DEPLOY_NOTE, type DeployApproval, type Deployment, type DeployView } from "@seework/shared";
import { errorLines, PrError, type GhRunner } from "./pr.js";

/**
 * النشر على GitHub: آخر العمليات لكل بيئة، والتشغيلات اللي تنتظر موافقة (Environments المحمية).
 * القرار من واجهة هذا الجهاز بس: ما فيه أداة للوكيل، وأمره local-only. وقبل الإرسال نقرأ المنتظر من جديد،
 * فما ينرسل قرار إلا على التشغيل والبيئة والـ commit اللي شافها المستخدم.
 */
const LIST = 20;
const WAITING = 5;
const QUERY = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){deployments(first:${LIST},orderBy:{field:CREATED_AT,direction:DESC}){nodes{databaseId environment state createdAt commitOid ref{name} creator{login} latestStatus{state environmentUrl logUrl}}}}}`;

type Raw = Record<string, unknown>;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const obj = (v: unknown): Raw => (v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : {});
const arr = (v: unknown): Raw[] => (Array.isArray(v) ? v.map(obj) : []);
const SHA = /^[0-9a-f]{40,64}$/;
const github = (v: unknown) => (/^https:\/\/github\.com\/[^\s"<>]+$/.test(String(v)) ? String(v) : undefined);
/** الموقع المنشور يجي من سكربت النشر: http وhttps بس */
const site = (v: unknown) => (typeof v === "string" && v.length <= 500 && /^https?:\/\/[^\s"<>]+$/i.test(v) ? v : undefined);

async function json(gh: GhRunner, cwd: string, args: readonly string[], what: string, input?: string): Promise<unknown> {
  const r = await gh(["api", ...args], { cwd, ...(input !== undefined ? { input } : {}) });
  if (r.code !== 0) throw new PrError(`تعذّر ${what}: ${errorLines(r.stderr)}`);
  if (!r.stdout.trim()) return null;
  try {
    return JSON.parse(r.stdout);
  } catch {
    throw new PrError("رد gh على عمليات النشر غير مفهوم.");
  }
}

function state(deployment: string, latest: string): Deployment["state"] {
  const s = latest || deployment;
  if (s === "SUCCESS" || s === "ACTIVE") return "live";
  if (s === "FAILURE" || s === "ERROR" || s === "FAILED") return "failed";
  if (s === "WAITING") return "waiting";
  if (s === "INACTIVE" || s === "DESTROYED" || s === "ABANDONED") return "old";
  return "running";
}

function parseDeployment(r: Raw): Deployment[] {
  const sha = str(r.commitOid, 64);
  if (!Number.isInteger(r.databaseId) || !SHA.test(sha)) return [];
  const latest = obj(r.latestStatus);
  const logUrl = github(latest.logUrl);
  const run = Number(/\/actions\/runs\/(\d+)/.exec(logUrl ?? "")?.[1]);
  const [ref, by, url] = [str(obj(r.ref).name, 250), str(obj(r.creator).login, 100), site(latest.environmentUrl)];
  return [{
    id: r.databaseId as number, environment: str(r.environment, 100), state: state(str(r.state, 30), str(latest.state, 30)), at: str(r.createdAt, 40), sha,
    ...(ref ? { ref } : {}), ...(by ? { by } : {}), ...(url ? { url } : {}), ...(logUrl ? { logUrl } : {}), ...(run ? { run } : {}),
  }];
}

async function approvals(dir: string, repo: string, gh: GhRunner): Promise<DeployApproval[]> {
  const runs = arr(obj(await json(gh, dir, [`repos/${repo}/actions/runs?status=waiting&per_page=${WAITING}`], `جلب ما ينتظر الموافقة في ${repo}`)).workflow_runs);
  const all = await Promise.all(runs.map(async (r): Promise<DeployApproval[]> => {
    const [url, sha] = [github(r.html_url), str(r.head_sha, 64)];
    if (!Number.isInteger(r.id) || !url || !SHA.test(sha)) return [];
    const environments = arr(await json(gh, dir, [`repos/${repo}/actions/runs/${r.id}/pending_deployments`], `جلب ما ينتظر الموافقة في ${repo}`))
      .flatMap((p) => (Number.isInteger(obj(p.environment).id) ? [{ id: obj(p.environment).id as number, name: str(obj(p.environment).name, 100), mine: p.current_user_can_approve === true }] : []));
    return environments.length ? [{ run: r.id as number, workflow: str(r.name, 100), title: str(r.display_title, 200), branch: str(r.head_branch, 250), sha, url, at: str(r.created_at, 40), environments }] : [];
  }));
  return all.flat();
}

export async function deployView(dir: string, repo: string, gh: GhRunner): Promise<DeployView> {
  const [owner, name] = repo.split("/") as [string, string];
  const [list, waiting] = await Promise.all([
    json(gh, dir, ["graphql", "-f", `owner=${owner}`, "-f", `name=${name}`, "-f", `query=${QUERY}`], `جلب عمليات النشر من ${repo}`),
    // مستودع Actions فيه مقفول: القائمة تبقى مفيدة بدون الموافقات
    approvals(dir, repo, gh).catch((err) => {
      if (err instanceof PrError) return [];
      throw err;
    }),
  ]);
  return { deployments: arr(obj(obj(obj(obj(list).data).repository).deployments).nodes).flatMap(parseDeployment), approvals: waiting };
}

/** موافقة أو رفض. sha = الـ commit اللي انعرض: تشغيل انعاد على كود ثاني ما ينقبل */
export async function decideDeploy(dir: string, repo: string, gh: GhRunner, cmd: { run?: unknown; environment?: unknown; sha?: unknown; approve?: unknown; note?: unknown }): Promise<void> {
  if (typeof cmd.approve !== "boolean") throw new PrError("القرار غير مفهوم.");
  const found = (await approvals(dir, repo, gh)).find((a) => a.run === cmd.run);
  const env = found?.environments.find((e) => e.id === cmd.environment);
  if (!found || !env || found.sha !== cmd.sha) throw new PrError("لم يعد هذا النشر ينتظر الموافقة، أو تغيّر كوده. حدّث الصفحة وراجعه من جديد.");
  if (!env.mine) throw new PrError("حسابك على GitHub ليس من المخوّلين بالموافقة على هذه البيئة.");
  const note = str(cmd.note, MAX_DEPLOY_NOTE);
  const body = JSON.stringify({ environment_ids: [env.id], state: cmd.approve ? "approved" : "rejected", comment: note || (cmd.approve ? "Approved in SeeWork" : "Rejected in SeeWork") });
  await json(gh, dir, ["--method", "POST", `repos/${repo}/actions/runs/${found.run}/pending_deployments`, "--input", "-"], "إرسال القرار إلى GitHub", body);
}
