import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DEFAULT_MODEL, MODEL_ID, type EngineCommand, type ModelChoice } from "@seework/shared";
import { clip, stderrLevel, stripAnsi, type ScopedLogger } from "../log.js";
import { killTree } from "./check.js";
import { trackProcess } from "../procs.js";
import { codexLaunchSpec, RpcConnection, type LaunchSpec } from "./codex-rpc.js";
import { compareVersions, MIN_CODEX_VERSION } from "./versions.js";
import type { RequestId } from "./codex-protocol/RequestId.js";
import type { InitializeParams } from "./codex-protocol/InitializeParams.js";
import type { InitializeResponse } from "./codex-protocol/InitializeResponse.js";
import type { CommandExecutionApprovalDecision } from "./codex-protocol/v2/CommandExecutionApprovalDecision.js";
import type { CommandExecutionRequestApprovalParams } from "./codex-protocol/v2/CommandExecutionRequestApprovalParams.js";
import type { ConfigReadParams } from "./codex-protocol/v2/ConfigReadParams.js";
import type { ConfigReadResponse } from "./codex-protocol/v2/ConfigReadResponse.js";
import type { ErrorNotification } from "./codex-protocol/v2/ErrorNotification.js";
import type { FileChangeApprovalDecision } from "./codex-protocol/v2/FileChangeApprovalDecision.js";
import type { FileChangePatchUpdatedNotification } from "./codex-protocol/v2/FileChangePatchUpdatedNotification.js";
import type { FileChangeRequestApprovalParams } from "./codex-protocol/v2/FileChangeRequestApprovalParams.js";
import type { FileUpdateChange } from "./codex-protocol/v2/FileUpdateChange.js";
import type { GetAccountParams } from "./codex-protocol/v2/GetAccountParams.js";
import type { GetAccountResponse } from "./codex-protocol/v2/GetAccountResponse.js";
import type { ItemCompletedNotification } from "./codex-protocol/v2/ItemCompletedNotification.js";
import type { ItemStartedNotification } from "./codex-protocol/v2/ItemStartedNotification.js";
import type { ModelListParams } from "./codex-protocol/v2/ModelListParams.js";
import type { ModelListResponse } from "./codex-protocol/v2/ModelListResponse.js";
import type { ServerRequestResolvedNotification } from "./codex-protocol/v2/ServerRequestResolvedNotification.js";
import type { ThreadItem } from "./codex-protocol/v2/ThreadItem.js";
import type { SkillsListParams } from "./codex-protocol/v2/SkillsListParams.js";
import type { SkillsListResponse } from "./codex-protocol/v2/SkillsListResponse.js";
import type { ThreadCompactStartParams } from "./codex-protocol/v2/ThreadCompactStartParams.js";
import type { ThreadResumeParams } from "./codex-protocol/v2/ThreadResumeParams.js";
import type { ThreadResumeResponse } from "./codex-protocol/v2/ThreadResumeResponse.js";
import type { ThreadStartParams } from "./codex-protocol/v2/ThreadStartParams.js";
import type { ThreadStartResponse } from "./codex-protocol/v2/ThreadStartResponse.js";
import type { ThreadTokenUsageUpdatedNotification } from "./codex-protocol/v2/ThreadTokenUsageUpdatedNotification.js";
import type { TokenUsageBreakdown } from "./codex-protocol/v2/TokenUsageBreakdown.js";
import type { TurnCompletedNotification } from "./codex-protocol/v2/TurnCompletedNotification.js";
import type { TurnInterruptParams } from "./codex-protocol/v2/TurnInterruptParams.js";
import type { TurnStartedNotification } from "./codex-protocol/v2/TurnStartedNotification.js";
import type { TurnStartParams } from "./codex-protocol/v2/TurnStartParams.js";
import type { TurnStartResponse } from "./codex-protocol/v2/TurnStartResponse.js";
import type { TurnSteerParams } from "./codex-protocol/v2/TurnSteerParams.js";
import type { UserInput } from "./codex-protocol/v2/UserInput.js";
import type { ApprovalRequest, EditProposal, EngineAdapter, EngineHost, EngineStartOptions, EngineUsage, SavedAttachment } from "./types.js";

/**
 * محوّل Codex عبر `codex app-server`: نفس البروتوكول اللي تستخدمه إضافة Codex الرسمية في VS Code
 * (JSON-RPC سطراً سطراً على stdio). الأنواع مولّدة من codex نفسه (codex-protocol، انظر versions.ts).
 *
 * الأمان:
 *  - المصادقة: تسجيل دخول ChatGPT اللي سواه المستخدم بنفسه (codex login). ما نقرأ أي ملف بيانات دخول،
 *    وما نمرر مفاتيح API (نشيلها من بيئة العملية)، ونرفض التشغيل لو Codex مسجّل بمفتاح API.
 *  - الصلاحيات: صندوق workspace-write وسياسة untrusted: كل أمر وكل تعديل ملف يطلب موافقة (جرّبناه:
 *    حتى قراءة ملف بـ Get-Content تطلب موافقة). ما نستخدم أي وضع "اسمح بالكل"، ونتحقق من رد codex إنه طبّقها.
 *  - إعدادات config.toml ما نلمسها، والنموذج ما نحدده إلا لو اختاره المستخدم (للـ thread نفسه فقط).
 */

/** رد codex لما thread/resume يشير لجلسة غير موجودة (جرّبناه على 0.162.1: code -32600) */
const RESUME_NOT_FOUND = /no rollout found/i;

/** متغيرات بيئة لمفاتيح API: ما نمررها لـ codex حتى ما يستخدمها بدل اشتراك ChatGPT */
const API_KEY_ENV = /^(OPENAI_API_KEY|CODEX_API_KEY|AZURE_OPENAI_API_KEY)$/i;

/** أحداث معروفة ما نحتاجها (كثيرة ومتكررة، فما نسجّلها) */
const IGNORED = new Set([
  "thread/started",
  "thread/status/changed",
  "thread/name/updated",
  "turn/diff/updated",
  "turn/plan/updated",
  "item/agentMessage/delta",
  "item/plan/delta",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/summaryPartAdded",
  "item/reasoning/textDelta",
  "item/commandExecution/outputDelta",
  "item/commandExecution/terminalInteraction",
  "item/fileChange/outputDelta",
  "item/mcpToolCall/progress",
  "hook/started",
  "hook/completed",
  "account/updated",
  "account/rateLimits/updated",
  "mcpServer/startupStatus/updated",
  "skills/changed",
  "remoteControl/status/changed",
]);

/** تنبيهات من codex نكتبها warn في السجل فقط */
const WARNINGS = new Set(["warning", "configWarning", "deprecationNotice", "guardianWarning", "windows/worldWritableWarning"]);

export const NOT_INSTALLED_MESSAGE = "Codex غير مثبّت على هذا الجهاز. ثبّته من الطرفية بالأمر: npm install -g @openai/codex ثم أرسل رسالتك من جديد.";
export const NEEDS_LOGIN_MESSAGE = "Codex يحتاج تسجيل دخول بحساب ChatGPT. شغّل في الطرفية: codex login ثم أرسل رسالتك من جديد.";
export const API_KEY_MESSAGE =
  "Codex مسجّل دخول بمفتاح API أو بمزوّد آخر، وSeeWork يشغّل Codex باشتراك ChatGPT فقط ولا يستخدم مفاتيح API. شغّل في الطرفية: codex login واختر تسجيل الدخول بـ ChatGPT، ثم أرسل رسالتك من جديد.";
export const POLICY_MESSAGE =
  "Codex ما طبّق وضع الأمان المطلوب (صندوق workspace-write وموافقة على كل أمر وتعديل)، فأوقفته احتياطاً. ممكن إعدادات requirements في Codex تفرض وضعاً ثانياً.";
export const crashMessage = (detail: string) =>
  `توقفت عملية Codex بشكل غير متوقع (${detail}). الطلبات المعلّقة انلغت؛ أرسل رسالة جديدة لتشغيلها من جديد ومتابعة نفس المحادثة.`;

type Usage = Required<Omit<EngineUsage, "costUsd">>;
const zeroUsage = (): Usage => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 });
const sumUsage = (a: Usage, b: Usage): Usage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
  cacheCreationTokens: a.cacheCreationTokens + b.cacheCreationTokens,
});

/** خطأ رسالته موجّهة للمستخدم كما هي (بالعربي) */
class UserFacingError extends Error {}

export interface CodexAdapterOptions {
  /** كيف نشغّل codex app-server؛ يُستبدل في الاختبارات بعملية وهمية */
  launchSpec?: () => LaunchSpec | null;
  /** اسم العميل وإصداره كما يظهر لـ codex */
  clientVersion?: string;
}

/** محوّل Codex: يملك عملية codex app-server واحدة لكل جلسة، تشتغل مع أول رسالة وتنقتل بشجرتها عند الإغلاق */
export class CodexAdapter implements EngineAdapter {
  readonly id = "codex" as const;
  /** Codex باشتراك ChatGPT ما يعطي تكلفة بالدولار؛ التوكنات فقط */
  readonly reportsCost = false;

  private options!: EngineStartOptions;
  private host!: EngineHost;
  private readonly launchSpec: () => LaunchSpec | null;
  private readonly clientVersion: string;

  private proc: ChildProcess | null = null;
  private rpc: RpcConnection | null = null;
  /** يزيد مع كل تشغيل وإيقاف: أي حدث أو رد من تشغيل سابق يُتجاهل */
  private generation = 0;
  /** initialize والحساب والـ thread جاهزين */
  private ready = false;
  /** الـ thread الحالي؛ يبقى بعد موت العملية حتى نستأنفه في التشغيل القادم */
  private threadId: string | undefined;
  private lastReportedId: string | undefined;
  /** الدور الشغّال الحين (من رد turn/start أو حدث turn/started) */
  private turnId: string | null = null;
  /** أرسلنا turn/start وما وصل الرد */
  private turnStarting = false;
  /** أدوار بدأناها في هذا التشغيل؛ أحداث استخدام أدوار ثانية (مثل المستعادة عند الاستئناف) تُعتبر خط الأساس */
  private ourTurns = new Set<string>();
  /** رسائل تنتظر جاهزية العملية، أو ما قدرنا ندخلها في الدور الشغّال فتنتظر نهايته */
  private queued: UserInput[][] = [];
  /** تغييرات الملفات لكل عنصر fileChange (طلب الموافقة يحمل itemId فقط) */
  private fileChanges = new Map<string, FileUpdateChange[]>();
  /** طلبات موافقة معلّقة عند المستخدم؛ نلغيها لو codex حلّها بنفسه أو ماتت العملية */
  private approvals = new Map<string, AbortController>();
  /** سكلز Codex (الاسم ← مساره) من skills/list؛ يحوّل /الاسم في الرسالة لعنصر skill بدل نص */
  private skills = new Map<string, string>();
  /** طلبنا thread/compact/start: الدور اللي يبدأه Codex لحاله (مو من turn/start) نعتبره دورنا */
  private compacting = false;
  /** المستخدم ضغط إيقاف: أي رفض بعدها يُرسل cancel بدل decline وبدون سبب */
  private stopping = false;
  /** آخر رسالة خطأ من codex في الدور الحالي (تظهر لو فشل الدور) */
  private lastError: string | null = null;
  /** الاستخدام: total من codex تراكمي للـ thread كله، فنطرح خط الأساس (ما كان قبل أدوارنا في هذا التشغيل) */
  private baseline: TokenUsageBreakdown | null = null;
  private current = zeroUsage();
  /** ما تجمّع من تشغيلات سابقة (بعد موت العملية) حتى يبقى الاستخدام تراكمياً منذ start() */
  private carried = zeroUsage();
  /** النموذج للأدوار الجاية (undefined = الافتراضي) */
  private model: string | undefined;
  /** تغيّر النموذج والـ thread ما درى بعد: يُمرَّر مع turn/start الجاي (ويثبت للأدوار اللي بعده) */
  private modelPending = false;
  /** قائمة النماذج نجيبها مرة وحدة لكل تشغيل خادم (تحتاج عملية شغّالة) */
  private static modelsFetched = false;
  /** النموذج الافتراضي في قائمة codex */
  private static catalogDefault: string | undefined;

  constructor(opts: CodexAdapterOptions = {}) {
    this.launchSpec = opts.launchSpec ?? (() => codexLaunchSpec());
    this.clientVersion = opts.clientVersion ?? "0.1.0";
  }

  private get log() {
    return this.options.log;
  }

  start(options: EngineStartOptions, host: EngineHost) {
    this.options = options;
    this.host = host;
    this.threadId = options.resumeId;
    this.model = options.model;
  }

  /** يطبّق من الدور الجاي: thread/start أو thread/resume لو العملية ما اشتغلت، وإلا turn/start */
  setModel(model: string | undefined) {
    this.model = model;
    this.modelPending = true;
  }

  send(text: string, attachments: SavedAttachment[]) {
    // /compact أمر للـ thread نفسه (thread/compact/start) مو نص للنموذج
    if (/^\/compact\s*$/i.test(text.trim())) return void this.compact();
    const input = buildInput(text, attachments, this.skills);
    if (!this.proc) {
      this.queued.push(input);
      void this.launch();
    } else if (!this.ready || this.turnStarting) this.queued.push(input);
    else if (this.turnId) void this.steer(input);
    else void this.startTurn(input);
  }

  /**
   * رسالة سكل (/اسم-سكل) تنرسل لـ Codex كعنصر skill بس، فالمرفقات معها كانت تضيع بصمت: نرفضها برسالة واضحة
   * (الواجهة تبقي النص والمرفقات في مربع الكتابة)
   */
  rejectInput(text: string, attachments: number): string | null {
    if (!attachments) return null;
    const name = text.trim().match(/^\/([^\s/]+)(?:\s|$)/)?.[1];
    if (!name || !this.skills.has(name)) return null;
    return `سكل Codex (/${name}) ما ينرسل مع مرفقات. أرسل الأمر بدون مرفقات، وبعدها أرفق الملفات في رسالة ثانية.`;
  }

  /** أوامر Codex الثابتة: اللي يدعمها app-server فعلاً في البروتوكول المولّد (thread/compact/start) */
  static readonly COMPACT: EngineCommand = { name: "compact", description: "تلخيص المحادثة لتوفير السياق" };

  /** ينتظر جاهزية العملية (initialize والحساب والـ thread)؛ false لو فشل التشغيل أو انتهت المهلة */
  private async awaitReady(ms = 20_000): Promise<boolean> {
    if (!this.proc) void this.launch();
    const until = Date.now() + ms;
    while (!this.ready && this.proc && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    return this.ready;
  }

  /** /compact وسكلز Codex (skills/list)؛ فشل الجلب يرجّع الأمر الثابت بس */
  async commands(): Promise<EngineCommand[]> {
    const out: EngineCommand[] = [CodexAdapter.COMPACT];
    if (!(await this.awaitReady()) || !this.rpc) return out;
    try {
      const res = await this.rpc.request<SkillsListResponse>("skills/list", { cwds: [this.options.cwd] } satisfies SkillsListParams);
      this.skills.clear();
      for (const entry of res.data) {
        for (const s of entry.skills) {
          if (!s.enabled || this.skills.has(s.name) || s.name === CodexAdapter.COMPACT.name) continue;
          this.skills.set(s.name, s.path);
          out.push({ name: s.name, description: s.interface?.shortDescription ?? s.shortDescription ?? s.description });
        }
      }
    } catch (err) {
      this.log.warn("تعذّر جلب سكلز Codex", { err });
    }
    return out;
  }

  /** /compact: Codex يبدأ دوراً لحاله لتلخيص الـ thread؛ نبلّغ Session بنهايته مثل أي دور */
  private async compact() {
    if (!(await this.awaitReady()) || !this.rpc || !this.threadId) return void this.host.onTurnDone({ isError: true, errorMessage: "تعذّر بدء التلخيص: Codex مو جاهز." });
    if (this.turnId || this.turnStarting) return void this.host.onTurnDone({ isError: true, errorMessage: "ما يمدي التلخيص والدور شغّال؛ انتظره يخلص." });
    const gen = this.generation;
    this.compacting = true;
    this.stopping = false;
    this.lastError = null;
    try {
      await this.rpc.request("thread/compact/start", { threadId: this.threadId } satisfies ThreadCompactStartParams);
    } catch (err) {
      this.compacting = false;
      if (gen !== this.generation) return;
      this.log.error("تعذّر بدء تلخيص Codex", { err });
      return void this.host.onTurnDone({ isError: true, errorMessage: `تعذّر التلخيص في Codex: ${clip((err as Error).message, 300)}` });
    }
    // لو Codex ما بدأ دوراً خلال لحظات (ما فيه شي يُلخَّص) ما نعلّق الجلسة على "يعمل"
    setTimeout(() => {
      if (gen === this.generation && this.compacting && !this.turnId) {
        this.compacting = false;
        this.host.onTurnDone({ isError: false });
      }
    }, 5000).unref();
  }

  async interrupt() {
    this.stopping = true;
    const { rpc, threadId, turnId } = this;
    if (rpc && threadId && turnId) {
      try {
        await rpc.request<Record<string, never>>("turn/interrupt", { threadId, turnId } satisfies TurnInterruptParams);
        this.log.info("طُلب إيقاف دور Codex");
      } catch (err) {
        this.log.warn("تعذّر إيقاف دور Codex", { err });
      }
      return;
    }
    // ما في دور بعد (العملية تشتغل أو turn/start ما رد): نلغي الرسائل المنتظرة. لو turn/start في الطريق يُوقف أول ما يرد
    if (this.queued.length && !this.turnStarting) {
      this.queued = [];
      this.host.onTurnDone({ isError: false });
    }
  }

  close() {
    if (this.proc) this.log.info("إغلاق عملية Codex");
    this.teardown();
    this.queued = [];
  }

  // ------------------------------------------------------------------ التشغيل

  private async launch() {
    const gen = ++this.generation;
    let spec: LaunchSpec | null;
    try {
      spec = this.launchSpec();
    } catch (err) {
      this.log.error("تعذّر تحديد أمر تشغيل Codex", { err });
      spec = null;
    }
    if (!spec) return this.fail(NOT_INSTALLED_MESSAGE);

    mkdirSync(this.options.uploadsDir, { recursive: true });
    // stdio كله pipe ومحدد صراحةً: ما نورث stdin (stdin الغريب في ويندوز يجمّد العمليات)، وبدون shell
    const child = spawn(spec.file, spec.args, {
      cwd: this.options.cwd,
      env: safeEnv(),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: spec.verbatim,
      // خارج ويندوز: قائد مجموعة حتى نقتل الشجرة كاملة بمعرّفها
      detached: process.platform !== "win32",
    });
    this.proc = child;
    trackProcess(child, spec.file);
    const rpc = new RpcConnection(
      child,
      {
        onNotification: (method, params) => gen === this.generation && this.onNotification(method, params),
        onRequest: (id, method, params) => gen === this.generation && this.onRequest(id, method, params),
      },
      this.log,
    );
    this.rpc = rpc;
    child.stderr?.setEncoding("utf8");
    // stderr من codex: debug لأنه ممكن يحوي جزءاً من المحادثة، وwarn للأسطر الواضح إنها أخطاء
    child.stderr?.on("data", (d: string) => this.log.stderr(stripAnsi(d), undefined, stderrLevel));
    child.on("error", (err) => {
      if (gen !== this.generation) return;
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return this.fail(NOT_INSTALLED_MESSAGE, err);
      this.onExit(gen, err.message);
    });
    child.on("exit", (code, signal) => this.onExit(gen, signal ? `الإشارة ${signal}` : `الكود ${code}`));
    this.log.info(this.threadId ? "شُغّلت عملية Codex لاستئناف جلسة سابقة" : "شُغّلت عملية Codex", { data: { pid: child.pid, engineSessionId: this.threadId } });

    try {
      const init = await rpc.request<InitializeResponse>("initialize", {
        clientInfo: { name: "seework", title: "SeeWork", version: this.clientVersion },
        capabilities: { experimentalApi: false, requestAttestation: false },
      } satisfies InitializeParams);
      const version = init.userAgent.match(/\/(\d+\.\d+\.\d+)/)?.[1];
      if (version && compareVersions(version, MIN_CODEX_VERSION) < 0) {
        throw new UserFacingError(`إصدار Codex المثبّت (${version}) أقدم من أقل إصدار مدعوم (${MIN_CODEX_VERSION}). حدّثه بالأمر: npm install -g @openai/codex@latest`);
      }
      rpc.notify("initialized", {});

      // حالة الدخول بأمر codex الرسمي؛ ما نسجّل البريد أو معرّف الحساب
      const acc = await rpc.request<GetAccountResponse>("account/read", { refreshToken: false } satisfies GetAccountParams);
      if (!acc.account) throw new UserFacingError(NEEDS_LOGIN_MESSAGE);
      if (acc.account.type !== "chatgpt") throw new UserFacingError(API_KEY_MESSAGE);
      this.log.info("Codex جاهز", { data: { version, auth: "chatgpt", plan: acc.account.planType } });

      // المخطّط: صندوق read-only (ما يكتب ولا شي حتى لو انوافق على أمر)
      const readOnly = !!this.options.readOnly;
      const policy = { cwd: this.options.cwd, approvalPolicy: "untrusted", sandbox: readOnly ? "read-only" : "workspace-write" } as const;
      const model = this.model;
      const override = model ? { model } : {};
      let res: ThreadStartResponse | ThreadResumeResponse | null = null;
      if (this.threadId) {
        try {
          res = await rpc.request<ThreadResumeResponse>("thread/resume", { threadId: this.threadId, ...policy, ...override } satisfies ThreadResumeParams);
        } catch (err) {
          const reason = (err as Error).message;
          if (!RESUME_NOT_FOUND.test(reason)) throw err;
          // codex ما لقى الجلسة: نبدأ جديدة في نفس المجلد، والرسائل المنتظرة تنرسل لها
          this.threadId = undefined;
          this.lastReportedId = undefined;
          this.host.onResumeFailed(reason);
        }
      }
      // thread مستأنف بدون نموذج محدد يكمل بنموذجه السابق، فالرجوع للافتراضي يبقى معلّقاً لـ turn/start
      const modelApplied = !!model || !res;
      res ??= await rpc.request<ThreadStartResponse>("thread/start", { ...policy, ...override, ...(this.options.brain ? { developerInstructions: this.options.brain } : {}) } satisfies ThreadStartParams);
      if (gen !== this.generation) return;
      const sandbox = res.sandbox.type;
      if (res.approvalPolicy !== "untrusted" || (readOnly ? sandbox !== "readOnly" : sandbox !== "workspaceWrite" && sandbox !== "readOnly")) {
        this.log.error("Codex رجّع وضع أمان غير المطلوب", { data: { approvalPolicy: JSON.stringify(res.approvalPolicy), sandbox } });
        throw new UserFacingError(POLICY_MESSAGE);
      }
      this.reportThreadId(res.thread.id);
      if (modelApplied && this.model === model) this.modelPending = false;
      this.ready = true;
      void this.fetchModels();
      const pending = this.queued.splice(0);
      if (pending.length) await this.startTurn(pending.flat());
    } catch (err) {
      if (gen !== this.generation) return; // العملية ماتت وانبلّغ عنها في onExit
      if (err instanceof UserFacingError) this.fail(err.message);
      else this.fail(`تعذّر تشغيل Codex: ${(err as Error).message}`, err);
    }
  }

  /** فشل يوقف الجلسة: رسالة عربية للمستخدم، ونقتل العملية، والحالة error */
  private fail(message: string, err?: unknown) {
    this.log.error("فشل تشغيل Codex", { err, data: { message: clip(message, 300) } });
    this.teardown();
    this.queued = [];
    this.host.onError(message);
    this.host.onEnded();
  }

  /** العملية انتهت أو طاحت بدون ما نطلب */
  private onExit(gen: number, detail: string) {
    if (gen !== this.generation) return;
    this.log.error("توقفت عملية Codex بشكل غير متوقع", { data: { detail, pendingApprovals: this.approvals.size } });
    this.teardown();
    this.queued = [];
    this.host.onError(crashMessage(detail));
    this.host.onEnded();
  }

  /** يقتل العملية بشجرتها ويصفّر حالة التشغيل؛ معرّف الـ thread يبقى للاستئناف */
  private teardown() {
    this.generation++;
    const { proc, rpc } = this;
    this.proc = null;
    this.rpc = null;
    this.ready = false;
    this.turnId = null;
    this.turnStarting = false;
    this.stopping = false;
    this.ourTurns.clear();
    this.compacting = false;
    this.fileChanges.clear();
    this.baseline = null;
    this.carried = sumUsage(this.carried, this.current);
    this.current = zeroUsage();
    // الموافقات المعلّقة تنلغي (Session يقفل بطاقاتها كـ "أُلغي")
    for (const ac of this.approvals.values()) ac.abort();
    this.approvals.clear();
    rpc?.close("توقفت عملية Codex");
    if (proc?.pid && proc.exitCode === null && proc.signalCode === null) {
      killTree(proc.pid);
      this.log.info("أُنهيت عملية Codex وأبناؤها", { data: { pid: proc.pid } });
    }
  }

  /** قائمة النماذج من model/list؛ مرة وحدة لكل تشغيل خادم، والفشل ما يأثر على الجلسة */
  private async fetchModels() {
    const { rpc } = this;
    if (CodexAdapter.modelsFetched || !rpc || !this.host.onModels) return;
    CodexAdapter.modelsFetched = true;
    try {
      const models: ModelChoice[] = [];
      let cursor: string | null = null;
      do {
        const res: ModelListResponse = await rpc.request<ModelListResponse>("model/list", { cursor } satisfies ModelListParams);
        for (const m of res.data) {
          if (m.hidden || !MODEL_ID.test(m.model)) continue;
          if (m.isDefault) CodexAdapter.catalogDefault = m.model;
          models.push({ value: m.model, label: m.displayName || m.model });
        }
        cursor = res.nextCursor;
      } while (cursor);
      if (models.length) this.host.onModels([{ value: DEFAULT_MODEL, label: "الافتراضي" }, ...models]);
    } catch (err) {
      CodexAdapter.modelsFetched = false;
      this.log.warn("تعذّر جلب قائمة نماذج Codex", { err });
    }
  }

  /**
   * قائمة النماذج بدون جلسة: عملية app-server قصيرة (initialize ثم model/list) وتنقتل.
   * ليش: بدونها قائمة Codex ما تبان إلا بعد أول جلسة Codex. الفشل يرجّع null وما يأثر على شي.
   */
  static async probeModels(log: ScopedLogger, launchSpec: () => LaunchSpec | null = codexLaunchSpec, timeoutMs = 20_000): Promise<ModelChoice[] | null> {
    if (CodexAdapter.modelsFetched) return null;
    let spec: LaunchSpec | null = null;
    try {
      spec = launchSpec();
    } catch {
      spec = null;
    }
    if (!spec) return null;
    const child = spawn(spec.file, spec.args, { env: safeEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: spec.verbatim, detached: process.platform !== "win32" });
    trackProcess(child, spec.file);
    child.stderr?.resume();
    const rpc = new RpcConnection(child, { onNotification: () => {}, onRequest: (id) => rpc.respondError(id, -32601, "not supported") }, log);
    child.on("error", () => rpc.close("تعذّر تشغيل Codex"));
    child.on("exit", () => rpc.close("انتهت عملية Codex"));
    const timer = setTimeout(() => rpc.close("انتهت مهلة جلب نماذج Codex"), timeoutMs);
    try {
      await rpc.request<InitializeResponse>("initialize", { clientInfo: { name: "seework", title: "SeeWork", version: "0.1.0" }, capabilities: { experimentalApi: false, requestAttestation: false } } satisfies InitializeParams);
      rpc.notify("initialized", {});
      const models: ModelChoice[] = [];
      let cursor: string | null = null;
      do {
        const res: ModelListResponse = await rpc.request<ModelListResponse>("model/list", { cursor } satisfies ModelListParams);
        for (const m of res.data) {
          if (m.hidden || !MODEL_ID.test(m.model)) continue;
          if (m.isDefault) CodexAdapter.catalogDefault = m.model;
          models.push({ value: m.model, label: m.displayName || m.model });
        }
        cursor = res.nextCursor;
      } while (cursor);
      if (!models.length) return null;
      CodexAdapter.modelsFetched = true;
      return [{ value: DEFAULT_MODEL, label: "الافتراضي" }, ...models];
    } catch (err) {
      log.warn("تعذّر جلب قائمة نماذج Codex مسبقاً", { err });
      return null;
    } finally {
      clearTimeout(timer);
      rpc.close("انتهى الفحص");
      if (child.pid) killTree(child.pid);
    }
  }

  /** الرجوع للافتراضي: البروتوكول ما فيه "بدون نموذج" بعد تحديده، فنرسل نموذج إعدادات المستخدم أو افتراضي القائمة */
  private async defaultModel(rpc: RpcConnection): Promise<string | undefined> {
    try {
      const { config } = await rpc.request<ConfigReadResponse>("config/read", { cwd: this.options.cwd } satisfies ConfigReadParams);
      if (config.model) return config.model;
    } catch (err) {
      this.log.warn("تعذّر معرفة نموذج Codex الافتراضي من إعداداته", { err });
    }
    return CodexAdapter.catalogDefault;
  }

  private reportThreadId(id: string) {
    this.threadId = id;
    if (id === this.lastReportedId) return;
    this.lastReportedId = id;
    this.host.onEngineSessionId(id);
  }

  // ------------------------------------------------------------------ الأدوار

  private async startTurn(input: UserInput[]) {
    const { rpc, threadId } = this;
    if (!rpc || !threadId) return;
    const gen = this.generation;
    this.turnStarting = true;
    this.stopping = false;
    this.lastError = null;
    try {
      const { model, modelPending } = this;
      const override = modelPending ? (model ?? (await this.defaultModel(rpc))) : undefined;
      if (gen !== this.generation) return;
      const res = await rpc.request<TurnStartResponse>("turn/start", { threadId, input, ...(override ? { model: override } : {}) } satisfies TurnStartParams);
      if (gen !== this.generation) return;
      if (modelPending && this.model === model) this.modelPending = false;
      this.ourTurns.add(res.turn.id);
      if (res.turn.status === "inProgress") this.turnId ??= res.turn.id;
    } catch (err) {
      if (gen !== this.generation) return;
      this.log.error("تعذّر بدء دور Codex", { err });
      this.host.onTurnDone({ isError: true, errorMessage: `تعذّر بدء الدور في Codex: ${clip((err as Error).message, 300)}` });
      return;
    } finally {
      if (gen === this.generation) this.turnStarting = false;
    }
    // ضغط إيقاف قبل ما يوصل رد turn/start
    if (this.stopping && this.turnId) return void this.interrupt();
    // رسائل وصلت وهو يبدأ: تدخل في نفس الدور
    for (const extra of this.queued.splice(0)) void this.steer(extra);
  }

  /** يضيف رسالة للدور الشغّال؛ لو ما قدر (الدور انتهى للتو) تنتظر وتبدأ دوراً بعده */
  private async steer(input: UserInput[]): Promise<boolean> {
    const { rpc, threadId, turnId } = this;
    if (!rpc || !threadId || !turnId) {
      this.queued.push(input);
      return false;
    }
    try {
      await rpc.request("turn/steer", { threadId, expectedTurnId: turnId, input } satisfies TurnSteerParams);
      return true;
    } catch (err) {
      this.log.debug("تعذّر إضافة رسالة للدور الشغّال؛ تنتظر الدور الجاي", { err });
      this.queued.push(input);
      return false;
    }
  }

  private onTurnCompleted({ turn }: TurnCompletedNotification) {
    if (!this.ourTurns.has(turn.id)) return this.log.debug("نهاية دور ما بدأناه؛ تجاهلتها");
    if (this.turnId === turn.id) this.turnId = null;
    this.compacting = false;
    const failed = turn.status === "failed";
    const interrupted = turn.status === "interrupted";
    this.log.info("انتهى دور Codex", { data: { status: turn.status, durationMs: turn.durationMs ?? undefined } });
    // رسائل (أو سبب رفض) ما لحقت الدور: نكملها في دور جديد ونعتبره امتداداً لنفس الدور عند Session
    if (!failed && !interrupted && this.queued.length) {
      void this.startTurn(this.queued.splice(0).flat());
      return;
    }
    this.queued = [];
    this.stopping = false;
    let errorMessage: string | undefined;
    if (failed) {
      const err = turn.error;
      const raw = clip(err?.message ?? this.lastError ?? "خطأ غير معروف", 400);
      const unauthorized = typeof err?.codexErrorInfo === "string" ? err.codexErrorInfo === "unauthorized" : !!err?.codexErrorInfo && "unauthorized" in err.codexErrorInfo;
      errorMessage = unauthorized ? `${NEEDS_LOGIN_MESSAGE} (${raw})` : `انتهى الدور بخطأ من Codex: ${raw}`;
      this.log.warn("فشل دور Codex", { data: { codexError: raw } });
    }
    this.host.onTurnDone({ usage: sumUsage(this.carried, this.current), isError: failed, errorMessage });
  }

  // ------------------------------------------------------------------ الأحداث

  private onNotification(method: string, params: unknown) {
    switch (method) {
      case "turn/started": {
        const { turn } = params as TurnStartedNotification;
        // الدور اللي بدأناه للتو (الحدث ممكن يسبق رد turn/start)
        if (this.turnStarting || this.compacting || this.ourTurns.has(turn.id)) {
          this.ourTurns.add(turn.id);
          this.turnId = turn.id;
        }
        return;
      }
      case "turn/completed":
        return this.onTurnCompleted(params as TurnCompletedNotification);
      case "item/started":
        return this.onItemStarted((params as ItemStartedNotification).item);
      case "item/completed":
        return this.onItemCompleted((params as ItemCompletedNotification).item);
      case "item/fileChange/patchUpdated": {
        const p = params as FileChangePatchUpdatedNotification;
        this.fileChanges.set(p.itemId, p.changes);
        return;
      }
      case "thread/tokenUsage/updated":
        return this.onUsage(params as ThreadTokenUsageUpdatedNotification);
      case "serverRequest/resolved": {
        // codex حلّ الطلب بنفسه (مثلاً انتهى الدور أو انقطع): نقفل البطاقة كـ "أُلغي"
        const { requestId } = params as ServerRequestResolvedNotification;
        const ac = this.approvals.get(String(requestId));
        if (ac) {
          this.approvals.delete(String(requestId));
          ac.abort();
        }
        return;
      }
      case "error": {
        const { error, willRetry } = params as ErrorNotification;
        this.lastError = error.message;
        this.log.warn("خطأ من Codex", { data: { willRetry, codexError: clip(error.message, 300) } });
        return;
      }
    }
    if (IGNORED.has(method)) return;
    if (WARNINGS.has(method)) {
      const message = (params as { message?: unknown } | null)?.message;
      this.log.warn("تنبيه من Codex", { data: { method, message: typeof message === "string" ? clip(message, 300) : undefined } });
      return;
    }
    this.log.debug("حدث غير معروف من Codex؛ تجاهلته", { data: { method } });
  }

  private onItemStarted(item: ThreadItem) {
    switch (item.type) {
      case "commandExecution":
        return this.host.onToolUse("Shell", commandSummary(item.command, item.commandActions));
      case "fileChange":
        this.fileChanges.set(item.id, item.changes);
        // الواجهة تخفي Edit لأن بطاقة الموافقة تعرض التعديل
        return this.host.onToolUse("Edit", item.changes.map((c) => this.relative(c.path)).join("، "));
      case "mcpToolCall":
        return this.host.onToolUse("MCP", `${item.server}/${item.tool}`);
      case "webSearch":
        return this.host.onToolUse("WebSearch", "query" in item && typeof item.query === "string" ? item.query : "");
    }
  }

  private onItemCompleted(item: ThreadItem) {
    if (item.type === "agentMessage" && item.text.trim()) this.host.onText(item.text);
    else if (item.type === "fileChange") this.fileChanges.delete(item.id);
    // نهاية تنفيذ الأمر (أو رفضه): نفس itemId اللي في طلب الموافقة
    if (item.type === "commandExecution") this.host.onToolDone(item.id, { exitCode: item.exitCode, output: item.aggregatedOutput ?? "", ...(item.durationMs != null ? { durationMs: item.durationMs } : {}), ...(item.exitCode == null && item.status === "failed" ? { failed: true } : {}) });
    else if (item.type === "fileChange") this.host.onToolDone(item.id);
  }

  private onUsage({ turnId, tokenUsage }: ThreadTokenUsageUpdatedNotification) {
    // عند الاستئناف يرسل codex مجاميع الـ thread القديمة قبل أي دور منّا: هذي خط الأساس، ما تنحسب مرة ثانية
    if (!this.ourTurns.has(turnId)) {
      this.baseline = tokenUsage.total;
      return;
    }
    const t = tokenUsage.total;
    const b = this.baseline;
    const sub = (k: keyof TokenUsageBreakdown) => Math.max(0, t[k] - (b?.[k] ?? 0));
    this.current = {
      // inputTokens عند codex يشمل المقروء من الكاش؛ نفصله مثل Claude
      inputTokens: Math.max(0, sub("inputTokens") - sub("cachedInputTokens")),
      cacheReadTokens: sub("cachedInputTokens"),
      cacheCreationTokens: sub("cacheWriteInputTokens"),
      outputTokens: sub("outputTokens"),
    };
  }

  // ------------------------------------------------------------------ طلبات الموافقة

  private onRequest(id: RequestId, method: string, params: unknown) {
    if (method === "item/commandExecution/requestApproval") return void this.onCommandApproval(id, params as CommandExecutionRequestApprovalParams);
    if (method === "item/fileChange/requestApproval") return void this.onFileApproval(id, params as FileChangeRequestApprovalParams);
    // أي طلب ثاني (أسئلة للمستخدم، صلاحيات إضافية، MCP…) ما ندعمه: نرد بخطأ حتى ما يعلق codex بانتظارنا
    this.log.debug("طلب غير مدعوم من Codex؛ رددت بخطأ", { data: { method } });
    this.rpc?.respondError(id, -32601, `SeeWork does not support ${method}`);
  }

  private async onCommandApproval(id: RequestId, p: CommandExecutionRequestApprovalParams) {
    const cwd = p.cwd ?? this.options.cwd;
    const description = [p.kind === "writeStdin" ? "إدخال لطرفية شغّالة" : "", `المجلد: ${cwd}`, p.reason ?? ""].filter(Boolean).join(" — ");
    await this.ask<CommandExecutionApprovalDecision>(id, p.turnId, "تشغيل الأمر", (signal) => ({
      kind: "tool",
      tool: "Shell",
      // الأمر الفعلي كما سيُنفَّذ (مو الملخّص)، حتى يعرف المستخدم بالضبط على وش يوافق
      input: { command: p.command ?? "", cwd, description },
      callId: p.itemId,
      signal,
    }));
  }

  private async onFileApproval(id: RequestId, p: FileChangeRequestApprovalParams) {
    const changes = this.fileChanges.get(p.itemId);
    if (!changes?.length) {
      // ما نعرف وش التغيير، فما نقدر نعرضه: نرفض بدل ما نوافق على شي ما شافه المستخدم
      this.log.warn("طلب تعديل من Codex بدون تغييرات معروفة؛ رفضته", { data: { itemId: p.itemId } });
      this.rpc?.respond(id, { decision: "decline" } satisfies { decision: FileChangeApprovalDecision });
      return;
    }
    const files: EditProposal[] = changes.map((c) => {
      const base = { filePath: c.path, ...(c.kind.type === "update" && c.kind.move_path ? { movePath: c.kind.move_path } : {}) };
      // add: diff = المحتوى كاملاً، delete: المحتوى المحذوف، update: unified diff (جرّبناه على 0.162.1)
      if (c.kind.type === "add") return { ...base, change: "content", after: c.diff };
      if (c.kind.type === "delete") return { ...base, change: "delete" };
      return { ...base, change: "patch", diff: c.diff };
    });
    await this.ask<FileChangeApprovalDecision>(id, p.turnId, "تعديل الملفات", (signal) => ({ kind: "edit", files, callId: p.itemId, signal }));
  }

  /**
   * يعرض الطلب على المستخدم عبر Session وينتظر قراره، ثم يرد على codex.
   * الموافقة accept فقط (مو acceptForSession: كل طلب يرجع للمستخدم).
   * الرفض: بروتوكول codex ما فيه رسالة مع decline، فنرسل السبب كرسالة مستخدم داخل نفس الدور (turn/steer)
   * قبل الرفض مباشرة، فيقرأه النموذج مع نتيجة الرفض. وبعد زر الإيقاف نرد cancel بدون سبب.
   */
  private async ask<D extends string | object>(id: RequestId, turnId: string, what: string, build: (signal: AbortSignal) => ApprovalRequest) {
    const gen = this.generation;
    const key = String(id);
    const ac = new AbortController();
    this.approvals.set(key, ac);
    const decision = await this.host.requestApproval(build(ac.signal));
    this.approvals.delete(key);
    // العملية ماتت، أو codex حلّ الطلب بنفسه: ما نرد على شي
    if (gen !== this.generation || ac.signal.aborted) return;
    const rpc = this.rpc!;
    if (decision.approved) return rpc.respond(id, { decision: "accept" as D });
    if (this.stopping) return rpc.respond(id, { decision: "cancel" as D });
    const reason = `رفض المستخدم ${what}. السبب: ${decision.reason}`;
    const input: UserInput[] = [{ type: "text", text: reason, text_elements: [] }];
    if (this.turnId === turnId) await this.steer(input);
    else this.queued.push(input);
    if (gen !== this.generation) return;
    rpc.respond(id, { decision: "decline" as D });
  }

  /** مسار نسبي لمجلد المشروع للعرض فقط */
  private relative(p: string) {
    const rel = path.relative(this.options.cwd, p);
    return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : p;
  }
}

/** نص الرسالة مع المرفقات: الصور كـ localImage، والباقي مسارات يقرأها Codex بنفسه */
/** /اسم-سكل [نص]: عنصر skill مع نص يحمل الإشارة له ($اسم) مثل ما تسوي واجهة Codex؛ غير كذا null (نص عادي) */
function skillInput(text: string, skills: Map<string, string>): UserInput[] | null {
  const m = text.match(/^\/([^\s/]+)(?:\s+([\s\S]*))?$/);
  const path = m && skills.get(m[1]);
  if (!m || !path) return null;
  const rest = m[2]?.trim();
  return [{ type: "text", text: rest ? `$${m[1]} ${rest}` : `$${m[1]}`, text_elements: [] }, { type: "skill", name: m[1], path }];
}

function buildInput(text: string, attachments: SavedAttachment[], skills: Map<string, string> = new Map()): UserInput[] {
  const asSkill = skillInput(text.trim(), skills);
  if (asSkill) return asSkill;
  const images = attachments.filter((a) => a.mime.startsWith("image/"));
  const others = attachments.filter((a) => !a.mime.startsWith("image/"));
  let body = text;
  if (others.length) body += `\n\nأرفق المستخدم هذه الملفات (اقرأها):\n${others.map((a) => `- ${a.path}`).join("\n")}`;
  return [{ type: "text", text: body, text_elements: [] }, ...images.map((a): UserInput => ({ type: "localImage", path: a.path }))];
}

/** ملخص الأمر للسطر في المحادثة: الأوامر كما حللها codex (بدون غلاف powershell)، وإلا الأمر نفسه */
function commandSummary(command: string, actions: { command: string }[] | null | undefined): string {
  const parsed = actions?.map((a) => a.command).filter(Boolean).join(" ; ");
  return clip(parsed || command, 160);
}

/** بيئة العملية بدون مفاتيح API (أسماء متغيرات البيئة في ويندوز ما تفرّق بين الحروف) */
function safeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!API_KEY_ENV.test(k)) env[k] = v;
  return env;
}
