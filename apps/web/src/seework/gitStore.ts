import type { ChangedFile, CiRun, ClientCommand, DeployView, GitOverview, GitPull, ServerEvent } from "@seework/shared";

type Loadable<T> = { data?: T; error?: string; busy?: boolean };
export interface GitView {
  overview?: Loadable<GitOverview> & { fetchError?: string };
  /** «work» = اللي ما انحفظ، وغيره معرّف commit */
  files: Record<string, Loadable<ChangedFile[]> | undefined>;
  pulls: { open?: Loadable<GitPull[]>; all?: Loadable<GitPull[]> };
  runs?: Loadable<CiRun[]>;
  deploys?: Loadable<DeployView>;
  /** «أصلحه» لكل تشغيل: جاري، أو بدأت مهمته، أو السبب */
  fixes?: Record<number, { busy?: boolean; error?: string }>;
}
const EMPTY: GitView = { files: {}, pulls: {} };
type GitCommand = Extract<ClientCommand, { type: "git-overview" | "git-files" | "git-pulls" | "git-runs" | "fix-run" | "git-deploys" | "deploy-decide" }>;

/** بيانات تبويب Git لكل محادثة سألنا منها، خارج الـ reducer: التبويب بس يحتاجها */
/** القرار وصل والقائمة ما تحدّثت: البيئة اللي انقررت ما تبقى تسأل */
const afterDecision = (view: DeployView, d: { run: number; environment: number } | undefined): DeployView =>
  d ? { ...view, approvals: view.approvals.map((a) => (a.run === d.run ? { ...a, environments: a.environments.filter((x) => x.id !== d.environment) } : a)).filter((a) => a.environments.length) } : view;

class GitStore {
  private views = new Map<string, GitView>();
  private listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  get = (sessionId: string) => this.views.get(sessionId) ?? EMPTY;
  private set(sessionId: string, change: (v: GitView) => GitView) {
    this.views.set(sessionId, change(this.get(sessionId)));
    for (const l of this.listeners) l();
  }

  /** يرسل الطلب ويعلّم مكانه «جاري»؛ البيانات القديمة تبقى معروضة لين يوصل الرد */
  ask(send: (cmd: ClientCommand) => boolean | void, cmd: GitCommand) {
    if (send(cmd) === false) return;
    this.set(cmd.sessionId, (v) => {
      if (cmd.type === "git-overview") return { ...v, overview: { ...v.overview, busy: true } };
      if (cmd.type === "git-files") return { ...v, files: { ...v.files, [cmd.commit ?? "work"]: { ...v.files[cmd.commit ?? "work"], busy: true } } };
      if (cmd.type === "git-runs") return { ...v, runs: { ...v.runs, busy: true } };
      if (cmd.type === "git-deploys" || cmd.type === "deploy-decide") return { ...v, deploys: { ...v.deploys, busy: true } };
      if (cmd.type === "fix-run") return { ...v, fixes: { ...v.fixes, [cmd.run]: { busy: true } } };
      const key = cmd.all ? "all" : "open";
      return { ...v, pulls: { ...v.pulls, [key]: { ...v.pulls[key], busy: true } } };
    });
  }

  handle(e: ServerEvent): boolean {
    if (e.type === "git-files") this.set(e.sessionId, (v) => ({ ...v, files: { ...v.files, [e.commit ?? "work"]: e.error ? { error: e.error } : { data: e.files ?? [] } } }));
    else if (e.type === "git-pulls") this.set(e.sessionId, (v) => ({ ...v, pulls: { ...v.pulls, [e.all ? "all" : "open"]: e.error ? { error: e.error } : { data: e.pulls ?? [] } } }));
    else if (e.type === "git-runs") this.set(e.sessionId, (v) => ({ ...v, runs: e.error ? { error: e.error } : { data: e.runs ?? [] } }));
    // فشل قرار أو تحديث: القائمة تبقى معروضة مع سببه
    else if (e.type === "git-deploys") this.set(e.sessionId, (v) => ({ ...v, deploys: e.view ? { data: e.view } : { ...(v.deploys?.data ? { data: afterDecision(v.deploys.data, e.decided) } : {}), error: e.error ?? "" } }));
    else if (e.type === "fix-run") this.set(e.sessionId, (v) => ({ ...v, fixes: { ...v.fixes, [e.run]: e.error ? { error: e.error } : {} } }));
    else if (e.type === "git-overview") this.set(e.sessionId, (v) => ({ ...v, overview: e.overview ? { data: joinLog(v.overview?.data, e.overview, e.skip), ...(e.fetchError ? { fetchError: e.fetchError } : {}) } : { error: e.error ?? "" } }));
    else return false;
    return true;
  }
}

/** «أقدم» يكمّل السجل المعروض، والتحديث ما يطوي الصفحات اللي فتحها المستخدم إلا لو تغيّر التاريخ نفسه */
export function joinLog(old: GitOverview | undefined, now: GitOverview, skip: number): GitOverview {
  if (!old) return now;
  if (skip) {
    // الصفحة تبدأ من آخر سطر معروض. انضاف commit جديد بين الطلبين: مكانه أبعد، فنكمّل من بعده
    const from = now.commits.findIndex((c) => c.sha === old.commits.at(-1)?.sha);
    return from >= 0 && old.commits.length === skip + 1 ? { ...now, commits: [...old.commits, ...now.commits.slice(from + 1)] } : old;
  }
  const last = now.commits.at(-1)?.sha;
  const at = old.commits.findIndex((c) => c.sha === last);
  if (at < 0 || at === old.commits.length - 1) return now;
  // الصفحات المفتوحة ما انقرت من جديد: اللي انرفع أو انتقل فرعه يتحدّث من الصفحة الأولى
  const refs = new Set(now.commits.flatMap((c) => c.refs ?? []));
  const pushed = !now.commits.at(-1)!.unpushed;
  const rest = old.commits.slice(at + 1).map(({ unpushed, refs: r, ...c }) => {
    const left = r?.filter((x) => !refs.has(x));
    return { ...c, ...(unpushed && !pushed ? { unpushed } : {}), ...(left?.length ? { refs: left } : {}) };
  });
  return { ...now, commits: [...now.commits, ...rest], more: old.more };
}

export const gitStore = new GitStore();
