import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ApprovalMode, ChangedFile, Engine, ServerEvent, UsageTotals, WorkLimits } from "@seework/shared";
import { ClaudeAuth } from "./claudeAuth.js";
import { createRunDir, finishRunDir } from "./cliRuns.js";
import { CustomAcpAgents } from "./engines/acp-custom.js";
import { checkCustomEngine, checkGit, recheckEngine } from "./engines/check.js";
import { createAdapter as realCreateAdapter } from "./engines/index.js";
import { outputStylePrompt } from "./outputStyle.js";
import { PreferencesStore } from "./preferences.js";
import { prepareProjectLaunch, readTrust, trustRoot } from "./projectTrust.js";
import { EngineChecks } from "./serverEngineChecks.js";
import type { ServerOptions } from "./server.js";
import { handleStartSession } from "./serverSession.js";
import type { Session } from "./session.js";
import { sessionActive } from "./sessionOutcome.js";
import { SessionStore } from "./store.js";

/**
 * مهمة وحدة بدون واجهة ولا خادم (`seework run`): نفس طريق «ابدأ جلسة» وفحوصه.
 * ما فيه أحد يوافق، فأي طلب موافقة أو سؤال ينرفض بسبب واضح للوكيل، ويطلع في النتيجة.
 */
export interface HeadlessOptions {
  prompt: string;
  cwd: string;
  engine: Engine;
  model?: string;
  mode: ApprovalMode;
  /** يشتغل في المجلد نفسه بدل نسخة مستقلة */
  direct?: boolean;
  limits: WorkLimits;
  signal: AbortSignal;
  onEvent?: (e: ServerEvent) => void;
}

export interface HeadlessResult {
  /** done = خلص؛ refused = خلص بس شي احتاج موافقة وانرفض؛ limit = وصل السقف */
  status: "done" | "refused" | "limit" | "failed" | "cancelled";
  sessionId?: string;
  text: string;
  error?: string;
  /** نتيجة فحوص المشروع لو انشغّلت */
  checks?: "passed" | "failed";
  refused: string[];
  files: string[];
  branch?: string;
  folder?: string;
  usage?: UsageTotals;
}

export interface HeadlessDeps {
  createAdapter?: ServerOptions["createAdapter"];
  checkEngines?: ServerOptions["checkEngines"];
  auth?: ClaudeAuth;
  /** كم نستنى بدون أي شغل قبل ما نعتبرها خلصت (الفحوص التلقائية تبدأ بعد الدور بلحظات) */
  quietMs?: number;
}

const REFUSED = "Nobody is here to approve this: the task was started from the command line. Continue without it if you can. Otherwise stop and say exactly what needs approval.";

export async function runHeadless(o: HeadlessOptions, deps: HeadlessDeps = {}): Promise<HeadlessResult> {
  const auth = deps.auth ?? new ClaudeAuth();
  const agents = new CustomAcpAgents().load();
  const preferences = new PreferencesStore();
  const sessions = new Map<string, Session>();
  const runDir = createRunDir();
  const store = new SessionStore(runDir);
  const build = deps.createAdapter ?? realCreateAdapter;
  const result: HeadlessResult = { status: "done", text: "", refused: [], files: [] };
  let s: Session | undefined;

  const emit = (e: ServerEvent) => {
    if (e.type === "tool-request" || e.type === "edit-request" || e.type === "question-request") {
      const id = e.type === "tool-request" ? e.request.id : e.type === "edit-request" ? e.edit.id : e.id;
      // الموافقة التلقائية تنحل بنفس اللحظة: نشوف بعدها وش بقى ينتظر
      setImmediate(() => {
        if (!s?.waiters.has(id)) return;
        result.refused.push(e.type === "tool-request" ? describe(e.request.tool, e.request.input) : e.type === "edit-request" ? `${e.edit.tool}: ${e.edit.filePath}` : `question: ${e.questions[0]?.question ?? ""}`);
        s.reject(id, REFUSED);
      });
    } else if (e.type === "assistant-text" && !e.sub) result.text = e.text;
    else if (e.type === "error") result.error = e.message;
    else if (e.type === "checks-result" && !e.agent) result.checks = e.ok ? "passed" : "failed";
    o.onEvent?.(e);
  };

  // المحرّك المطلوب بس: فحصها كلها ياخذ ثواني
  const checkOne = async () => [await recheckEngine(o.engine)].filter((x) => x !== null);
  const engines = new EngineChecks({ checkEngines: deps.checkEngines ?? checkOne, checkGit, checkCustomEngine, auth, agents, broadcast: () => {} });
  const stop = () => void s?.interrupt();
  try {
    await handleStartSession(
      {
        sessions, store, auth, engines,
        broadcast: emit,
        sessionEmit: emit,
        createAdapter: (engine) => build(engine, { claudeAuth: () => auth.launch(), claudeEndpoint: (cwd) => auth.endpointProblem(cwd), claudeShareExtras: () => preferences.get().shareClaudeExtras }),
        siblings: () => [...sessions.values()],
        projectOpts: (engine) => ({
          handoffEnabled: () => preferences.get().handoff,
          warnLargeReads: () => preferences.get().warnLargeReads,
          outputStyle: () => outputStylePrompt(preferences.get()),
          ...(engine === "claude-code" ? { projectLaunch: prepareProjectLaunch } : engine === "opencode" ? { projectTrusted: (dir: string) => readTrust(trustRoot(dir), "opencode")?.decision === "trusted" } : {}),
        }),
        addSession: (x) => {
          sessions.set(x.id, x);
          s = x;
          x.ownLimits = o.limits;
        },
      },
      { type: "start-session", cwd: o.cwd, engine: o.engine, approvalMode: o.mode, prompt: { text: o.prompt }, ...(o.model ? { model: o.model } : {}), ...(o.direct ? { isolation: "direct" } : {}) },
    );
    o.signal.addEventListener("abort", stop, { once: true });
    if (o.signal.aborted) stop();
    if (!s) throw new Error("ما بدأت الجلسة.");
    let quiet = Date.now();
    const quietMs = deps.quietMs ?? 1500;
    while (Date.now() - quiet < quietMs) {
      await new Promise((r) => setTimeout(r, 50));
      if (sessionActive(s)) quiet = Date.now();
    }
    const failed = s.status === "error" || s.turnFailed;
    // خطأ وسط الشغل ثم كمّل: مو فشل
    if (!failed) delete result.error;
    result.status = o.signal.aborted ? "cancelled" : s.work?.hit ? "limit" : failed || result.checks === "failed" ? "failed" : result.refused.length ? "refused" : "done";
  } catch (err) {
    result.status = o.signal.aborted ? "cancelled" : "failed";
    result.error = (err as Error).message;
  } finally {
    o.signal.removeEventListener("abort", stop);
    if (s) {
      const info = s.info();
      Object.assign(result, { sessionId: s.id, usage: info.usage, folder: info.workspace.worktreePath ?? s.cwd, ...(info.workspace.branch ? { branch: info.workspace.branch } : {}) });
      result.files = await (info.workspace.mode === "worktree" ? s.changes().then((f: ChangedFile[]) => f.map((x) => x.path)) : changedHere(s.cwd)).catch(() => []);
      await s.close().catch(() => {});
    }
    finishRunDir(runDir);
  }
  return result;
}

const describe = (tool: string, input: Record<string, unknown>) => {
  const what = input.command ?? input.url ?? input.file_path ?? input.description;
  return typeof what === "string" ? `${tool}: ${what.replace(/\s+/g, " ").slice(0, 200)}` : tool;
};

/** المجلد نفسه: اللي يقوله git (ممكن فيه تعديلات من قبل) */
async function changedHere(cwd: string): Promise<string[]> {
  const { stdout } = await promisify(execFile)("git", ["status", "--porcelain", "-z", "--no-renames"], { cwd, timeout: 15_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  return stdout.split("\0").filter(Boolean).map((l) => l.slice(3));
}
