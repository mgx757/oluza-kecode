import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { ASK_TOOL, DEFAULT_MODEL, isReasoningEffort, MODEL_ID, type EngineCommand, type PlanLimit, type ReasoningEffort, type SkillSource } from "@seework/shared";
import { clip, stderrLevel, stripAnsi } from "../log.js";
import { imagesIn, outputText } from "./outputText.js";
import { killTree } from "./check.js";
import { killProcessTree, trackProcess } from "../procs.js";
import { codexDelegateConfig, codexUserMcp, mcpToolApproval } from "./codex-mcp.js";
import type { McpServerElicitationRequestParams } from "./codex-protocol/v2/McpServerElicitationRequestParams.js";
import { CODEX_PLAN_POLICY_ERROR, codexPlanArgs, codexPlanConfig, codexSubagentArgs, verifyCodexSubagentsDisabled, verifyPlanMcp } from "./codex-plan.js";
import { SUBAGENT_POLICY_DENIED } from "./subagent-policy.js";
import type { CollaborationMode } from "./codex-protocol/CollaborationMode.js";
import type { ToolRequestUserInputParams } from "./codex-protocol/v2/ToolRequestUserInputParams.js";
import type { ToolRequestUserInputResponse } from "./codex-protocol/v2/ToolRequestUserInputResponse.js";
import { codexLaunchSpec, RpcConnection, type LaunchSpec } from "./codex-rpc.js";
import { compareVersions, MIN_CODEX_DELEGATE_VERSION, MIN_CODEX_VERSION } from "./versions.js";
import type { RequestId } from "./codex-protocol/RequestId.js";
import type { InitializeParams } from "./codex-protocol/InitializeParams.js";
import type { InitializeResponse } from "./codex-protocol/InitializeResponse.js";
import type { ModelListResponse } from "./codex-protocol/v2/ModelListResponse.js";
import type { Model } from "./codex-protocol/v2/Model.js";
import type { CommandExecutionApprovalDecision } from "./codex-protocol/v2/CommandExecutionApprovalDecision.js";
import type { CommandExecutionRequestApprovalParams } from "./codex-protocol/v2/CommandExecutionRequestApprovalParams.js";
import type { ErrorNotification } from "./codex-protocol/v2/ErrorNotification.js";
import type { FileChangeApprovalDecision } from "./codex-protocol/v2/FileChangeApprovalDecision.js";
import type { FileChangePatchUpdatedNotification } from "./codex-protocol/v2/FileChangePatchUpdatedNotification.js";
import type { FileChangeRequestApprovalParams } from "./codex-protocol/v2/FileChangeRequestApprovalParams.js";
import type { FileUpdateChange } from "./codex-protocol/v2/FileUpdateChange.js";
import type { GetAccountParams } from "./codex-protocol/v2/GetAccountParams.js";
import type { GetAccountResponse } from "./codex-protocol/v2/GetAccountResponse.js";
import type { ItemCompletedNotification } from "./codex-protocol/v2/ItemCompletedNotification.js";
import type { AgentMessageDeltaNotification } from "./codex-protocol/v2/AgentMessageDeltaNotification.js";
import type { ItemStartedNotification } from "./codex-protocol/v2/ItemStartedNotification.js";
import type { ServerRequestResolvedNotification } from "./codex-protocol/v2/ServerRequestResolvedNotification.js";
import type { ThreadItem } from "./codex-protocol/v2/ThreadItem.js";
import type { SkillsListParams } from "./codex-protocol/v2/SkillsListParams.js";
import type { SkillsListResponse } from "./codex-protocol/v2/SkillsListResponse.js";
import type { SkillMetadata } from "./codex-protocol/v2/SkillMetadata.js";
import type { ThreadCompactStartParams } from "./codex-protocol/v2/ThreadCompactStartParams.js";
import type { ThreadForkParams } from "./codex-protocol/v2/ThreadForkParams.js";
import type { ThreadForkResponse } from "./codex-protocol/v2/ThreadForkResponse.js";
import type { ThreadResumeParams } from "./codex-protocol/v2/ThreadResumeParams.js";
import type { ThreadResumeResponse } from "./codex-protocol/v2/ThreadResumeResponse.js";
import type { ThreadStartParams } from "./codex-protocol/v2/ThreadStartParams.js";
import type { ThreadStartResponse } from "./codex-protocol/v2/ThreadStartResponse.js";
import type { ThreadStartedNotification } from "./codex-protocol/v2/ThreadStartedNotification.js";
import type { ThreadTokenUsageUpdatedNotification } from "./codex-protocol/v2/ThreadTokenUsageUpdatedNotification.js";
import type { TokenUsageBreakdown } from "./codex-protocol/v2/TokenUsageBreakdown.js";
import type { TurnCompletedNotification } from "./codex-protocol/v2/TurnCompletedNotification.js";
import type { TurnInterruptParams } from "./codex-protocol/v2/TurnInterruptParams.js";
import type { TurnStartedNotification } from "./codex-protocol/v2/TurnStartedNotification.js";
import type { TurnStartParams } from "./codex-protocol/v2/TurnStartParams.js";
import type { TurnStartResponse } from "./codex-protocol/v2/TurnStartResponse.js";
import type { TurnSteerParams } from "./codex-protocol/v2/TurnSteerParams.js";
import type { UserInput } from "./codex-protocol/v2/UserInput.js";
import type { AccountRateLimitsUpdatedNotification } from "./codex-protocol/v2/AccountRateLimitsUpdatedNotification.js";
import type { GetAccountRateLimitsParams } from "./codex-protocol/v2/GetAccountRateLimitsParams.js";
import type { GetAccountRateLimitsResponse } from "./codex-protocol/v2/GetAccountRateLimitsResponse.js";
import type { RateLimitSnapshot } from "./codex-protocol/v2/RateLimitSnapshot.js";
import type { RateLimitWindow } from "./codex-protocol/v2/RateLimitWindow.js";
import type { ApprovalRequest, EditProposal, EngineAdapter, EngineHost, EngineStartOptions, EngineUsage, SavedAttachment } from "./types.js";
import { loadProjectInstructions } from "./instructions.js";
import { commandName, commandText } from "./command-metadata.js";
import { partialCommand } from "../fileReads.js";
import { withVars } from "../projectSecrets.js";
import type { ConfigReadResponse } from "./codex-protocol/v2/ConfigReadResponse.js";
import { codexLaunchAuth, type CodexLaunchAuth } from "../codexAuth.js";
import type { LoginAccountParams } from "./codex-protocol/v2/LoginAccountParams.js";
import type { LoginAccountResponse } from "./codex-protocol/v2/LoginAccountResponse.js";

/**
 * محوّل Codex عبر `codex app-server`: نفس البروتوكول اللي تستخدمه إضافة Codex الرسمية في VS Code
 * (JSON-RPC سطراً سطراً على stdio). الأنواع مولّدة من codex نفسه (codex-protocol، انظر versions.ts).
 *
 * الأمان:
 *  - المصادقة: تسجيل دخول ChatGPT اللي سواه المستخدم بنفسه (codex login)، أو مفتاح API حفظه في إعدادات SeeWork
 *    (codexAuth.ts) نرسله عبر stdin لذاكرة العملية بس. ما نقرأ أي ملف بيانات دخول، ونشيل مفاتيح API من بيئة العملية،
 *    ونرفض التشغيل لو طريقة الدخول الفعلية غير اللي اختارها المستخدم.
 *  - الصلاحيات: صندوق workspace-write وسياسة untrusted: كل أمر وكل تعديل ملف يطلب موافقة (جرّبناه:
 *    حتى قراءة ملف بـ Get-Content تطلب موافقة). ما نستخدم أي وضع "اسمح بالكل"، ونتحقق من رد codex إنه طبّقها.
 *  - النموذج وإعدادات config.toml ما نلمسها: نترك الافتراضي حق المستخدم.
 */

/** رد codex لما thread/resume يشير لجلسة غير موجودة (جرّبناه على 0.162.1: code -32600) */
const RESUME_NOT_FOUND = /no rollout found/i;

/** متغيرات بيئة لمفاتيح API: ما نمررها لـ codex حتى ما يستخدمها بدل اشتراك ChatGPT */
const API_KEY_ENV = /^(OPENAI_API_KEY|CODEX_API_KEY|AZURE_OPENAI_API_KEY)$/i;
/** يغيّر العنوان اللي يروح له المفتاح */
const BASE_URL_ENV = /^OPENAI_(BASE_URL|API_BASE)$/i;
/** بيانات الدخول في ذاكرة العملية بس: ما تقرا auth.json ولا تكتبه (جرّبناه على 0.174.0) */
const KEY_IN_MEMORY = ["-c", 'cli_auth_credentials_store="ephemeral"'];

/** أحداث معروفة ما نحتاجها (كثيرة ومتكررة، فما نسجّلها) */
const IGNORED = new Set([
  "thread/started",
  "thread/status/changed",
  "thread/name/updated",
  "turn/diff/updated",
  "turn/plan/updated",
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
  "mcpServer/startupStatus/updated",
  "skills/changed",
  "remoteControl/status/changed",
]);

/** تنبيهات من codex نكتبها warn في السجل فقط */
/**
 * ساندبوكس ويندوز في Codex رفض تشغيل الطرفية (CreateProcessAsUserW: Access is denied). يصير غالباً لما
 * PowerShell مثبّت من متجر مايكروسوفت (WindowsApps) والساندبوكس unelevated: مستخدم الساندبوكس ما يقدر يشغّله.
 * Codex يكتب الخطأ في stderr بس، والوكيل يكمل بدون أوامر، فنبيّن السبب والحل مرة وحدة في الجلسة
 */
export const SANDBOX_SHELL_FAILURE = /CreateProcessAsUserW failed: 5\b/;
export const SANDBOX_SHELL_NOTICE =
  "تعذّر على Codex تشغيل أوامر الطرفية: رفض ساندبوكس ويندوز تشغيل الصدفة (Access is denied)، فسيكمل الوكيل بأدوات التعديل بدون أوامر. " +
  "السبب غالباً هو PowerShell المثبّت من متجر مايكروسوفت. الحل: ثبّته من winget (winget install --id Microsoft.PowerShell --source winget)، " +
  'أو غيّر وضع الساندبوكس في ~/.codex/config.toml إلى sandbox = "elevated" تحت [windows].';

const WARNINGS = new Set(["warning", "configWarning", "deprecationNotice", "guardianWarning", "windows/worldWritableWarning"]);

export const NOT_INSTALLED_MESSAGE = "Codex غير مثبّت على هذا الجهاز. ثبّته من الطرفية بالأمر: npm install -g @openai/codex ثم أرسل رسالتك من جديد.";
export const NEEDS_LOGIN_MESSAGE = "يحتاج Codex إلى تسجيل دخول بحساب ChatGPT. شغّل في الطرفية: codex login ثم أرسل رسالتك من جديد.";
export const API_KEY_MESSAGE =
  "Codex مسجّل الدخول بمفتاح API أو بمزوّد آخر، وأنت اخترت حساب ChatGPT. احفظ مفتاحك في إعدادات Codex داخل SeeWork واختر «مفتاح API»، أو شغّل في الطرفية: codex login واختر تسجيل الدخول بـ ChatGPT، ثم أرسل رسالتك من جديد.";
export const NO_KEY_MESSAGE = "لا يوجد مفتاح API محفوظ لـ Codex. افتح إعدادات Codex وأدخل المفتاح، أو اختر حساب ChatGPT.";
export const KEY_REJECTED_MESSAGE = "رفض OpenAI المفتاح المحفوظ (invalid api key). احفظ مفتاحاً صحيحاً من إعدادات Codex.";
export const KEY_REDIRECT_MESSAGE =
  "إعدادات Codex توجّه الطلبات إلى مزوّد أو عنوان غير OpenAI، فلم يُرسل المفتاح. احذف model_provider وopenai_base_url من config.toml، أو اختر حساب ChatGPT.";
export const POLICY_MESSAGE =
  "لم يطبّق Codex وضع الأمان المطلوب (صندوق workspace-write وموافقة على كل أمر وتعديل)، فأُوقف احتياطاً. قد تفرض إعدادات requirements في Codex وضعاً آخر.";
export const crashMessage = (detail: string) =>
  `توقفت عملية Codex بشكل غير متوقع (${detail}). أُلغيت الطلبات المعلّقة؛ أرسل رسالة جديدة لتشغيلها من جديد ومتابعة المحادثة نفسها.`;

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
  /** طريقة الاتصال وقت كل تشغيل؛ الافتراضي اختيار المستخدم في الإعدادات */
  auth?: () => CodexLaunchAuth;
}

/** المفتاح يروح لـ OpenAI بس: إعدادات المستخدم أو المشروع ممكن توجّه الطلبات لعنوان ثاني */
export function redirectsKey(config: Record<string, unknown>): boolean {
  const provider = config.model_provider;
  const custom = config.model_providers as Record<string, unknown> | null | undefined;
  return (provider != null && provider !== "openai") || config.openai_base_url != null || (!!custom && typeof custom === "object" && "openai" in custom);
}

/** خطأ اتصال بدون رد من الخادم. كود HTTP موجود = الخادم رد ورفض، وهذا مو انقطاع شبكة */
export function codexConnectionLost(info: unknown): boolean {
  if (!info || typeof info !== "object") return false;
  return ["httpConnectionFailed", "responseStreamConnectionFailed", "responseStreamDisconnected", "responseTooManyFailedAttempts"].some((k) => {
    const detail = (info as Record<string, { httpStatusCode?: number | null } | undefined>)[k];
    return !!detail && detail.httpStatusCode == null;
  });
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
  private readonly auth: () => CodexLaunchAuth;
  /** طريقة الاتصال في التشغيل الحالي */
  private usesKey = false;
  /** تغيّرت طريقة الاتصال والدور شغّال: العملية تتجدد مع الرسالة الجاية */
  private authStale = false;

  private proc: ChildProcess | null = null;
  private rpc: RpcConnection | null = null;
  /** يزيد مع كل تشغيل وإيقاف: أي حدث أو رد من تشغيل سابق يُتجاهل */
  private generation = 0;
  /** initialize والحساب والـ thread جاهزين */
  private ready = false;
  /** الـ thread الحالي؛ يبقى بعد موت العملية حتى نستأنفه في التشغيل القادم */
  private threadId: string | undefined;
  /** محادثة مستوردة: أول تشغيل يفرّع منها بدل ما يكتب فيها */
  private forkFrom: string | undefined;
  private lastReportedId: string | undefined;
  /** الدور الشغّال الحين (من رد turn/start أو حدث turn/started) */
  private turnId: string | null = null;
  private collaboration?: CollaborationMode;
  private modelId?: string;
  private defaultModelId?: string;
  private modelCatalog?: Model[];
  private proposedPlan?: string;
  /** أرسلنا turn/start وما وصل الرد */
  private turnStarting = false;
  /** أدوار بدأناها في هذا التشغيل؛ أحداث استخدام أدوار ثانية (مثل المستعادة عند الاستئناف) تُعتبر خط الأساس */
  private ourTurns = new Set<string>();
  /**
   * آخر دور انتهى (turn/completed). رد turn/start ممكن يوصل في نفس الـ chunk مع الدور كامل، فاستكماله (microtask)
   * يشتغل بعد ما انتهى الدور: بدونه يرجّع turnId لدور خلص، والرسالة الجاية تروح توجيه له وتعلق في الانتظار
   */
  private finishedTurn: string | null = null;
  /** الرد اللي ينكتب الحين (معرّف جديد = نص جديد) */
  private streamingItem: string | null = null;
  /** رسائل تنتظر جاهزية العملية، أو ما قدرنا ندخلها في الدور الشغّال فتنتظر نهايته */
  /** Codex يعيد الاتصال بعد انقطاع؛ أول حدث من الدور يعني إنه رجع */
  private reconnecting = false;
  private queued: UserInput[][] = [];
  /** تغييرات الملفات لكل عنصر fileChange (طلب الموافقة يحمل itemId فقط) */
  private fileChanges = new Map<string, FileUpdateChange[]>();
  /** طلبات موافقة معلّقة عند المستخدم؛ نلغيها لو codex حلّها بنفسه أو ماتت العملية */
  private approvals = new Map<RequestId, { controller: AbortController; cancel?: () => void }>();
  /** Skills Codex (الاسم ← مساره) من skills/list؛ يحوّل /الاسم في الرسالة لعنصر skill بدل نص */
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
  /** آخر حدود معروفة (من account/rateLimits/read، وتندمج فيها تحديثات account/rateLimits/updated) */
  private rateLimits: { byId: Map<string, RateLimitSnapshot> } | null = null;

  constructor(opts: CodexAdapterOptions = {}) {
    this.launchSpec = opts.launchSpec ?? (() => codexLaunchSpec());
    this.clientVersion = opts.clientVersion ?? "0.1.0";
    this.auth = opts.auth ?? codexLaunchAuth;
  }

  private get log() {
    return this.options.log;
  }

  start(options: EngineStartOptions, host: EngineHost) {
    this.options = options;
    this.host = host;
    this.threadId = options.resumeId;
    this.forkFrom = options.fork ? options.resumeId : undefined;
  }

  setEffort(effort: ReasoningEffort | null) {
    this.options.effort = effort;
  }

  setModel(model: string | undefined) {
    if (model && this.modelCatalog && !this.modelCatalog.some((entry) => entry.model === model)) {
      throw new UserFacingError("Model unavailable");
    }
    this.options.model = model;
  }

  private get effectiveModel() {
    const id = this.options.model ?? this.defaultModelId ?? this.modelId;
    return this.modelCatalog?.find((model) => model.model === id || model.id === id);
  }

  effortOptions() {
    if (!this.modelCatalog) return undefined;
    return this.effectiveModel?.supportedReasoningEfforts?.map((level) => level.reasoningEffort).filter(isReasoningEffort) ?? [];
  }

  async loadEffortOptions() {
    await this.loadModels();
    this.host.onEffortOptionsChanged?.();
  }

  async loadModels() {
    if (!(await this.awaitReady()) || !this.rpc) throw new Error("Codex غير جاهز.");
    if (this.modelCatalog) return this.publishModels();
    const rpc = this.rpc;
    const models = await this.listModels(rpc);
    if (rpc !== this.rpc) return;
    this.setCatalog(models);
  }

  private setCatalog(models: Model[]) {
    this.modelCatalog = models;
    this.defaultModelId = models.find((entry) => entry.isDefault)?.model ?? this.defaultModelId;
    this.publishModels();
  }

  private publishModels() {
    const models = [...new Map(this.modelCatalog?.map((entry) => [entry.model, entry] as const)).values()];
    const fallback = models.find((entry) => entry.isDefault);
    this.host.onModels?.([
      { value: DEFAULT_MODEL, label: fallback ? `${fallback.displayName || fallback.model} (الافتراضي)` : "الافتراضي", resolved: fallback?.model },
      ...models.map((entry) => ({ value: entry.model, label: entry.displayName || entry.model, description: entry.description, resolved: entry.model })),
    ]);
  }

  private async listModels(rpc: RpcConnection) {
    const models: Model[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const catalog = await rpc.request<ModelListResponse>("model/list", { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) });
      models.push(...catalog.data.filter((model) => !model.hidden && typeof model.model === "string" && MODEL_ID.test(model.model)));
      cursor = catalog.nextCursor ?? undefined;
      if (!cursor || seen.has(cursor)) break;
      seen.add(cursor);
    } while (cursor);
    return models;
  }

  private turnEffort() {
    const selected = this.options.effort;
    const levels = this.effortOptions();
    if (selected === undefined || !levels?.length) return undefined;
    if (selected && levels.includes(selected)) return selected;
    const defaultEffort = this.effectiveModel?.defaultReasoningEffort;
    return isReasoningEffort(defaultEffort) && levels.includes(defaultEffort) ? defaultEffort : undefined;
  }

  async setPlanMode(enabled: boolean) {
    const child = this.proc;
    this.teardown(false);
    if (child?.pid && child.exitCode === null && child.signalCode === null) await killProcessTree(child.pid);
    this.queued = [];
    this.skills.clear();
    this.options.planMode = enabled;
  }

  send(text: string, attachments: SavedAttachment[]) {
    // /compact أمر للـ thread نفسه (thread/compact/start) مو نص للنموذج
    if (/^\/compact\s*$/i.test(text.trim())) return void this.compact();
    if (this.authStale) void this.credentialsChanged();
    const input = buildInput(text, attachments, this.skills);
    if (!this.proc) {
      this.queued.push(input);
      void this.launch();
    } else if (!this.ready || this.turnStarting) this.queued.push(input);
    else if (this.turnId) void this.steerInput(input);
    else void this.startTurn(input);
  }

  /** توجيه من الجلسة: turn/steer على الدور الشغّال بس؛ الفشل يرجع false بدون ما نحفظها لدور جاي (الجلسة ترجعها للانتظار) */
  async steer(text: string, attachments: SavedAttachment[]): Promise<boolean> {
    if (/^\/compact\s*$/i.test(text.trim())) return false;
    const { rpc, threadId, turnId } = this;
    if (!rpc || !threadId || !turnId || !this.ready || this.turnStarting || this.stopping) return false;
    try {
      await rpc.request("turn/steer", { threadId, expectedTurnId: turnId, input: buildInput(text, attachments, this.skills) } satisfies TurnSteerParams);
      return true;
    } catch (err) {
      this.log.debug("رفض Codex التوجيه؛ تعود الرسالة إلى الانتظار", { err });
      return false;
    }
  }

  /**
   * رسالة سكل (/اسم-سكل) تنرسل لـ Codex كعنصر skill بس، فالمرفقات معها كانت تضيع بصمت: نرفضها برسالة واضحة
   * (الواجهة تبقي النص والمرفقات في مربع الكتابة)
   */
  rejectInput(text: string, attachments: number): string | null {
    if (!attachments) return null;
    const name = text.trim().match(/^\/([^\s/]+)(?:\s|$)/)?.[1];
    if (!name || !this.skills.has(name)) return null;
    return `لا يمكن إرسال مهارة Codex (/${name}) مع مرفقات. أرسل الأمر بدون مرفقات، ثم أرفق الملفات في رسالة أخرى.`;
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

  /** /compact وSkills Codex (skills/list)؛ فشل الجلب يرجّع الأمر الثابت بس */
  async commands(): Promise<EngineCommand[]> {
    const out: EngineCommand[] = [CodexAdapter.COMPACT];
    if (!(await this.awaitReady()) || !this.rpc) return out;
    try {
      const res = await this.rpc.request<SkillsListResponse>("skills/list", { cwds: [this.options.cwd] } satisfies SkillsListParams);
      this.skills.clear();
      for (const entry of res.data) {
        for (const s of entry.skills) {
          const name = commandName(s?.name);
          if (!name || s.enabled !== true || name !== s.name
            || typeof s.path !== "string" || !s.path || this.skills.has(s.name) || s.name === CodexAdapter.COMPACT.name) continue;
          this.skills.set(s.name, s.path);
          out.push({
            name: s.name,
            description: commandText(s.interface?.shortDescription ?? s.shortDescription ?? s.description),
            skill: { provider: "codex", source: codexSkillSource(s) },
          });
        }
      }
    } catch (err) {
      this.log.warn("تعذّر جلب مهارات Codex", { err });
    }
    return out;
  }

  /**
   * حدود خطة ChatGPT كما يبلّغ عنها Codex (account/rateLimits/read): كل نافذة باسمها وطولها ونسبة استخدامها ووقت تجددها.
   * فشل القراءة يرجّع آخر قيم معروفة لو عندنا، وإلا يرمي.
   */
  async planUsage(): Promise<{ subscription: string | null; limits: PlanLimit[] } | null> {
    if (!(await this.awaitReady()) || !this.rpc) {
      if (this.rateLimits) return codexPlan([...this.rateLimits.byId.values()]);
      throw new Error("Codex غير جاهز.");
    }
    // مفتاح API ينحسب بالاستهلاك، ما له حدود خطة
    if (this.usesKey) return null;
    try {
      const res = await this.rpc.request<GetAccountRateLimitsResponse>("account/rateLimits/read", { excludeResetCreditDetails: true } satisfies GetAccountRateLimitsParams);
      const byId = new Map<string, RateLimitSnapshot>();
      const multi = res.rateLimitsByLimitId ? Object.entries(res.rateLimitsByLimitId).filter((e): e is [string, RateLimitSnapshot] => !!e[1]) : [];
      if (multi.length) for (const [k, v] of multi) byId.set(k, v);
      else byId.set(res.rateLimits.limitId ?? "codex", res.rateLimits);
      this.rateLimits = { byId };
      return codexPlan([...byId.values()]);
    } catch (err) {
      if (this.rateLimits) return codexPlan([...this.rateLimits.byId.values()]);
      throw err;
    }
  }

  /** تحديث جزئي: القيم الموجودة تندمج فوق آخر لقطة لنفس الحد؛ الفارغة ما تمسح المعروف */
  private onRateLimits({ rateLimits: u }: AccountRateLimitsUpdatedNotification) {
    const key = u.limitId ?? "codex";
    const byId = this.rateLimits?.byId ?? new Map<string, RateLimitSnapshot>();
    const prev = byId.get(key);
    byId.set(key, prev ? { ...prev, ...Object.fromEntries(Object.entries(u).filter(([, v]) => v !== null && v !== undefined)) } : u);
    this.rateLimits = { byId };
  }

  /** /compact: Codex يبدأ دوراً لحاله لتلخيص الـ thread؛ نبلّغ Session بنهايته مثل أي دور */
  private async compact() {
    if (!(await this.awaitReady()) || !this.rpc || !this.threadId) return void this.host.onTurnDone({ isError: true, errorMessage: "تعذّر بدء التلخيص: Codex غير جاهز." });
    if (this.turnId || this.turnStarting) return void this.host.onTurnDone({ isError: true, errorMessage: "لا يمكن التلخيص والدور قيد التشغيل؛ انتظر حتى ينتهي." });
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
    // Resolve SeeWork's requests first, in RPC write order.
    for (const [id, approval] of this.approvals) {
      if (!approval.cancel) continue;
      this.approvals.delete(id);
      approval.controller.abort();
      approval.cancel();
    }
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

  /** تغيّر المفتاح أو طريقة الاتصال: الرسالة الجاية تشغّل Codex بالجديد. وسط الدور نتركه يخلص */
  async credentialsChanged() {
    if (!this.proc) return;
    if (!this.ready || this.turnId || this.turnStarting || this.compacting) return void (this.authStale = true);
    this.teardown();
    this.rateLimits = null;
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
    const auth = this.auth();
    this.usesKey = auth.mode === "apiKey";
    if (auth.mode === "apiKey" && !auth.key) return this.fail(NO_KEY_MESSAGE);

    mkdirSync(this.options.uploadsDir, { recursive: true });
    // stdio كله pipe ومحدد صراحةً: ما نورث stdin (stdin الغريب في ويندوز يجمّد العمليات)، وبدون shell
    const planning = this.options.planMode === true;
    if (spec.verbatim) return this.fail(planning ? CODEX_PLAN_POLICY_ERROR : SUBAGENT_POLICY_DENIED);
    const child = spawn(spec.file, [...spec.args, ...(planning ? codexPlanArgs : codexSubagentArgs), ...(this.usesKey ? KEY_IN_MEMORY : [])], {
      cwd: this.options.cwd,
      env: { ...withVars(safeEnv(this.usesKey), this.options.projectEnv?.() ?? {}), ...(process.versions.electron && spec.file === process.execPath ? { ELECTRON_RUN_AS_NODE: "1" } : {}) },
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
    child.stderr?.on("data", (d: string) => {
      this.log.stderr(stripAnsi(d), undefined, stderrLevel);
      if (gen === this.generation && SANDBOX_SHELL_FAILURE.test(d)) this.host.onNotice?.(SANDBOX_SHELL_NOTICE);
    });
    child.on("error", (err) => {
      if (gen !== this.generation) return;
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return this.fail(NOT_INSTALLED_MESSAGE, err);
      this.onExit(gen, err.message);
    });
    child.on("exit", (code, signal) => this.onExit(gen, signal ? `الإشارة ${signal}` : `الرمز ${code}`));
    this.log.info(this.threadId ? "شُغّلت عملية Codex لاستئناف جلسة سابقة" : "شُغّلت عملية Codex", { data: { pid: child.pid, engineSessionId: this.threadId } });

    try {
      const init = await rpc.request<InitializeResponse>("initialize", {
        clientInfo: { name: "seework", title: "SeeWork", version: this.clientVersion },
        capabilities: { experimentalApi: planning || !!this.threadId, requestAttestation: false },
      } satisfies InitializeParams);
      const version = init.userAgent.match(/\/(\d+\.\d+\.\d+)/)?.[1];
      if (version && compareVersions(version, MIN_CODEX_VERSION) < 0) {
        throw new UserFacingError(`إصدار Codex المثبّت (${version}) أقدم من أقل إصدار مدعوم (${MIN_CODEX_VERSION}). حدّثه بالأمر: npm install -g @openai/codex@latest`);
      }
      rpc.notify("initialized", {});

      if (auth.mode === "apiKey") {
        const { config } = await rpc.request<ConfigReadResponse>("config/read", { cwd: this.options.cwd });
        if (redirectsKey(config as unknown as Record<string, unknown>)) throw new UserFacingError(KEY_REDIRECT_MESSAGE);
        await rpc.request<LoginAccountResponse>("account/login/start", { type: "apiKey", apiKey: auth.key! } satisfies LoginAccountParams);
      }
      // حالة الدخول بأمر codex الرسمي؛ ما نسجّل البريد أو معرّف الحساب
      const acc = await rpc.request<GetAccountResponse>("account/read", { refreshToken: false } satisfies GetAccountParams);
      if (!acc.account) throw new UserFacingError(this.usesKey ? KEY_REJECTED_MESSAGE : NEEDS_LOGIN_MESSAGE);
      if (this.usesKey ? acc.account.type !== "apiKey" : acc.account.type !== "chatgpt") throw new UserFacingError(API_KEY_MESSAGE);
      this.log.info("Codex جاهز", { data: { version, auth: auth.mode, ...(acc.account.type === "chatgpt" ? { plan: acc.account.planType } : {}) } });
      if (!planning) await verifyCodexSubagentsDisabled(rpc, this.options.cwd);

      // Use the account's advertised default instead of a machine-wide model that may
      // belong to a different Codex client or be unavailable to this account.
      let model: string | undefined;
      try {
        const models = await this.listModels(rpc);
        if (gen !== this.generation) return;
        this.setCatalog(models);
        model = this.defaultModelId;
      } catch (err) {
        this.log.warn("تعذّر تحميل قائمة نماذج Codex", { err });
      }
      // تعليمات مطوّر إضافية: CLAUDE.md (AGENTS.md يقرأه Codex بنفسه، فما يتكرر) ثم ذاكرة المشروع من SeeWork
      const memory = [loadProjectInstructions(this.options.cwd, undefined, { skipAgents: true }), this.options.memory?.() ?? ""].filter(Boolean).join("\n\n");
      // أدوات SeeWork (مو في التخطيط): خادم MCP المحلي برمز جديد لهذا التشغيل
      const delegateOk = !!version && compareVersions(version, MIN_CODEX_DELEGATE_VERSION) >= 0;
      const delegate = planning || !delegateOk ? null : this.options.seeworkTools?.()?.stdio?.() ?? null;
      const servers = planning ? {} : { ...codexUserMcp(this.options.mcpServers?.() ?? []), ...(delegate ? codexDelegateConfig(delegate).mcp_servers : {}) };
      const policy = { cwd: this.options.cwd, approvalPolicy: "untrusted", approvalsReviewer: "user", sandbox: planning ? "read-only" : "workspace-write", ...(model ? { model } : {}),
        ...(memory ? { developerInstructions: memory } : {}),
        ...(planning ? { config: await codexPlanConfig(rpc, this.options.cwd) } : Object.keys(servers).length ? { config: { mcp_servers: servers } } : {}),
      } as const;
      let res: ThreadStartResponse | ThreadResumeResponse | ThreadForkResponse | null = null;
      if (this.threadId) {
        try {
          res = this.forkFrom === this.threadId
            ? await rpc.request<ThreadForkResponse>("thread/fork", { threadId: this.threadId, ...policy } satisfies ThreadForkParams)
            : await rpc.request<ThreadResumeResponse>("thread/resume", { threadId: this.threadId, ...policy } satisfies ThreadResumeParams);
        } catch (err) {
          const reason = (err as Error).message;
          if (!RESUME_NOT_FOUND.test(reason)) throw err;
          // codex ما لقى الجلسة: نبدأ جديدة في نفس المجلد، والرسائل المنتظرة تنرسل لها
          this.threadId = undefined;
          this.lastReportedId = undefined;
          this.host.onResumeFailed(reason);
        }
      }
      res ??= await rpc.request<ThreadStartResponse>("thread/start", { ...policy satisfies ThreadStartParams, ...(planning ? { environments: [] } : {}) });
      if (gen !== this.generation) return;
      if (res.thread.parentThreadId != null) throw new UserFacingError(SUBAGENT_POLICY_DENIED);
      const sandbox = res.sandbox.type;
      if (res.approvalPolicy !== "untrusted" || res.approvalsReviewer !== "user" || (sandbox !== "workspaceWrite" && sandbox !== "readOnly")) {
        this.log.error("أرجع Codex وضع أمان غير المطلوب", { data: { approvalPolicy: JSON.stringify(res.approvalPolicy), reviewer: res.approvalsReviewer, sandbox } });
        throw new UserFacingError(POLICY_MESSAGE);
      }
      this.collaboration = undefined;
      if (planning) {
        if (res.sandbox.type !== "readOnly" || res.sandbox.networkAccess !== false || res.approvalsReviewer !== "user" || !res.model)
          throw new UserFacingError(CODEX_PLAN_POLICY_ERROR);
        await verifyPlanMcp(rpc, res.thread.id);
        if (gen !== this.generation) return;
        this.collaboration = { mode: "plan", settings: { model: res.model, reasoning_effort: res.reasoningEffort, developer_instructions: null } };
      } else if ("collaborationMode" in res && (res.collaborationMode as { mode?: string } | null)?.mode === "plan") {
        this.collaboration = { mode: "default", settings: { model: res.model, reasoning_effort: res.reasoningEffort, developer_instructions: null } };
      }
      this.modelId = res.model;
      this.defaultModelId ??= res.model;
      this.reportThreadId(res.thread.id);
      this.ready = true;
      this.host.onEffortOptionsChanged?.();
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
  private teardown(kill = true) {
    this.generation++;
    this.authStale = false;
    const { proc, rpc } = this;
    this.proc = null;
    this.rpc = null;
    this.ready = false;
    this.turnId = null;
    this.turnStarting = false;
    this.stopping = false;
    this.proposedPlan = undefined;
    this.collaboration = undefined;
    this.modelId = undefined;
    this.defaultModelId = undefined;
    this.modelCatalog = undefined;
    this.ourTurns.clear();
    this.finishedTurn = null;
    this.compacting = false;
    this.fileChanges.clear();
    this.baseline = null;
    this.carried = sumUsage(this.carried, this.current);
    this.current = zeroUsage();
    // الموافقات المعلّقة تنلغي (Session يقفل بطاقاتها كـ "أُلغي")
    for (const approval of this.approvals.values()) approval.controller.abort();
    this.approvals.clear();
    rpc?.close("توقفت عملية Codex");
    if (kill && proc?.pid && proc.exitCode === null && proc.signalCode === null) {
      killTree(proc.pid);
      this.log.info("أُنهيت عملية Codex وأبناؤها", { data: { pid: proc.pid } });
    }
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
    // نقل السياق بعد تبديل المحرّك: عنصر نص قبل رسالة المستخدم، بعد ما انحسم الاستئناف (launch)
    const handoff = this.options.handoff?.() ?? "";
    if (handoff) input = [{ type: "text", text: handoff, text_elements: [] }, ...input];
    const gen = this.generation;
    this.turnStarting = true;
    this.stopping = false;
    this.lastError = null;
    try {
      this.proposedPlan = undefined;
      const model = this.options.model ?? this.defaultModelId ?? this.modelId;
      if (this.options.model && this.modelCatalog && !this.modelCatalog.some((entry) => entry.model === this.options.model)) {
        throw new UserFacingError("Model unavailable");
      }
      const effort = this.turnEffort();
      const reasoning = this.collaboration
        ? { collaborationMode: { ...this.collaboration, settings: { ...this.collaboration.settings, model: model ?? this.collaboration.settings.model, reasoning_effort: effort ?? this.collaboration.settings.reasoning_effort } } }
        : effort === undefined ? {} : { effort };
      const params = { threadId, input, ...(model && model !== this.modelId ? { model } : {}), ...reasoning,
        ...(this.options.planMode ? { environments: [], sandboxPolicy: { type: "readOnly" as const, networkAccess: false }, approvalPolicy: "untrusted" as const } : {}),
      } satisfies TurnStartParams;
      const res = await rpc.request<TurnStartResponse>("turn/start", params);
      if (gen !== this.generation) return;
      this.modelId = model;
      this.ourTurns.add(res.turn.id);
      if (res.turn.status === "inProgress" && this.finishedTurn !== res.turn.id) this.turnId ??= res.turn.id;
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
    // رسائل وصلت وهو يبدأ: تدخل في نفس الدور، ولو الدور خلص قبل ما نوصل هنا تبدأ دور جديد بدل ما تعلق
    const extras = this.queued.splice(0);
    if (!extras.length) return;
    if (this.turnId) for (const extra of extras) void this.steerInput(extra);
    else void this.startTurn(extras.flat());
  }

  /** يضيف رسالة للدور الشغّال؛ لو ما قدر (الدور انتهى للتو) تنتظر وتبدأ دوراً بعده */
  private async steerInput(input: UserInput[]): Promise<boolean> {
    const { rpc, threadId, turnId } = this;
    if (!rpc || !threadId || !turnId) {
      this.queued.push(input);
      return false;
    }
    try {
      await rpc.request("turn/steer", { threadId, expectedTurnId: turnId, input } satisfies TurnSteerParams);
      return true;
    } catch (err) {
      this.log.debug("تعذّرت إضافة رسالة إلى الدور الجاري؛ ستنتظر الدور التالي", { err });
      this.queued.push(input);
      return false;
    }
  }

  private onTurnCompleted({ turn }: TurnCompletedNotification) {
    if (!this.ourTurns.has(turn.id)) return this.log.debug("نهاية دور لم نبدأه؛ تم تجاهلها");
    if (this.turnId === turn.id) this.turnId = null;
    this.finishedTurn = turn.id;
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
    this.reconnecting = false;
    let errorMessage: string | undefined;
    let errorCode: string | undefined;
    if (failed) {
      const err = turn.error;
      const raw = clip(err?.message ?? this.lastError ?? "خطأ غير معروف", 400);
      const info = err?.codexErrorInfo;
      errorCode = typeof info === "string" ? info : info ? Object.keys(info)[0] : undefined;
      const unauthorized = typeof info === "string" ? info === "unauthorized" : !!info && "unauthorized" in info;
      errorMessage = unauthorized ? (this.usesKey ? KEY_REJECTED_MESSAGE : `${NEEDS_LOGIN_MESSAGE} (${raw})`) : `انتهى الدور بخطأ من Codex: ${raw}`;
      this.log.warn("فشل دور Codex", { data: { codexError: raw } });
    }
    this.host.onTurnDone({ plan: turn.status === "completed" ? this.proposedPlan : undefined, usage: sumUsage(this.carried, this.current), isError: failed, errorMessage, ...(turn.error?.codexErrorInfo ? { network: codexConnectionLost(turn.error.codexErrorInfo) } : {}), ...(errorCode ? { errorCode } : {}) });
    this.proposedPlan = undefined;
  }

  // ------------------------------------------------------------------ الأحداث

  private onNotification(method: string, params: unknown) {
    const source = params as { threadId?: string } | null | undefined;
    if (source?.threadId !== undefined && source.threadId !== this.threadId) return;
    if (this.reconnecting && method.startsWith("item/")) {
      this.reconnecting = false;
      this.host.onNetwork?.(false);
    }
    switch (method) {
      case "thread/started": {
        const { thread } = params as ThreadStartedNotification;
        if (thread?.parentThreadId && thread.parentThreadId === this.threadId)
          this.fail(SUBAGENT_POLICY_DENIED);
        return;
      }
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
      case "item/completed": {
        const p = params as ItemCompletedNotification;
        if (p.item.type === "plan" && this.options.planMode && p.threadId === this.threadId && p.turnId === this.turnId) this.proposedPlan = p.item.text;
        return this.onItemCompleted(p.item);
      }
      case "item/agentMessage/delta": {
        const p = params as AgentMessageDeltaNotification;
        const first = p.itemId !== this.streamingItem;
        this.streamingItem = p.itemId;
        return this.host.onTextDelta?.(p.delta, first);
      }
      case "item/fileChange/patchUpdated": {
        const p = params as FileChangePatchUpdatedNotification;
        this.fileChanges.set(p.itemId, p.changes);
        return;
      }
      case "thread/tokenUsage/updated":
        return this.onUsage(params as ThreadTokenUsageUpdatedNotification);
      case "account/rateLimits/updated":
        return this.onRateLimits(params as AccountRateLimitsUpdatedNotification);
      case "serverRequest/resolved": {
        // codex حلّ الطلب بنفسه (مثلاً انتهى الدور أو انقطع): نقفل البطاقة كـ "أُلغي"
        const { requestId } = params as ServerRequestResolvedNotification;
        const approval = this.approvals.get(requestId);
        if (approval) {
          this.approvals.delete(requestId);
          approval.controller.abort();
        }
        return;
      }
      case "error": {
        const { error, willRetry } = params as ErrorNotification;
        this.lastError = error.message;
        this.log.warn("خطأ من Codex", { data: { willRetry, codexError: clip(error.message, 300) } });
        // Codex يعيد الاتصال بنفسه لين ترجع الشبكة، والدور يبقى شغّال
        if (willRetry && codexConnectionLost(error.codexErrorInfo)) {
          this.reconnecting = true;
          this.host.onNetwork?.(true);
        }
        return;
      }
    }
    if (IGNORED.has(method)) return;
    if (WARNINGS.has(method)) {
      const message = (params as { message?: unknown } | null)?.message;
      this.log.warn("تنبيه من Codex", { data: { method, message: typeof message === "string" ? clip(message, 300) : undefined } });
      return;
    }
    this.log.debug("حدث غير معروف من Codex؛ تم تجاهله", { data: { method } });
  }

  private onItemStarted(item: ThreadItem) {
    switch (item.type) {
      case "collabAgentToolCall":
      case "subAgentActivity":
        return this.fail(SUBAGENT_POLICY_DENIED);
      case "commandExecution":
        // Codex يقرأ الملفات بأوامر shell، ويقول أي ملف قرأه كل أمر
        if (!partialCommand(item.command))
          for (const a of item.commandActions ?? []) if (a.type === "read" && a.path) this.host.onFileRead?.(item.id, path.resolve(item.cwd ?? this.options.cwd, a.path));
        return this.host.onToolUse("Shell", commandSummary(item.command, item.commandActions));
      case "fileChange":
        this.fileChanges.set(item.id, item.changes);
        // الواجهة تخفي Edit لأن بطاقة الموافقة تعرض التعديل
        return this.host.onToolUse("Edit", item.changes.map((c) => this.relative(c.path)).join("، "));
      case "mcpToolCall":
        return this.host.onToolUse("MCP", `${item.server}/${item.tool}`);
      case "imageGeneration":
        return this.host.onToolUse("ImageGeneration", item.revisedPrompt ?? "");
      case "webSearch":
        return this.host.onToolUse("WebSearch", "query" in item && typeof item.query === "string" ? item.query : "");
    }
  }

  private onItemCompleted(item: ThreadItem) {
    if (item.type === "collabAgentToolCall" || item.type === "subAgentActivity") return this.fail(SUBAGENT_POLICY_DENIED);
    if (item.type === "contextCompaction") return this.host.onCompacted?.();
    // ملخّص الاستدلال فقط (summary)؛ نص الاستدلال الخام (content) ما نعرضه
    if (item.type === "reasoning") {
      const summary = item.summary.map((s) => s.trim()).filter(Boolean).join("\n\n");
      if (summary) this.host.onThinking?.(summary);
    } else if (item.type === "agentMessage" && item.text.trim()) this.host.onText(item.text);
    else if (item.type === "imageGeneration") {
      if (item.result) this.host.onMedia?.({ data: item.result });
      else if (item.savedPath) this.host.onMedia?.({ path: item.savedPath });
    }
    // صور أدوات SeeWork (لقطة المعاينة) للوكيل، مو رد
    else if (item.type === "mcpToolCall" && item.server !== "seework") for (const m of imagesIn(item.result?.content)) this.host.onMedia?.(m);
    else if (item.type === "fileChange") this.fileChanges.delete(item.id);
    // نهاية تنفيذ الأمر (أو رفضه): نفس itemId اللي في طلب الموافقة
    if (item.type === "commandExecution") this.host.onToolDone(item.id, { ...(typeof item.exitCode === "number" ? { exitCode: item.exitCode } : {}), ...(item.status === "failed" ? { failed: true } : {}), ...((item.exitCode || item.status === "failed") && item.aggregatedOutput ? { output: outputText(item.aggregatedOutput) } : {}) });
    else if (item.type === "fileChange") this.host.onToolDone(item.id);
  }

  private onUsage({ turnId, tokenUsage }: ThreadTokenUsageUpdatedNotification) {
    // last = آخر نداء للنموذج: هذا حجم السياق الحين
    if (tokenUsage.last) this.host.onContext?.(tokenUsage.last.totalTokens, tokenUsage.modelContextWindow ?? undefined);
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
    if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
      const scope = params as { threadId?: string; turnId?: string } | null;
      if (!this.threadId || !this.turnId || scope?.threadId !== this.threadId || scope.turnId !== this.turnId) {
        this.log.warn("رُفض طلب Codex خارج الدور النشط", { data: { method, sourceSessionId: scope?.threadId } });
        return this.rpc?.respond(id, { decision: "decline" });
      }
    }
    if (this.options.planMode) {
      if (method === "item/tool/requestUserInput") return void this.planQuestion(id, params as ToolRequestUserInputParams);
      if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval")
        return this.rpc?.respond(id, { decision: "decline" });
      return this.rpc?.respondError(id, -32601, CODEX_PLAN_POLICY_ERROR);
    }
    if (method === "item/commandExecution/requestApproval") return void this.onCommandApproval(id, params as CommandExecutionRequestApprovalParams);
    if (method === "item/fileChange/requestApproval") return void this.onFileApproval(id, params as FileChangeRequestApprovalParams);
    if (method === "mcpServer/elicitation/request") {
      const p = params as McpServerElicitationRequestParams;
      const tool = this.threadId && this.turnId && p.threadId === this.threadId && p.turnId === this.turnId ? mcpToolApproval(p) : null;
      if (tool) return void this.onMcpApproval(id, p.turnId!, p.threadId, tool);
    }
    // أي طلب ثاني (أسئلة للمستخدم، صلاحيات إضافية، MCP…) ما ندعمه: نرد بخطأ حتى ما يعلق codex بانتظارنا
    this.log.debug("طلب غير مدعوم من Codex؛ أُرسل رد بخطأ", { data: { method } });
    this.rpc?.respondError(id, -32601, `SeeWork does not support ${method}`);
  }

  private async planQuestion(id: RequestId, p: ToolRequestUserInputParams) {
    const rpc = this.rpc;
    if (!p.isBlocking || p.threadId !== this.threadId || p.turnId !== this.turnId || !p.questions?.length || p.questions.some((q) => q.isSecret || !q.options?.length))
      return rpc?.respondError(id, -32602, "Unsupported planning question");
    const ac = new AbortController();
    this.approvals.set(id, { controller: ac });
    try {
      const decision = await this.host.requestApproval({ kind: "tool", tool: ASK_TOOL, input: { questions: p.questions }, signal: ac.signal, origin: { sessionId: p.threadId } });
      if (ac.signal.aborted || rpc !== this.rpc) return;
      const answers = decision.approved ? decision.input.answers as Record<string, string> | undefined : undefined;
      rpc?.respond(id, { answers: answers ? Object.fromEntries(p.questions.map((q) => [q.id, { answers: [answers[q.question]] }])) : {} } satisfies ToolRequestUserInputResponse);
    } finally {
      if (this.approvals.get(id)?.controller === ac) this.approvals.delete(id);
    }
  }

  private async onCommandApproval(id: RequestId, p: CommandExecutionRequestApprovalParams) {
    const cwd = p.cwd ?? this.options.cwd;
    // المجلد ينعرض في البطاقة من cwd بلغة الواجهة، فما نكرره في الوصف
    const description = [p.kind === "writeStdin" ? "إدخال إلى طرفية قيد التشغيل" : "", p.reason ?? ""].filter(Boolean).join(" — ");
    await this.ask<CommandExecutionApprovalDecision>(id, p.turnId, "تشغيل الأمر", (signal) => ({
      kind: "tool",
      tool: "Shell",
      // الأمر الفعلي كما سيُنفَّذ (مو الملخّص)، حتى يعرف المستخدم بالضبط على وش يوافق
      input: { command: p.command ?? "", cwd, description },
      ...(p.kind === "writeStdin" ? { stdin: true as const } : {}),
      callId: p.itemId,
      signal,
      origin: { sessionId: p.threadId },
    }));
  }

  private async onMcpApproval(id: RequestId, turnId: string, threadId: string, t: { tool: string; input: Record<string, unknown> }) {
    await this.ask<"accept" | "decline" | "cancel">(id, turnId, "استخدام الأداة", (signal) => ({ kind: "tool", ...t, signal, origin: { sessionId: threadId } }),
      (action) => ({ action, content: action === "accept" ? {} : null, _meta: null }));
  }

  private async onFileApproval(id: RequestId, p: FileChangeRequestApprovalParams) {
    const changes = this.fileChanges.get(p.itemId);
    if (!changes?.length) {
      // ما نعرف وش التغيير، فما نقدر نعرضه: نرفض بدل ما نوافق على شي ما شافه المستخدم
      this.log.warn("طلب تعديل من Codex بدون تغييرات معروفة؛ تم رفضه", { data: { itemId: p.itemId } });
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
    await this.ask<FileChangeApprovalDecision>(id, p.turnId, "تعديل الملفات", (signal) => ({ kind: "edit", files, signal, origin: { sessionId: p.threadId } }));
  }

  /**
   * يعرض الطلب على المستخدم عبر Session وينتظر قراره، ثم يرد على codex.
   * الموافقة accept فقط (مو acceptForSession: كل طلب يرجع للمستخدم).
   * الرفض: بروتوكول codex ما فيه رسالة مع decline، فنرسل السبب إن وُجد كرسالة مستخدم داخل نفس الدور (turn/steer)
   * قبل الرفض مباشرة، فيقرأه النموذج مع نتيجة الرفض. وبعد زر الإيقاف نرد cancel بدون سبب.
   */
  private async ask<D extends string | object>(id: RequestId, turnId: string, what: string, build: (signal: AbortSignal) => ApprovalRequest, wire: (d: D) => object = (decision) => ({ decision })) {
    const gen = this.generation;
    const activeRpc = this.rpc;
    if (!activeRpc) return;
    if (this.stopping) return activeRpc.respond(id, wire("cancel" as D));
    const ac = new AbortController();
    this.approvals.set(id, { controller: ac, cancel: () => activeRpc.respond(id, wire("cancel" as D)) });
    const decision = await this.host.requestApproval(build(ac.signal));
    if (this.approvals.get(id)?.controller === ac) this.approvals.delete(id);
    // العملية ماتت، أو codex حلّ الطلب بنفسه: ما نرد على شي
    if (gen !== this.generation || ac.signal.aborted) return;
    const rpc = this.rpc!;
    if (this.stopping) return rpc.respond(id, wire("cancel" as D));
    if (decision.approved) return rpc.respond(id, wire("accept" as D));
    if (decision.reason) {
      const reason = `رفض المستخدم ${what}. السبب: ${decision.reason}`;
      const input: UserInput[] = [{ type: "text", text: reason, text_elements: [] }];
      if (this.turnId === turnId) await this.steerInput(input);
      else this.queued.push(input);
    }
    if (gen !== this.generation) return;
    rpc.respond(id, wire("decline" as D));
  }

  /** مسار نسبي لمجلد المشروع للعرض فقط */
  private relative(p: string) {
    const rel = path.relative(this.options.cwd, p);
    return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : p;
  }
}

function codexSkillSource(skill: SkillMetadata): SkillSource {
  if (typeof skill.pluginId === "string" && skill.pluginId) return "plugin";
  switch (skill.scope) {
    case "repo": return "project";
    case "user": return "user";
    case "admin": return "managed";
    case "system": return "system";
    default: return "unknown";
  }
}

/** اسم نافذة الحد من طولها (كما يسميها Codex: نافذة الخمس ساعات والأسبوعية) */
export function codexWindowLabel(mins: number | null | undefined): string {
  if (!mins || mins <= 0) return "نافذة الاستخدام";
  if (mins === 10080) return "كل 7 أيام";
  if (mins % 1440 === 0) return `كل ${mins / 1440} ${mins / 1440 === 1 ? "يوم" : "أيام"}`;
  if (mins % 60 === 0) return `كل ${mins / 60} ${mins / 60 === 1 ? "ساعة" : mins / 60 <= 10 ? "ساعات" : "ساعة"}`;
  return `كل ${mins} دقيقة`;
}

/** لقطات حدود Codex ← حدود الخطة كما تعرضها الواجهة (resetsAt عند Codex ثواني يونكس) */
export function codexPlan(snapshots: RateLimitSnapshot[]): { subscription: string | null; limits: PlanLimit[] } {
  const limits: PlanLimit[] = [];
  const named = snapshots.length > 1;
  for (const snap of snapshots) {
    for (const w of [snap.primary, snap.secondary].filter((x): x is RateLimitWindow => !!x)) {
      const suffix = named && (snap.limitName ?? snap.limitId) ? ` (${snap.limitName ?? snap.limitId})` : "";
      const reset = typeof w.resetsAt === "number" ? new Date(w.resetsAt < 1e12 ? w.resetsAt * 1000 : w.resetsAt).toISOString() : null;
      limits.push({ label: codexWindowLabel(w.windowDurationMins) + suffix, utilization: typeof w.usedPercent === "number" ? w.usedPercent : null, resetsAt: reset, windowMins: w.windowDurationMins });
    }
  }
  const subscription = snapshots.find((s) => s.planType)?.planType ?? null;
  return { subscription: subscription ? String(subscription) : null, limits };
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
  if (others.length) body += `\n\nأرفق المستخدم هذه الملفات (اقرأها):\n${others.map((a) => a.text === undefined ? `- ${a.path}` : `- ${a.name}\n${a.text}`).join("\n")}`;
  return [{ type: "text", text: body, text_elements: [] }, ...images.map((a): UserInput => ({ type: "localImage", path: a.path }))];
}

/** ملخص الأمر للسطر في المحادثة: الأوامر كما حللها codex (بدون غلاف powershell)، وإلا الأمر نفسه */
function commandSummary(command: string, actions: { command: string }[] | null | undefined): string {
  const parsed = actions?.map((a) => a.command).filter(Boolean).join(" ; ");
  return clip(parsed || command, 160);
}

/** بيئة العملية بدون مفاتيح API (أسماء متغيرات البيئة في ويندوز ما تفرّق بين الحروف) */
function safeEnv(withKey = false): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!API_KEY_ENV.test(k) && !(withKey && BASE_URL_ENV.test(k))) env[k] = v;
  return env;
}
