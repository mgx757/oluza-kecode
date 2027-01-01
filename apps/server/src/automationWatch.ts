import { MAX_SAFETY_FIX, type AutomationRule, type AutomationRun, type AutomationSource, type CiRun, type DeployView, type Engine, type PrCheck, type SafetyFinding, type SafetyPackage } from "@seework/shared";
import { allRules, eventRules, publicRules, readRules, recordRule, startedToday, type StoredRule } from "./automations.js";
import { git } from "./git.js";
import { clip, scope as logScope } from "./log.js";
import { errorLines, githubRepo, PrError, type GhRunner } from "./pr.js";
import { ciFailures, failureText } from "./prFailure.js";
import { prReviewInput } from "./prReview.js";
import { decideDeploy, deployView } from "./deployments.js";
import { localDate } from "./schedules.js";
import { checkSafetyPackages, findingsToFix, fixPrompt, fixTitle } from "./safety.js";
import type { ServerCtx } from "./serverContext.js";
import { hasUnmerged, sessionActive } from "./sessionOutcome.js";
import { boardAnchor } from "./taskBoards.js";
import type { QueueHooks, QueueOwner } from "./taskQueue.js";
import { addTasks, deleteTask, readTasks, setTaskLimits, setTaskSource, TasksError, taskSessions } from "./tasks.js";

/**
 * يتابع GitHub لقواعد الأحداث بأداة gh حقت المستخدم، قراءة بس، ويبدأ مهمة للحدث الجديد من نفس طريق «ابدأ جلستها»:
 * نسختها، والوضع الجزئي، والسقف، ودورها كلها تنطبق. SeeWork لازم يكون شغّال؛ اللي صار وهو مقفول ينلقط لما يفتح.
 * قاعدة الثغرات (vuln) ما تحتاج GitHub: تفحص حزم المشروع كل يوم (safety.ts).
 * عنوان الطلب ووصفه والسجل يكتبهم أي أحد: يوصلون للوكيل داخل سياج كبيانات، وما يدخلون في عنوان المهمة ولا تفاصيلها.
 */
const log = logScope("server");

const TICK_MS = 15_000;
const POLL_MS = 2 * 60_000;
/** بعد فشل (بدون نت أو gh مو مسجّل): ما نكرر كل دقيقتين */
const RETRY_MS = 10 * 60_000;
/** المستودع والفرع الأساسي ما يتغيّرون غالباً، وسؤالهم ثلاث طلبات */
const REPO_MS = 60 * 60_000;
const LIST = 30;
const VULN_MS = 24 * 60 * 60_000;
/** ثغرة تنتظر (حد اليوم، أو إصلاح سابق ما اندمج): نعيد بعد ساعة */
const VULN_WAIT_MS = 60 * 60_000;

const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const HTTPS = /^https:\/\/github\.com\/[^\s"<>]+$/;
const SHA = /^[0-9a-f]{40,64}$/;
type Raw = Record<string, unknown>;

function rows(stdout: string, what: string): Raw[] {
  let list: unknown;
  try {
    list = JSON.parse(stdout);
  } catch {
    throw new PrError(`رد gh على ${what} غير مفهوم.`);
  }
  return Array.isArray(list) ? list.filter((x): x is Raw => !!x && typeof x === "object") : [];
}

export interface PullEvent {
  number: number;
  url: string;
  title: string;
  at: number;
  bot: boolean;
  fork: boolean;
}

/** تطبيقات GitHub بس (gh يكتبها app/…): dependabot-bot وrenovate-bot حسابات عادية */
const UPDATERS = /^app\/(dependabot|renovate)$/i;

/** الطلبات المفتوحة الجاهزة للمراجعة (بدون المسودات)، الأقدم أول */
export async function openPulls(dir: string, repo: string, gh: GhRunner): Promise<PullEvent[]> {
  const r = await gh(["pr", "list", "--repo", repo, "--state", "open", "--limit", String(LIST), "--json", "number,title,url,author,isDraft,createdAt,isCrossRepository"], { cwd: dir });
  if (r.code !== 0) throw new PrError(`تعذّر جلب طلبات الدمج من ${repo}: ${errorLines(r.stderr)}`);
  return rows(r.stdout, "طلبات الدمج").flatMap((p) => {
    const at = Date.parse(String(p.createdAt));
    if (!Number.isInteger(p.number) || p.isDraft === true || !Number.isFinite(at) || !HTTPS.test(String(p.url))) return [];
    return [{ number: p.number as number, url: String(p.url), title: str(p.title, 300), at, bot: (p.author as Raw | null)?.is_bot === true && UPDATERS.test(str((p.author as Raw).login, 60)), fork: p.isCrossRepository === true }];
  }).sort((a, b) => a.at - b.at);
}

export interface RunEvent extends CiRun {
  sha: string;
  workflowId: number;
}

const RUN_FIELDS = "databaseId,workflowName,workflowDatabaseId,headSha,headBranch,status,conclusion,displayTitle,url,createdAt";
const RUN_STATE: Record<string, CiRun["state"]> = { success: "passed", neutral: "passed", skipped: "cancelled", cancelled: "cancelled" };

function parseRun(r: Raw): RunEvent[] {
  if (!Number.isInteger(r.databaseId) || !HTTPS.test(String(r.url)) || !SHA.test(String(r.headSha))) return [];
  const state = r.status !== "completed" ? "running" : (RUN_STATE[String(r.conclusion)] ?? "failed");
  return [{ id: r.databaseId as number, workflow: str(r.workflowName, 100), workflowId: Number(r.workflowDatabaseId) || 0, title: str(r.displayTitle, 200), branch: str(r.headBranch, 250), url: String(r.url), at: str(r.createdAt, 40), state, sha: String(r.headSha) }];
}

/** تشغيلات GitHub Actions، الأحدث أول */
export async function ciRuns(dir: string, repo: string, gh: GhRunner, branch?: string): Promise<RunEvent[]> {
  const r = await gh(["run", "list", "--repo", repo, "--limit", String(LIST), ...(branch ? [`--branch=${branch}`] : []), "--json", RUN_FIELDS], { cwd: dir });
  if (r.code !== 0) throw new PrError(`تعذّر جلب تشغيلات GitHub Actions من ${repo}: ${errorLines(r.stderr)}`);
  return rows(r.stdout, "تشغيلات GitHub Actions").flatMap(parseRun);
}

/** آخر تشغيل لكل workflow، لو فشل. اللي يشتغل الحين ننتظره: ممكن الإصلاح انرفع */
export function brokenRuns(runs: readonly RunEvent[]): RunEvent[] {
  const latest = new Map<number, RunEvent>();
  for (const r of runs) if (r.state !== "cancelled" && !latest.has(r.workflowId)) latest.set(r.workflowId, r);
  return [...latest.values()].filter((r) => r.state === "failed");
}

/** الـ commit اللي فشل موجود في مجلد المشروع؟ نسخة الوكيل تطلع منه، وبدونه يصلح كوداً قديماً */
async function hasCommit(dir: string, sha: string): Promise<boolean> {
  return (await git(["merge-base", "--is-ancestor", sha, "HEAD"], { cwd: dir, allowFail: true, offline: true, timeoutMs: 10_000 })).code === 0;
}

const isAr = (lang: "ar" | "en") => lang === "ar";
const DEPS_FOCUS = "This is an automatic dependency update. Find how this project uses each updated package, and check for breaking changes, removed APIs, lock file entries that don't match the manifest, and new install scripts. End with one clear line: safe to merge, or not, and why.";

interface Job {
  title: string;
  /** مراجعة: الجلسة تبدأ بوضع التخطيط، فنص الطلب ما يقدر يخلّيها تكتب ولا تشغّل شي */
  readOnly?: true;
  source?: AutomationSource;
  /** يوصل للوكيل بعد نص المهمة */
  context(): Promise<string>;
}

export interface StartOptions {
  engine: Engine;
  model?: string | undefined;
  lang: "ar" | "en";
  detail?: string | undefined;
  limits?: AutomationRule["limits"];
  rule?: string;
  /** طلب المستخدم (بدون قاعدة) فشل بعد ما انتظر دوره، فما يوصله الخطأ من الأمر نفسه */
  failedLater?: (message: string) => void;
}

function pullJob(p: PullEvent, event: "pr" | "deps", o: Pick<StartOptions, "lang" | "detail">, gh: GhRunner, dir: string): Job {
  const focus = [event === "deps" ? DEPS_FOCUS : "", o.detail ?? ""].filter(Boolean).join("\n");
  const title = event === "deps" ? (isAr(o.lang) ? `راجع تحديث الاعتماديات #${p.number}` : `Review dependency update #${p.number}`) : isAr(o.lang) ? `راجع طلب الدمج #${p.number}` : `Review pull request #${p.number}`;
  return { title, readOnly: true, source: { text: p.title, url: p.url }, context: async () => (await prReviewInput(p.url, gh, dir, { ...(focus ? { focus } : {}), lang: o.lang })).prompt };
}

function ciJob(r: RunEvent, o: Pick<StartOptions, "lang">, repo: string, gh: GhRunner, dir: string): Job {
  return {
    title: isAr(o.lang) ? `أصلح فشل CI على ${r.branch}` : `Fix the CI failure on ${r.branch}`,
    source: { text: `${r.workflow}: ${r.title}`, url: r.url },
    context: async () => {
      const v = await gh(["run", "view", String(r.id), "--repo", repo, "--json", "jobs"], { cwd: dir });
      if (v.code !== 0) throw new PrError(`تعذّر جلب تشغيلات GitHub Actions من ${repo}: ${errorLines(v.stderr)}`);
      let jobs: unknown;
      try {
        jobs = (JSON.parse(v.stdout) as { jobs?: unknown }).jobs;
      } catch {
        throw new PrError("رد gh على تشغيلات GitHub Actions غير مفهوم.");
      }
      const failed = (Array.isArray(jobs) ? (jobs as Raw[]) : []).filter((j) => j?.conclusion === "failure" || j?.conclusion === "timed_out").map((j): PrCheck => ({ name: str(j.name, 200) || "?", ...(HTTPS.test(String(j.url)) ? { url: String(j.url) } : {}) }));
      return failureText(await ciFailures(repo, failed.length ? failed : [{ name: r.workflow }], gh, dir), o.lang === "en", "ci");
    },
  };
}

/** اسم الثغرة في نسختها: نفس الثغرة في نسخة ثانية جديدة */
const vulnKeys = (f: SafetyPackage) => f.vulns.map((v) => `${f.ecosystem}:${f.name}@${f.version}#${v}`);

function safetyJob(findings: readonly SafetyFinding[], o: Pick<StartOptions, "lang">): Job {
  const worst = findings.find((f): f is SafetyPackage => f.type === "package");
  return {
    title: fixTitle(findings, o.lang),
    ...(worst?.url ? { source: { text: `${worst.name}@${worst.version}: ${worst.title}`, url: worst.url } } : {}),
    context: async () => fixPrompt(findings),
  };
}

export class AutomationWatcher {
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  private stopped = false;
  private readonly due = new Map<string, number>();
  private readonly repos = new Map<string, { at: number; repo: string; branch?: string }>();
  /** قواعد يجري بدؤها أو تنتظر دورها */
  private readonly starting = new Set<string>();
  /** قواعد نبحث لها عن حدث بعد «شغّلها الآن» */
  private readonly choosing = new Map<string, Promise<void>>();

  constructor(private readonly ctx: ServerCtx, private readonly now: () => number = Date.now) {}

  start(tickMs = TICK_MS) {
    this.timer = setInterval(() => void this.tick(), tickMs);
    this.timer.unref();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** قاعدة جديدة أو تعدّلت: نفحص مشروعها في الجولة الجاية */
  wake(scope: string) {
    this.due.delete(scope);
    this.due.delete(`${scope}#vuln`);
  }

  /** وحدة ورا الثانية، فما نفتح عمليات gh كثيرة مع بعض */
  async tick(): Promise<void> {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      for (const { scope, dir, rules } of allRules()) {
        if (this.stopped) return;
        await this.vulnTick(scope, dir, eventRules(rules, ["vuln"]));
        if (this.stopped) return;
        const active = eventRules(rules, ["pr", "deps", "ci"]);
        if (!active.length || this.now() < (this.due.get(scope) ?? 0)) continue;
        this.due.set(scope, this.now() + POLL_MS);
        try {
          await this.poll(scope, dir, active);
          for (const r of active) this.record(scope, dir, r.id, { error: null });
        } catch (err) {
          this.due.set(scope, this.now() + RETRY_MS);
          this.repos.delete(scope);
          log.warn("تعذّر فحص GitHub لقواعد الأحداث", { err });
          for (const r of active) this.record(scope, dir, r.id, { error: clip((err as Error).message, 300) });
        }
      }
    } finally {
      this.ticking = false;
    }
  }

  private async vulnTick(scope: string, dir: string, rules: readonly StoredRule[]) {
    const key = `${scope}#vuln`;
    const waiting = rules.filter((r) => this.now() - (r.checkedAt ?? 0) >= VULN_MS);
    if (!waiting.length || this.now() < (this.due.get(key) ?? 0)) return;
    this.due.set(key, this.now() + VULN_WAIT_MS);
    try {
      const { packages: found, whole } = await checkSafetyPackages(scope, dir);
      const keys = found.flatMap(vulnKeys);
      for (const r of waiting) {
        const seen = new Set(r.seen);
        const unseen = found.filter((f) => !f.ignored && vulnKeys(f).some((k) => !seen.has(k)));
        const fresh = unseen.slice(0, MAX_SAFETY_FIX);
        // الزايد عن حد المهمة يبقى جديداً، فيدخل في المهمة الجاية
        const later = new Set(r.seen ? unseen.slice(MAX_SAFETY_FIX).flatMap(vulnKeys).filter((k) => !seen.has(k)) : []);
        // أول فحص يسجّل الموجود بس: القديم يبان في صفحة الأمان، وقراره للمستخدم
        const added = fresh[0]?.vulns.find((v) => !seen.has(`${fresh[0]!.ecosystem}:${fresh[0]!.name}@${fresh[0]!.version}#${v}`));
        // المصدر المعروض هو الثغرة الجديدة، مو أخطر ثغرة قديمة في الحزمة
        const job = r.seen && added ? { ...safetyJob(fresh, r), ...(/^[\w-]+$/.test(added) ? { source: { text: `${fresh[0]!.name}@${fresh[0]!.version}: ${added}`, url: added.startsWith("GHSA-") ? `https://github.com/advisories/${added}` : `https://osv.dev/vulnerability/${added}` } } : {}) } : null;
        if (job && !(await this.fire(scope, dir, r.id, `vuln:${vulnKeys(fresh[0]!)[0]}`, job, {}))) continue;
        // فحص ناقص: اللي نعرفه من قبل يبقى، وإلا يبان بكرة كأنه جديد
        this.record(scope, dir, r.id, { error: null, seen: [...new Set([...(whole ? [] : (r.seen ?? [])), ...keys.filter((k) => !later.has(k))])], checkedAt: this.now() });
      }
    } catch (err) {
      this.due.set(key, this.now() + RETRY_MS);
      log.warn("تعذّر فحص حزم المشروع لقاعدة الثغرات", { err });
      for (const r of waiting) this.record(scope, dir, r.id, { error: err instanceof TasksError ? err.message : "تعذّر فحص حزم المشروع." });
    }
  }

  private async repo(scope: string, dir: string) {
    const known = this.repos.get(scope);
    if (known && this.now() - known.at < REPO_MS) return known;
    const got = await githubRepo(dir, this.ctx.gh);
    const next = { at: this.now(), repo: got.repo, ...(got.defaultBranch ? { branch: got.defaultBranch } : {}) };
    this.repos.set(scope, next);
    return next;
  }

  private async poll(scope: string, dir: string, rules: readonly StoredRule[]) {
    const { repo, branch } = await this.repo(scope, dir);
    const forPulls = eventRules(rules, ["pr", "deps"]);
    if (forPulls.length) {
      const pulls = await openPulls(dir, repo, this.ctx.gh);
      for (const r of forPulls) for (const p of pulls) {
        if (!wants(r, p) || p.at <= r.since || r.handled.includes(`pr:${p.number}`)) continue;
        if (!(await this.fire(scope, dir, r.id, `pr:${p.number}`, pullJob(p, r.event as "pr" | "deps", r, this.ctx.gh, dir)))) break;
      }
    }
    const forCi = eventRules(rules, ["ci"]);
    if (forCi.length && branch) {
      const broken = brokenRuns(await ciRuns(dir, repo, this.ctx.gh, branch));
      for (const r of forCi) for (const x of broken) {
        const key = `ci:${x.workflowId}:${x.sha}`;
        if (Date.parse(x.at) <= r.since || r.handled.includes(key)) continue;
        await this.fire(scope, dir, r.id, key, ciJob(x, r, repo, this.ctx.gh, dir), { sha: x.sha });
      }
    }
  }

  /** حدث جديد لقاعدة. fix = مهمة تعدّل، فتنتظر إصلاحها السابق. false = ما بدأت وبتنعاد، فلا داعي نجرب الباقي الحين */
  private async fire(scope: string, dir: string, id: string, key: string, job: Job, fix?: { sha?: string }): Promise<boolean> {
    const r = readRules(scope).find((x) => x.id === id);
    // انحذفت أو انوقفت وإحنا نفحص
    if (!r || r.paused || this.stopped || this.starting.has(`${scope}:${id}`)) return false;
    const last = (result: AutomationRun["result"], extra: Partial<AutomationRun> = {}) => {
      // نفس السبب لنفس الحدث: ما يتجدد وقته كل دقيقتين
      if (r.last?.result !== result || r.last.source?.url !== job.source?.url) this.record(scope, dir, id, { last: { at: this.now(), result, ...(job.source ? { source: job.source } : {}), ...extra } });
      return false;
    };
    if (startedToday(r, this.now()) >= r.perDay) return last("limit");
    if (fix) {
      const waiting = await this.unfinished(scope, id);
      if (waiting) return last("waiting", { sessionId: waiting });
      if (fix.sha && !(await hasCommit(dir, fix.sha))) return last("behind");
    }
    recordRule(scope, dir, id, { claim: key }, this.now());
    await this.begin(scope, dir, job, { ...r, rule: id });
    return true;
  }

  /** متابعة مهمة حدث: القاعدة محجوزة والنتيجة تنكتب عليها لما تبدأ أو تفشل */
  private follow(w: Extract<QueueOwner, { kind: "event" }>, late: (message: string) => void) {
    const { scope, dir, task, rule, source, at } = w;
    const session = () => readTasks(scope).find((t) => t.id === task)?.sessionId;
    const finish = (result: "started" | "failed", message?: string) => {
      this.starting.delete(w.lock);
      const sessionId = session();
      this.board(scope, dir);
      // انتظر دوره لين دخل يوم جديد: ينحسب من حد اليوم اللي بدأت فيه محادثته. ما فيه بداية ثانية للقاعدة وهو ينتظر
      const began = (sessionId && this.ctx.sessions.get(sessionId)?.createdAt) || this.now();
      if (rule && result === "started" && localDate(at) !== localDate(began)) recordRule(scope, dir, rule, { charge: true }, began);
      if (rule) this.record(scope, dir, rule, { last: { at, result, ...(source ? { source } : {}), ...(message ? { message } : {}), ...(sessionId ? { sessionId } : {}) } });
    };
    return {
      owner: w,
      started: () => finish("started"),
      failed: (err: unknown) => {
        log.warn("لم تبدأ مهمة الحدث", { data: { engine: w.engine }, err });
        // الجلسة ممكن تكون بدأت وفشلت رسالتها: مهمتها تبقى، والخطأ في محادثتها
        if (!session()) deleteTask(scope, dir, task);
        const message = clip((err as Error).message, 300);
        finish("failed", message);
        late(message);
      },
      dropped: () => (session() ? finish("started") : finish("failed", "أُزيلت من الدور قبل أن تبدأ.")),
    } satisfies QueueHooks;
  }

  /** مهمة حدث كانت تنتظر دورها قبل إعادة التشغيل */
  resume(o: Extract<QueueOwner, { kind: "event" }>): QueueHooks {
    this.starting.add(o.lock);
    return this.follow(o, (message) => {
      // زر «أصلحه»: ما فيه قاعدة تنكتب عليها النتيجة، والأمر الأصلي راح مع التشغيل السابق
      if (!o.rule) this.ctx.broadcast({ type: "error", message });
    });
  }

  /** يضيف المهمة ويبدأ جلستها. مع rule النتيجة تنكتب عليها، وبدونها (زر «أصلحه») يرمي السبب */
  private async begin(scope: string, dir: string, job: Job, o: StartOptions): Promise<void> {
    const at = this.now();
    const lock = `${scope}:${o.rule ?? job.source?.url ?? job.title}`;
    if (this.starting.has(lock)) return;
    this.starting.add(lock);
    let waited = false;
    let hooks: ReturnType<AutomationWatcher["follow"]> | undefined;
    try {
      const context = await job.context();
      if (this.stopped) return void this.starting.delete(lock);
      const added = addTasks(scope, dir, [{ title: job.title, ...(o.detail ? { detail: o.detail } : {}) }]).at(-1)!.id;
      hooks = this.follow({ kind: "event", scope, dir, task: added, lock, engine: o.engine, at, ...(o.rule ? { rule: o.rule } : {}), ...(job.source ? { source: job.source } : {}) }, (message) => {
        if (waited) o.failedLater?.(message);
      });
      if (job.source) setTaskSource(scope, dir, added, { ...job.source, ...(o.rule ? { rule: o.rule } : {}) });
      if (o.limits) setTaskLimits(scope, dir, added, o.limits);
      log.info("بدأت مهمة حدث أو إصلاح", { data: { engine: o.engine, rule: !!o.rule } });
      await this.ctx.taskQueue.run({ type: "start-session", cwd: dir, engine: o.engine, approvalMode: "partial", isolation: "worktree", ...(job.readOnly ? { planMode: true } : {}), ...(o.model ? { model: o.model } : {}), task: { id: added, lang: o.lang } }, context, hooks);
      if (!this.ctx.taskQueue.list().some((x) => x.scope === scope && x.id === added)) hooks.started();
      else {
        waited = true;
        this.board(scope, dir);
      }
    } catch (err) {
      if (hooks) hooks.failed(err);
      else {
        log.warn("لم تبدأ مهمة الحدث", { data: { engine: o.engine }, err });
        this.starting.delete(lock);
        this.board(scope, dir);
        if (o.rule) this.record(scope, dir, o.rule, { last: { at, result: "failed", ...(job.source ? { source: job.source } : {}), message: clip((err as Error).message, 300) } });
      }
      if (!o.rule) throw err;
    }
  }

  /** «شغّلها الآن»: على أحدث حدث ينطبق، حتى لو قديم أو اشتغلت عليه */
  async runNow(scope: string, dir: string, id: unknown): Promise<void> {
    const r = readRules(scope).find((x) => x.id === id);
    if (!r) throw new TasksError("القاعدة غير موجودة (ربما حُذفت من نافذة أخرى).");
    const lock = `${scope}:${r.id}`;
    // ضغطتان مع بعض: الثانية ما تحسب حدثاً بدون مهمة، وتاخذ نتيجة الأولى حتى لو فشلت
    const first = this.choosing.get(lock);
    if (first) return first;
    if (this.starting.has(lock)) return;
    const run = this.pickNow(scope, dir, r, () => this.starting.has(lock));
    this.choosing.set(lock, run);
    try {
      await run;
    } finally {
      this.choosing.delete(lock);
    }
  }

  /** taken = بدأت القاعدة لحالها وإحنا نبحث عن الحدث */
  private async pickNow(scope: string, dir: string, r: StoredRule, taken: () => boolean): Promise<void> {
    if (r.event === "vuln") {
      const found = (await checkSafetyPackages(scope, dir)).packages.filter((f) => !f.ignored).slice(0, MAX_SAFETY_FIX);
      if (!found.length) throw new TasksError("لا توجد ثغرات معروفة في حزم المشروع.");
      if (taken()) return;
      recordRule(scope, dir, r.id, { claim: `vuln:${vulnKeys(found[0]!)[0]}` }, this.now());
      return this.begin(scope, dir, safetyJob(found, r), { ...r, rule: r.id });
    }
    const { repo, branch } = await this.repo(scope, dir);
    let key: string;
    let job: Job;
    if (r.event === "ci") {
      const x = branch ? brokenRuns(await ciRuns(dir, repo, this.ctx.gh, branch))[0] : undefined;
      if (!x) throw new TasksError("آخر تشغيل على الفرع الأساسي لم يفشل، فلا يوجد ما يُصلح.");
      if (!(await hasCommit(dir, x.sha))) throw new TasksError(BEHIND);
      key = `ci:${x.workflowId}:${x.sha}`;
      job = ciJob(x, r, repo, this.ctx.gh, dir);
    } else {
      const p = (await openPulls(dir, repo, this.ctx.gh)).filter((x) => wants(r, x)).at(-1);
      if (!p) throw new TasksError("لا يوجد طلب دمج مفتوح تنطبق عليه هذه القاعدة.");
      key = `pr:${p.number}`;
      job = pullJob(p, r.event, r, this.ctx.gh, dir);
    }
    if (taken()) return;
    recordRule(scope, dir, r.id, { claim: key }, this.now());
    await this.begin(scope, dir, job, { ...r, rule: r.id });
  }

  /** «أصلحه» على تشغيل فاشل في تبويب Git */
  async fixRun(scope: string, dir: string, run: unknown, o: StartOptions): Promise<void> {
    const { repo } = await this.repo(scope, dir);
    const x = (await ciRuns(dir, repo, this.ctx.gh)).find((y) => y.id === run);
    if (!x || x.state !== "failed") throw new TasksError("لم نعثر على تشغيل فاشل بهذا الرقم. حدّث القائمة.");
    if (!(await hasCommit(dir, x.sha))) throw new TasksError(BEHIND);
    await this.begin(scope, dir, ciJob(x, o, repo, this.ctx.gh, dir), o);
  }

  /** «أصلحها» في صفحة الأمان */
  async fixSafety(scope: string, dir: string, ids: unknown, o: StartOptions): Promise<void> {
    await this.begin(scope, dir, safetyJob(findingsToFix(scope, dir, ids), o), o);
  }

  async runs(scope: string, dir: string): Promise<CiRun[]> {
    const { repo } = await this.repo(scope, dir);
    return (await ciRuns(dir, repo, this.ctx.gh)).map(({ sha: _s, workflowId: _w, ...r }) => r);
  }

  async deploys(scope: string, dir: string): Promise<DeployView> {
    return deployView(dir, (await this.repo(scope, dir)).repo, this.ctx.gh);
  }

  /** قرار المستخدم على نشر ينتظر. ما يوصلها شي من وكيل ولا من قاعدة */
  async decideDeploy(scope: string, dir: string, cmd: Parameters<typeof decideDeploy>[3]): Promise<void> {
    await decideDeploy(dir, (await this.repo(scope, dir)).repo, this.ctx.gh, cmd);
    log.info("قرر المستخدم على نشر ينتظر", { data: { approve: cmd.approve === true } });
  }

  /** جلسة سابقة لنفس القاعدة لسه تشتغل، أو إصلاحها ما اندمج: ما نكوّم إصلاحاً فوق إصلاح */
  private async unfinished(scope: string, rule: string): Promise<string | undefined> {
    for (const t of readTasks(scope)) {
      if (t.source?.rule !== rule || t.doneAt) continue;
      for (const id of taskSessions(t)) {
        const s = this.ctx.sessions.get(id);
        if (s && (sessionActive(s) || (await hasUnmerged(s)))) return id;
      }
    }
    return undefined;
  }

  private board(scope: string, dir: string) {
    const anchor = boardAnchor(this.ctx.sessions.values(), scope);
    if (anchor) this.ctx.broadcast({ type: "tasks", sessionId: anchor.id, scope, dir, tasks: readTasks(scope) });
  }

  private record(scope: string, dir: string, id: string, patch: { last?: AutomationRun; error?: string | null; seen?: string[]; checkedAt?: number }) {
    if (!recordRule(scope, dir, id, patch, this.now())) return;
    const anchor = boardAnchor(this.ctx.sessions.values(), scope);
    if (anchor) this.ctx.broadcast({ type: "automations", sessionId: anchor.id, scope, dir, rules: publicRules(scope) });
  }
}

const BEHIND = "مجلد المشروع لا يحتوي على التعديل الذي فشل. اسحب آخر نسخة من GitHub (git pull)، ثم حاول مرة أخرى.";
const wants = (r: Pick<StoredRule, "event" | "forks">, p: PullEvent) => (r.event === "deps" ? p.bot : !p.bot && (!p.fork || r.forks === true));
