import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ASK_TOOL, DEFAULT_MODEL, isReasoningEffort, MODEL_ID, modelFit, MULTI_ANSWER_SEPARATOR, type AskQuestion, type EngineCommand, type ModelChoice, type PlanLimit, type ReasoningEffort } from "@seework/shared";
import { outputText } from "./outputText.js";
import { commandName, commandText } from "./command-metadata.js";
import { SUBAGENT_POLICY_DENIED } from "./subagent-policy.js";
import { applyUnifiedDiff } from "../edit.js";
import { clip } from "../log.js";
import { OpenCodeClient, OpenCodeHttpError } from "./opencode-client.js";
import { hasRules, SEEWORK_RULES, opencodeLaunchSpec, PLAN_RULES, ServerStartError, startServer, versionMessage, type OpenCodeLaunchSpec, type RunningServer } from "./opencode-process.js";
import type { CommandInfo, FormField, FormInfo, ModelInfo, ModelRef, OpenCodeEvent, PermissionRequest, PermissionRule, ProviderInfo, SessionInfo, UsageLimits } from "./opencode-protocol.js";
import type { ApprovalRequest, EditProposal, EngineAdapter, EngineHost, EngineStartOptions, EngineUsage, SavedAttachment } from "./types.js";
import { loadProjectInstructions } from "./instructions.js";
import { MIN_OPENCODE_VERSION } from "./versions.js";
import { openCodeKey, openCodeKeyVersion } from "../openCodeKey.js";
import { isLocalHost, localModelsVersion, openCodeProviders, providersVersion } from "../providers.js";
import { partialRead } from "../fileReads.js";
import { userDataDir } from "../datadir.js";
import type { ScopedLogger } from "../log.js";

/** رد /api/session/active: الجلسات الشغّالة بس، ومفتاح كل وحدة معرّفها */
type ActiveSessions = { data: Record<string, { type: string }> };

/**
 * محوّل OpenCode عبر `opencode serve` (V2 HttpApi + بث SSE). عملية وحدة لكل جلسة SeeWork، تشتغل مع أول رسالة
 * في مجلد الجلسة (النسخة أو المجلد نفسه) وتنقتل بشجرتها عند الإغلاق.
 *
 * الأمان (docs/opencode-compat.md):
 *  - كل تعديل وأمر وجلب ويب وما برا المجلد = ask بقواعد على مستوى جلسة OpenCode (SEEWORK_RULES)، ونتحقق بعد
 *    الإنشاء والاستئناف إن OpenCode رجّعها كما هي، وإلا نوقف الجلسة. opencode.json حق المشروع ما يقدر يغلبها.
 *  - الرد على الإذن once أو reject فقط، من قرار المستخدم أو وضع الموافقات في Session. أبداً always.
 *  - المجلد غير الموثوق: بدون إعدادات المشروع وإضافاته وخوادم MCP (safeEnv في opencode-process.ts).
 *  - ما نطلب ولا نخزّن ولا نعرض مفاتيح المزوّدين، وما نستدعي /api/credential (يرجّع توكنات خام).
 */

/** معرّف مزوّد اشتراك OpenCode Go */
const GO = "opencode-go";
/** يتغيّر مع كل تغيير في مفتاح Go أو المزوّدين */
const credentialsVersion = () => `${openCodeKeyVersion()}:${providersVersion()}`;
/** خادم النموذج على هذا الجهاز (LM Studio وOllama وllama.cpp، ومخصص بعنوان محلي) */
const onThisDevice = (m: ModelInfo) => {
  const url = m.settings?.baseURL;
  return typeof url === "string" && URL.canParse(url) && isLocalHost(new URL(url).hostname);
};
/** النموذج المجاني اللي يختاره OpenCode نفسه بدون حساب */
const FREE_DEFAULT = "big-pickle";
/** أول رسالة بعد التشغيل ممكن تنتظر OpenCode يجهّز نماذجه والمجلد، و5 ثواني ما كانت تكفي */
const PROMPT_TIMEOUT_MS = 45_000;

export const NOT_INSTALLED_MESSAGE = `OpenCode غير مثبّت على هذا الجهاز. ثبّته من الطرفية بالأمر: npm install -g @opencode/cli@${MIN_OPENCODE_VERSION} ثم أرسل رسالتك من جديد.`;
export const POLICY_MESSAGE = "لم يطبّق OpenCode قواعد الموافقة المطلوبة على الجلسة (كل تعديل وأمر يطلب موافقة)، فأُوقف احتياطاً.";
export const crashMessage = (detail: string) =>
  `توقفت عملية OpenCode بشكل غير متوقع (${detail}). أُلغيت الطلبات المعلّقة؛ أرسل رسالة جديدة لتشغيلها من جديد ومتابعة المحادثة نفسها.`;

/** تعليمات وضع التخطيط: تنرسل مع كل رسالة (OpenCode ما عنده وضع خطة مقفول، فالقفل من قواعد PLAN_RULES) */
const PLAN_INSTRUCTIONS =
  "[SeeWork plan mode] You are read-only: editing files, running commands, web access and subagents are denied. Use read tools to investigate and ask the user if clarification is needed. Return the completed proposal in a single <proposed_plan>...</proposed_plan> block at the end of your final message.";
const PROPOSED_PLAN = /<proposed_plan>([\s\S]+?)<\/proposed_plan>\s*$/;

/** أسماء أدوات OpenCode ← أسماء SeeWork (لسطر الأداة في المحادثة) */
const TOOL_NAMES: Record<string, string> = {
  shell: "Shell",
  bash: "Shell",
  write: "Edit",
  edit: "Edit",
  patch: "Edit",
  apply_patch: "Edit",
  read: "Read",
  glob: "Glob",
  grep: "Grep",
  list: "LS",
  webfetch: "WebFetch",
  websearch: "WebSearch",
  question: ASK_TOOL,
  todowrite: "TodoWrite",
};
const toolName = (raw: string | undefined) => (raw ? TOOL_NAMES[raw] ?? (raw.startsWith("seework_") ? "MCP" : raw) : "Tool");

export interface OpenCodeAdapterOptions {
  /** كيف نشغّل opencode؛ يُستبدل في الاختبارات بخادم وهمي */
  launchSpec?: () => OpenCodeLaunchSpec | null;
  /** بيئة إضافية للعملية (الاختبارات بس) */
  extraEnv?: NodeJS.ProcessEnv;
  readyTimeoutMs?: number;
}

export class OpenCodeAdapter implements EngineAdapter {
  readonly id = "opencode" as const;
  readonly reportsCost = true;

  protected options!: EngineStartOptions;
  protected host!: EngineHost;
  private readonly launchSpec: () => OpenCodeLaunchSpec | null;
  private readonly extraEnv?: NodeJS.ProcessEnv;
  private readonly readyTimeoutMs?: number;

  protected server: RunningServer | null = null;
  /** يزيد مع كل تشغيل وإيقاف: أي حدث أو رد من تشغيل سابق يُتجاهل */
  protected generation = 0;
  protected ready = false;
  private launching = false;
  private startup: AbortController | null = null;
  private startingServer: Promise<RunningServer> | null = null;
  /** جلسة OpenCode اللي انرسلت لها ذاكرة المشروع */
  private memorySentTo: string | null = null;
  /** آخر تعليمات AGENTS.md انرسلت ولأي جلسة: ما نكررها مع كل دور، ونعيدها لو تغيّر الملف أو الجلسة */
  private instructionsSent: { sessionId: string; text: string } | null = null;
  private shutdown = Promise.resolve();
  private events: AbortController | null = null;
  private streamTimeout: ReturnType<typeof setTimeout> | undefined;
  /** جلسة OpenCode (ses_…)؛ تبقى بعد موت العملية حتى نستأنفها في التشغيل الجاي */
  protected sessionId: string | undefined;
  private lastReportedId: string | undefined;
  /** فيه دور شغّال (أرسلنا prompt وما وصل session.execution.* النهائي) */
  protected busy = false;
  private queued: string[] = [];
  private queuedFiles: { uri: string; name: string }[] = [];
  /** أمر من OpenCode (/review) انكتب والعملية تنعاد: يبقى أمراً، وما يصير نصاً عادياً */
  private queuedCommand: { name: string; args: string; files: { uri: string; name: string }[] } | null = null;
  private stopping = false;
  private submission = Promise.resolve();
  private turnNumber = 0;
  /** طلبات موافقة وأسئلة معلّقة عند المستخدم؛ تنلغي لو OpenCode حلّها بنفسه أو ماتت العملية */
  private pending = new Map<string, AbortController>();
  /** طلبات رددنا عليها: permission.replied لها ما يلغي شي */
  private answered = new Set<string>();
  /** اسم كل استدعاء أداة (من session.tool.input.started) */
  private tools = new Map<string, string>();
  /** نص يُبث على أجزاء: (رسالة، ترتيب) ← النص لين يوصل session.text.ended */
  private deltas = new Map<string, string>();
  private turnText = "";
  private lastError: string | null = null;

  constructor(opts: OpenCodeAdapterOptions = {}) {
    this.launchSpec = opts.launchSpec ?? (() => opencodeLaunchSpec());
    this.extraEnv = opts.extraEnv;
    this.readyTimeoutMs = opts.readyTimeoutMs;
  }

  protected get log() {
    return this.options.log;
  }

  protected get client(): OpenCodeClient | null {
    return this.server?.client ?? null;
  }

  protected get rules(): PermissionRule[] {
    return this.options.planMode ? PLAN_RULES : SEEWORK_RULES;
  }

  start(options: EngineStartOptions, host: EngineHost) {
    this.options = options;
    this.host = host;
    this.sessionId = options.resumeId;
  }

  engineRunning() {
    return !!this.server;
  }

  send(text: string, attachments: SavedAttachment[]) {
    if (this.stopping) return;
    // /أمر-من-OpenCode [نص]: ينرسل لـ POST …/command (المرفقات معه كملفات). نعرفه قبل إعادة التشغيل تحت
    const cmd = text.trim().match(/^\/([^\s/]+)(?:\s+([\s\S]*))?$/);
    const command = cmd && this.ready && this.commandNames.has(cmd[1]) ? { name: cmd[1]!, args: cmd[2]?.trim() ?? "", files: buildPrompt("", attachments, false).files } : null;
    if (this.ready && !this.busy && (this.keyVersion !== credentialsVersion() || this.modelsVersion !== localModelsVersion())) {
      this.catalogReady = false;
      void this.teardown();
    }
    if (command) {
      if (this.ready && this.server) return this.submit(command.args, command.files, command.name);
      this.queuedCommand = command;
      if (!this.server && !this.launching) void this.launch();
      return;
    }
    const { body, files } = buildPrompt(text, attachments, this.options.planMode === true);
    if (!this.ready || !this.server) {
      this.queued.push(body);
      this.queuedFiles.push(...files);
      if (!this.server && !this.launching) void this.launch();
      return;
    }
    this.submit(body, files);
  }

  /**
   * توجيه من الجلسة: نفس POST …/prompt بـ delivery "steer"، بس على دور شغّال وبعد آخر إرسال (بنفس ترتيب submission).
   * رد خطأ HTTP = ما انقبلت (false، الجلسة ترجعها للانتظار). انقطاع أو مهلة = ممكن وصلت: نقفل الدور مثل الإرسال العادي
   * (fail) حتى ما تتكرر لو رجعت للانتظار وانرسلت مرة ثانية بعد إعادة التشغيل
   */
  async steer(text: string, attachments: SavedAttachment[]): Promise<boolean> {
    if (this.stopping || !this.ready || !this.busy) return false;
    // أوامر OpenCode (/أمر) تبدأ دوراً خاصاً: تنتظر الدور الجاي
    const cmd = text.trim().match(/^\/([^\s/]+)(?:\s|$)/);
    if (cmd && this.commandNames.has(cmd[1])) return false;
    const { body, files } = buildPrompt(text, attachments, this.options.planMode === true);
    const gen = this.generation;
    const turn = this.turnNumber;
    let delivered = false;
    const run = this.submission.then(async () => {
      const { client, sessionId } = this;
      if (!client || !sessionId || gen !== this.generation || this.stopping || !this.busy || turn !== this.turnNumber) return;
      try {
        await client.request("POST", `/api/session/${sessionId}/prompt`, { timeoutMs: 5000, body: { text: body, ...(files.length ? { files } : {}), delivery: "steer" } });
        delivered = true;
      } catch (err) {
        if (gen !== this.generation) return;
        if (err instanceof OpenCodeHttpError) return this.log.debug("رفض OpenCode التوجيه؛ تعود الرسالة إلى الانتظار", { err });
        this.fail(`تعذّر توجيه OpenCode: ${clip((err as Error).message, 300)}`, err);
      }
    });
    this.submission = run;
    await run;
    return delivered;
  }

  async interrupt() {
    if (this.stopping) return;
    this.stopping = true;
    this.abortPending();
    const gen = this.generation;
    await this.submission;
    if (gen !== this.generation) return;
    const { client, sessionId } = this;
    if (client && sessionId && this.busy) {
      try {
        const turn = this.turnNumber;
        await client.request("POST", `/api/session/${sessionId}/interrupt`, { timeoutMs: 5000 });
        const current = () => gen === this.generation && this.busy && turn === this.turnNumber;
        for (let attempt = 0; current() && attempt < 20; attempt++) {
          const active = await client.request<ActiveSessions>("GET", "/api/session/active", { timeoutMs: 1000 });
          if (!current()) return;
          if (!Object.hasOwn(active.data, sessionId)) return this.finishTurn("interrupted");
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        if (current()) throw new Error("OpenCode did not confirm interruption");
      } catch (err) {
        if (gen === this.generation && this.stopping) this.fail("تعذّر تأكيد إيقاف OpenCode. أُغلقت عملية الجلسة.", err);
      }
      return;
    }
    // ما بدأ الدور بعد (العملية تشتغل): نلغي الرسائل المنتظرة
    if (this.queued.length || this.queuedCommand) {
      this.queued = [];
      this.queuedFiles = [];
    this.queuedCommand = null;
      await this.teardown();
      this.host.onTurnDone({ isError: false });
    } else this.stopping = false;
  }

  close(): Promise<void> {
    if (this.server) this.log.info("إغلاق عملية OpenCode");
    this.queued = [];
    this.queuedFiles = [];
    this.queuedCommand = null;
    return this.teardown();
  }

  async restart() {
    await this.teardown();
  }

  /** المفتاح تغيّر: خادم المحادثة يشتغل من جديد به وتتحدث قائمة نماذجها. وسط الدور ننتظر الرسالة الجاية */
  async credentialsChanged() {
    if (this.busy || this.stopping || (!this.server && !this.launching)) return;
    this.catalogReady = false;
    await this.teardown();
    if (!this.server && !this.launching) await this.launch();
  }

  async setPlanMode(enabled: boolean) {
    await this.teardown();
    this.queued = [];
    this.queuedFiles = [];
    this.queuedCommand = null;
    this.options.planMode = enabled;
  }

  // ------------------------------------------------------------------ التشغيل

  protected async launch() {
    const gen = ++this.generation;
    this.launching = true;
    const startup = new AbortController();
    this.startup = startup;
    try {
      await this.shutdown;
      if (gen !== this.generation) return;
      let spec: OpenCodeLaunchSpec | null;
      try {
        spec = this.launchSpec();
      } catch (err) {
        this.log.error("تعذّر تحديد أمر تشغيل OpenCode", { err });
        spec = null;
      }
      if (!spec) return this.fail(NOT_INSTALLED_MESSAGE);
      mkdirSync(this.options.uploadsDir, { recursive: true });
      let server: RunningServer;
      try {
        // أدوات SeeWork (مو في التخطيط): رمز جديد لكل تشغيل للخادم
        const tools = this.options.planMode ? null : this.options.seeworkTools?.() ?? null;
        const keyVersion = credentialsVersion();
        const goKey = openCodeKey();
        let providers = {};
        let modelsVersion = 0;
        // تغيّرت النماذج وإحنا نسأل: ممكن القائمة اللي معنا قديمة، فنعيد (من الذاكرة غالباً)
        for (let i = 0; i < 3; i++) {
          modelsVersion = localModelsVersion();
          providers = await openCodeProviders();
          if (modelsVersion === localModelsVersion()) break;
        }
        // تشغيل انلغى وإحنا نسأل ما يكتب فوق اللي بدأ بعده
        if (gen !== this.generation) return;
        this.keyVersion = keyVersion;
        this.goKey = goKey;
        this.modelsVersion = modelsVersion;
        this.expected = Object.keys(providers);
        this.startingServer = startServer({ goKey: this.goKey, providers, spec, cwd: this.options.cwd, rules: this.rules, signal: startup.signal, log: this.log, readyTimeoutMs: this.readyTimeoutMs, extraEnv: { ...this.extraEnv, ...this.options.projectEnv?.() }, seework: tools?.stdio?.() ?? null });
        server = await this.startingServer;
      } catch (err) {
        if (gen !== this.generation) return;
        if (err instanceof ServerStartError && err.notFound) return this.fail(NOT_INSTALLED_MESSAGE, err);
        return this.fail(`تعذّر تشغيل OpenCode: ${(err as Error).message}`, err);
      }
      if (gen !== this.generation) return await server.kill();
      this.startingServer = null;
      this.server = server;
      server.child.once("exit", (code, signal) => this.onExit(gen, signal ? `الإشارة ${signal}` : `الرمز ${code}`));
      this.log.info("شُغّلت عملية OpenCode", { data: { pid: server.child.pid, version: server.version, engineSessionId: this.sessionId } });
      if (server.version !== MIN_OPENCODE_VERSION) return this.fail(versionMessage(server.version));

      // نشترك قبل إنشاء الجلسة حتى ما يفوتنا أول حدث
      const events = new AbortController();
      this.events = events;
      const streamReady = new Promise<void>((resolve) => server.client.subscribe(
        {
          onEvent: (e) => gen === this.generation && this.onEvent(e),
          onReady: () => {
            if (gen !== this.generation) return;
            clearTimeout(this.streamTimeout);
            this.streamTimeout = undefined;
            resolve();
          },
          onReconnect: () => {
            if (gen !== this.generation) return;
            clearTimeout(this.streamTimeout);
            this.streamTimeout = undefined;
            void this.resync(gen);
          },
          onDown: () => {
            if (gen !== this.generation || this.streamTimeout) return;
            this.streamTimeout = setTimeout(() => this.fail("انقطع بث OpenCode وتعذّرت استعادته. أُغلقت عملية الجلسة."), 15_000);
          },
        },
        events.signal,
      ));
      const streamDeadline = AbortSignal.any([startup.signal, AbortSignal.timeout(10_000)]);
      await new Promise<void>((resolve, reject) => {
        const abort = () => reject(streamDeadline.reason);
        streamDeadline.addEventListener("abort", abort, { once: true });
        if (streamDeadline.aborted) abort();
        void streamReady.then(() => {
          streamDeadline.removeEventListener("abort", abort);
          resolve();
        });
      });
      if (gen !== this.generation) return;

      const info = await this.ensureSession(server.client);
      if (gen !== this.generation) return;
      if (!hasRules(info.permissions, this.rules)) {
        this.log.error("أرجع OpenCode صلاحيات جلسة غير المطلوبة", { data: { permissions: JSON.stringify(info.permissions ?? null) } });
        return this.fail(POLICY_MESSAGE);
      }
      this.reportSessionId(info.id);
      await this.afterReady(gen);
      if (gen !== this.generation) return;
      this.ready = true;
      const body = this.queued.splice(0).join("\n\n");
      const files = this.queuedFiles.splice(0);
      const command = this.queuedCommand;
      this.queuedCommand = null;
      if (command) this.submit(command.args, command.files, command.name);
      if (body) this.submit(body, files);
    } catch (err) {
      if (gen !== this.generation) return;
      this.fail(`تعذّر تشغيل OpenCode: ${(err as Error).message}`, err);
    } finally {
      if (gen === this.generation) {
        this.launching = false;
        this.startup = null;
      }
    }
  }

  /** بعد الجاهزية: قائمة النماذج (مزوّد / نموذج) ومستويات الجهد للنموذج الحالي */
  protected async afterReady(gen: number): Promise<void> {
    // النموذج والجهد المحفوظين ينطبقون على الجلسة المستأنفة قبل أول رسالة
    this.modelDirty = this.options.model !== undefined || this.options.effort != null;
    try {
      await this.loadCatalog();
    } catch (err) {
      this.log.warn("تعذّر تحميل قائمة نماذج OpenCode", { err });
    }
    if (gen !== this.generation) return;
    if (this.catalog) this.host.onModels?.(this.modelChoices());
    this.host.onEffortOptionsChanged?.();
    // 2.4.4 يحمّل كتالوج النماذج بالخلفية: أول ما يجهز ممكن يرجع [] والافتراضي null (جرّبناه)، فنعيد بالخلفية
    if (!this.catalogReady) void this.retryCatalog(gen);
  }

  private async retryCatalog(gen: number) {
    for (let i = 0; i < 10 && gen === this.generation && !this.catalogReady; i++) {
      const before = this.catalog?.length ?? 0;
      await new Promise((r) => setTimeout(r, 1000));
      if (gen !== this.generation) return;
      try {
        await this.loadCatalog();
      } catch {
        continue;
      }
      if (gen === this.generation && this.catalog && this.catalog.length > before) {
        // النموذج المحفوظ ممكن يتغيّر مزوّده بعد ما انعرفت القائمة
        if (this.options.model) this.modelDirty = true;
        this.host.onModels?.(this.modelChoices());
        this.host.onEffortOptionsChanged?.();
      }
    }
    // مزوّد ما ظهر أبداً: اللي وصل هو القائمة، وما نبقى ننتظره
    if (gen === this.generation && this.catalog?.length) this.catalogReady = true;
  }

  // ------------------------------------------------------------------ النماذج والجهد

  /** نماذج المحادثة المفعّلة من مزوّدي OpenCode (GET /api/model) */
  private catalog: ModelInfo[] | null = null;
  /** وصلت القائمة نفسها (مو الافتراضي لحاله)، فالنموذج اللي مو فيها ما يشتغل */
  private catalogReady = false;
  private providerNames = new Map<string, string>();
  private defaultModel: ModelRef | null = null;
  /** المفتاح اللي اشتغلت به العملية الحالية */
  private goKey: string | null = null;
  private keyVersion = "";
  private modelsVersion = 0;
  /** مزوّدون مررناهم للعملية الحالية ولازم تظهر نماذجهم */
  private expected: string[] = [];
  /** النموذج أو الجهد تغيّر: يُطبّق على الجلسة قبل الرسالة الجاية */
  private modelDirty = false;

  private async loadCatalog(signal?: AbortSignal) {
    const client = this.client;
    if (!client) return;
    const loc = OpenCodeClient.location(this.options.cwd);
    const [models, providers, def] = await Promise.all([
      client.request<{ data: ModelInfo[] }>("GET", "/api/model", { query: loc, ...(signal ? { signal } : {}) }),
      client.request<{ data: ProviderInfo[] }>("GET", "/api/provider", { query: loc, ...(signal ? { signal } : {}) }).catch(() => ({ data: [] as ProviderInfo[] })),
      client.request<{ data: ModelInfo | null }>("GET", "/api/model/default", { query: loc, ...(signal ? { signal } : {}) }).catch(() => ({ data: null })),
    ]);
    this.providerNames = new Map(providers.data.map((p) => [p.id, p.name]));
    const usable = (m: ModelInfo) => m.enabled !== false && m.status !== "deprecated" && (!m.type || m.type === "chat") && this.runnable(m);
    this.catalog = (models.data ?? []).filter(usable);
    // تجي على دفعتين (جرّبناه على 2.4.4): نماذج OpenCode والخوادم المحلية، وبعدها بلحظات المزوّدون اللي في الإعداد
    this.catalogReady = !!models.data?.length && this.expected.every((id) => models.data.some((m) => m.providerID === id));
    // في 2.4.4 مع المزوّد المجاني المفعّل تلقائياً بس: /api/model يرجع [] والافتراضي موجود (جرّبناه)، فنضيفه للقائمة
    if (def.data && usable(def.data) && !this.catalog.some((m) => m.providerID === def.data!.providerID && m.id === def.data!.id)) this.catalog.unshift(def.data);
    const first = def.data && usable(def.data) ? def.data : this.catalog.find((m) => m.id === FREE_DEFAULT) ?? this.catalog[0];
    this.defaultModel = first ? { providerID: first.providerID, id: first.id } : null;
    // افتراضي OpenCode ما يشتغل عندنا: لازم نحدد البديل، وإلا الجلسة تاخذ الافتراضي نفسه
    if (first && def.data && first !== def.data && !usable(def.data)) this.modelDirty = true;
  }

  /**
   * النموذج يشتغل فعلاً باتصالنا؟ حساب OpenCode ممنوع بالسياسة (opencode-profile.ts)، لكن لو اتصاله محفوظ عند OpenCode
   * تعرض القائمة كل نماذجه المدفوعة، وأي واحد منها يفشل بـ provider.no-route (جرّبناه على 2.4.4). فمنه المجاني بس، وGo بمفتاحه.
   */
  private runnable(m: ModelInfo): boolean {
    if (m.providerID === GO) return !!this.goKey;
    return m.providerID !== "opencode" || !m.cost?.some((c) => (c.input ?? 0) > 0 || (c.output ?? 0) > 0);
  }

  private modelLabel(m: { providerID: string; id: string; name?: string }) {
    return `${this.providerNames.get(m.providerID) ?? m.providerID} / ${m.name ?? m.id}`;
  }

  /** القائمة بدون محادثة ولا جلسة: خادم مؤقت يشتغل لين تجهز نماذجه وينقفل. null = ما وصلت القائمة */
  async probeModels(log: ScopedLogger, signal: AbortSignal): Promise<ModelChoice[] | null> {
    const spec = this.launchSpec();
    if (!spec) return null;
    // مجلد فاضي: القائمة ما تتأثر بمشروع
    const cwd = path.join(userDataDir(), "model-probe");
    mkdirSync(cwd, { recursive: true });
    this.options = { cwd, uploadsDir: cwd, log };
    this.goKey = openCodeKey();
    // الإيقاف ما ينتظر مزوّداً بطيئاً
    let stop = () => {};
    const stopped = new Promise<null>((r) => (stop = () => r(null)));
    if (signal.aborted) return null;
    signal.addEventListener("abort", stop, { once: true });
    const providers = await Promise.race([openCodeProviders(), stopped]).finally(() => signal.removeEventListener("abort", stop));
    if (!providers || signal.aborted) return null;
    this.expected = Object.keys(providers);
    this.server = await startServer({ goKey: this.goKey, providers, spec, cwd, rules: PLAN_RULES, signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]), log, readyTimeoutMs: this.readyTimeoutMs, extraEnv: this.extraEnv });
    try {
      for (let i = 0; i < 20 && !this.catalogReady && !signal.aborted; i++) {
        if (i) await new Promise((r) => setTimeout(r, 500));
        await this.loadCatalog(signal);
      }
      return this.catalog?.length ? this.modelChoices() : null;
    } catch (err) {
      if (signal.aborted) return null;
      throw err;
    } finally {
      await this.teardown();
    }
  }

  /** القائمة كما تعرضها الواجهة: الافتراضي أولاً، ثم اللي على الجهاز، ثم المجاني، والقيمة مزوّد/نموذج */
  private modelChoices(): ModelChoice[] {
    const def = this.defaultModel && this.catalog?.find((m) => m.providerID === this.defaultModel!.providerID && m.id === this.defaultModel!.id);
    const out: ModelChoice[] = [{ value: DEFAULT_MODEL, label: "الافتراضي", description: def ? `الافتراضي في OpenCode: ${this.modelLabel(def)}` : "النموذج الافتراضي في إعدادات OpenCode" }];
    for (const m of this.catalog ?? []) {
      const value = `${m.providerID}/${m.id}`;
      if (!MODEL_ID.test(value)) continue;
      const efforts = variantIds(m).filter(isReasoningEffort);
      const local = onThisDevice(m);
      const free = !local && !!m.cost?.length && m.cost.every((c) => !c.input && !c.output);
      const light = modelFit({ tools: m.capabilities?.tools, context: m.limit?.context || undefined }) === "light";
      out.push({ value, label: this.modelLabel(m), ...(efforts.length ? { supportedEfforts: efforts } : {}), ...(local ? { local } : {}), ...(free ? { free } : {}), ...(light ? { light } : {}) });
    }
    const rank = (m: ModelChoice) => (m.value === DEFAULT_MODEL ? 0 : m.local ? 1 : m.free ? 2 : 3);
    return out.sort((a, b) => rank(a) - rank(b));
  }

  /** النموذج المختار (مزوّد/نموذج) أو الافتراضي */
  private currentModel(): ModelRef | null {
    const v = this.options.model;
    const slash = v ? v.indexOf("/") : -1;
    if (v && slash > 0) {
      const ref = { providerID: v.slice(0, slash), id: v.slice(slash + 1) };
      const listed = (providerID: string) => this.catalog?.some((m) => m.providerID === providerID && m.id === ref.id);
      // نموذج محفوظ باسم حساب OpenCode، والمستخدم عنده نفسه في Go
      return ref.providerID === "opencode" && !listed("opencode") && listed(GO) ? { ...ref, providerID: GO } : ref;
    }
    if (v) this.log.warn("اسم النموذج ليس بصيغة مزوّد/نموذج؛ يُستخدم الافتراضي", { data: { model: v } });
    return this.defaultModel;
  }

  private currentInfo(): ModelInfo | undefined {
    const ref = this.currentModel();
    return ref ? this.catalog?.find((m) => m.providerID === ref.providerID && m.id === ref.id) : undefined;
  }

  /** مرجع النموذج مع الجهد كـ variant (لو النموذج يدعمه) */
  private modelRef(): ModelRef | null {
    const ref = this.currentModel();
    if (!ref) return null;
    const effort = this.options.effort;
    const info = this.currentInfo();
    const variants = info ? variantIds(info) : [];
    return effort && variants.includes(effort) ? { ...ref, variant: effort } : ref;
  }

  protected createExtras(): Record<string, unknown> {
    const ref = this.options.model ? this.currentModel() : null;
    return ref ? { model: ref } : {};
  }

  setModel(model: string | undefined) {
    this.options.model = model;
    this.modelDirty = true;
    this.host.onEffortOptionsChanged?.();
  }

  setEffort(effort: ReasoningEffort | null) {
    this.options.effort = effort;
    this.modelDirty = true;
  }

  /** مستويات الجهد = variants النموذج الحالي اللي هي مستويات SeeWork؛ undefined قبل ما تنعرف القائمة */
  effortOptions(): readonly ReasoningEffort[] | undefined {
    if (!this.catalog) return undefined;
    const info = this.currentInfo();
    return info ? variantIds(info).filter(isReasoningEffort) : [];
  }

  async loadEffortOptions() {
    if (!(await this.awaitReady())) throw new Error("OpenCode غير جاهز.");
    if (this.catalog) return;
    await this.loadCatalog();
    this.host.onEffortOptionsChanged?.();
  }

  protected async beforePrompt(client: OpenCodeClient, sessionId: string): Promise<void> {
    // القائمة تتحمّل بالخلفية، ونحتاجها لنعرف مزوّد النموذج وهل يشتغل
    const waits = () => !this.catalogReady && (!this.catalog?.length || (!!this.options.model && !this.currentInfo()));
    for (let i = 0; i < 40 && this.modelDirty && waits() && this.client === client; i++) await new Promise((r) => setTimeout(r, 250));
    this.replaceDeadModel();
    if (!this.modelDirty) return;
    this.modelDirty = false;
    const model = this.modelRef();
    if (!model) return;
    try {
      await client.request("POST", `/api/session/${sessionId}/model`, { body: { model } });
    } catch (err) {
      this.log.warn("تعذّر تغيير نموذج OpenCode؛ سيكمل الدور بالنموذج الحالي", { err });
    }
  }

  /** نموذج OpenCode محفوظ وما يشتغل باتصالنا: نكمّل بالافتراضي اللي يشتغل ونقول للمستخدم، بدل ما يفشل كل دور */
  private replaceDeadModel() {
    const ref = this.options.model ? this.currentModel() : null;
    if (!ref || (ref.providerID !== "opencode" && ref.providerID !== GO) || !this.catalogReady || this.currentInfo() || !this.defaultModel) return;
    const info = this.catalog?.find((m) => m.providerID === this.defaultModel!.providerID && m.id === this.defaultModel!.id);
    const next = `${this.defaultModel.providerID}/${this.defaultModel.id}`;
    const [from, to] = [`${ref.providerID}/${ref.id}`, info?.name ?? next];
    this.options.model = next;
    this.modelDirty = true;
    this.host.onModelReplaced?.(next, this.goKey
      ? `${from} ليس ضمن النماذج التي يتيحها مفتاح OpenCode Go، فأُكملت المحادثة بـ ${to}.`
      : `${from} يحتاج إلى مفتاح OpenCode Go، فأُكملت المحادثة بـ ${to}. احفظ المفتاح من الإعدادات لاستخدامه.`);
  }

  /** ينتظر جاهزية العملية والجلسة؛ false لو فشل التشغيل أو انتهت المهلة */
  protected async awaitReady(ms = 20_000): Promise<boolean> {
    if (!this.server && !this.launching) void this.launch();
    const until = Date.now() + ms;
    while (!this.ready && (this.server || this.launching) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    return this.ready;
  }

  /** يستأنف جلسة OpenCode السابقة (ويعيد فرض القواعد عليها)، أو ينشئ جديدة بالقواعد */
  protected async ensureSession(client: OpenCodeClient): Promise<SessionInfo> {
    const directory = this.options.cwd;
    if (this.sessionId) {
      try {
        const endpoint = `/api/session/${encodeURIComponent(this.sessionId)}`;
        const existing = (await client.request<{ data: SessionInfo }>("GET", endpoint)).data;
        if (existing.parentID != null) throw new Error(SUBAGENT_POLICY_DENIED);
        if (existing.id !== this.sessionId || !sameDirectory(existing.location?.directory, directory)) throw new Error(POLICY_MESSAGE);
        await client.request("PATCH", endpoint, { body: { permissions: this.rules } });
        const updated = (await client.request<{ data: SessionInfo }>("GET", endpoint)).data;
        if (updated.parentID != null) throw new Error(SUBAGENT_POLICY_DENIED);
        if (updated.id !== existing.id || !sameDirectory(updated.location?.directory, directory)) throw new Error(POLICY_MESSAGE);
        return updated;
      } catch (err) {
        if (!(err instanceof OpenCodeHttpError && err.status === 404)) throw err;
        this.sessionId = undefined;
        this.lastReportedId = undefined;
        this.onResumeMissing((err as Error).message);
      }
    }
    const body: Record<string, unknown> = { location: { directory }, permissions: this.rules, ...this.createExtras() };
    const info = (await client.request<{ data: SessionInfo }>("POST", "/api/session", { body })).data;
    if (info?.parentID != null) throw new Error(SUBAGENT_POLICY_DENIED);
    if (!/^ses_[\w-]+$/.test(info?.id) || !sameDirectory(info.location?.directory, directory)) throw new Error(POLICY_MESSAGE);
    return info;
  }

  /** جلسة OpenCode السابقة ما عادت موجودة */
  protected onResumeMissing(reason: string) {
    this.host.onResumeFailed(reason);
  }

  /** فشل يوقف الجلسة: رسالة عربية للمستخدم، ونقتل العملية، والحالة error */
  protected fail(message: string, err?: unknown) {
    this.log.error("فشل تشغيل OpenCode", { err, data: { message: clip(message, 300) } });
    void this.teardown().catch((error) => this.log.error("تعذّر تأكيد إغلاق OpenCode", { err: error }));
    this.queued = [];
    this.queuedFiles = [];
    this.queuedCommand = null;
    this.host.onError(message);
    this.host.onEnded();
  }

  private onExit(gen: number, detail: string) {
    if (gen !== this.generation) return;
    this.log.error("توقفت عملية OpenCode بشكل غير متوقع", { data: { detail, pending: this.pending.size } });
    void this.teardown(false).catch((err) => this.log.warn("تعذّر تنظيف OpenCode بعد التوقف", { err }));
    this.queued = [];
    this.queuedFiles = [];
    this.queuedCommand = null;
    this.host.onError(crashMessage(detail));
    this.host.onEnded();
  }

  /** يقتل العملية بشجرتها ويصفّر حالة التشغيل؛ معرّف الجلسة يبقى للاستئناف */
  protected async teardown(kill = true): Promise<void> {
    this.generation++;
    this.startup?.abort();
    this.startup = null;
    const startingServer = this.startingServer;
    this.startingServer = null;
    const server = this.server;
    this.server = null;
    this.ready = false;
    this.launching = false;
    this.busy = false;
    this.stopping = false;
    this.events?.abort();
    this.events = null;
    clearTimeout(this.streamTimeout);
    this.streamTimeout = undefined;
    this.submission = Promise.resolve();
    this.seenEvents.clear();
    this.tools.clear();
    this.deltas.clear();
    this.turnText = "";
    this.abortPending();
    this.answered.clear();
    this.onTeardown();
    if (startingServer) this.shutdown = startingServer.then((started) => started.kill(), () => {});
    if (kill && server) this.shutdown = server.kill().then(() => {
      this.log.info("أُنهيت عملية OpenCode وأبناؤها", { data: { pid: server.child.pid } });
    });
    await this.shutdown;
  }

  protected onTeardown() {}

  private abortPending() {
    for (const ac of this.pending.values()) ac.abort();
    this.pending.clear();
  }

  protected reportSessionId(id: string) {
    this.sessionId = id;
    if (id === this.lastReportedId) return;
    this.lastReportedId = id;
    this.host.onEngineSessionId(id);
  }

  // ------------------------------------------------------------------ الأدوار

  private submit(text: string, files: { uri: string; name: string }[], command?: string) {
    const gen = this.generation;
    this.submission = this.submission.then(async () => {
      if (gen === this.generation && !this.stopping) await this.prompt(text, files, command);
    });
  }

  private async prompt(text: string, files: { uri: string; name: string }[], command?: string) {
    const { client, sessionId } = this;
    if (!client || !sessionId) return;
    const gen = this.generation;
    const starting = !this.busy;
    if (starting) {
      this.busy = true;
      this.turnNumber++;
      this.stopping = false;
      this.lastError = null;
      this.turnText = "";
      this.onTurnStart();
    }
    try {
      if (starting) await this.beforePrompt(client, sessionId);
      if (gen !== this.generation || this.stopping) return;
      // نقل السياق بعد تبديل المحرّك: قبل رسالة المستخدم مباشرة (أوامر OpenCode تبقى كما هي)
      const handoff = command ? "" : this.options.handoff?.() ?? "";
      if (handoff) text = `${handoff}\n\n${text}`;
      const instructions = starting && !command && this.options.projectTrusted?.() === true ? workspaceInstructions(this.options.cwd) : "";
      const sent = this.instructionsSent;
      if (instructions && (sent?.sessionId !== sessionId || sent.text !== instructions)) {
        this.instructionsSent = { sessionId, text: instructions };
        text = `[Workspace instructions from AGENTS.md]\n${instructions}\n[End of workspace instructions]\n\n${text}`;
      }
      // ذاكرة المشروع من SeeWork وCLAUDE.md (AGENTS.md فوق): مرة وحدة لكل جلسة OpenCode (أول رسالة بعد تشغيل المحوّل)
      // الأمر (/review src) نصه معطيات له، فالتعليمات تنتظر أول رسالة عادية
      if (starting && !command && this.memorySentTo !== sessionId) {
        this.memorySentTo = sessionId;
        const memory = this.options.memory?.() ?? "";
        if (memory) text = `[SeeWork project memory]\n${memory}\n[End of project memory]\n\n${text}`;
        const claudeMd = loadProjectInstructions(this.options.cwd, undefined, { skipAgents: true });
        if (claudeMd) text = `[Project instructions]\n${claudeMd}\n[End of project instructions]\n\n${text}`;
      }
      // steer: لو الدور شغّال تدخل الرسالة قبل نداء النموذج الجاي (مثل turn/steer في Codex)
      if (command) await client.request("POST", `/api/session/${sessionId}/command`, { timeoutMs: PROMPT_TIMEOUT_MS, body: { name: command, text, ...(files.length ? { files } : {}), delivery: "steer" } });
      else await client.request("POST", `/api/session/${sessionId}/prompt`, { timeoutMs: PROMPT_TIMEOUT_MS, body: { text, ...(files.length ? { files } : {}), delivery: "steer" } });
    } catch (err) {
      if (gen !== this.generation) return;
      this.log.error("تعذّر إرسال الرسالة إلى OpenCode", { err });
      // A timed-out request may have reached the engine. Close it before a retry can submit another turn.
      this.fail(`تعذّر إرسال الرسالة إلى OpenCode: ${clip((err as Error).message, 300)}`, err);
    }
  }

  protected onTurnStart() {}

  /** نهاية الدور من session.execution.* */
  private finishTurn(kind: "succeeded" | "failed" | "interrupted", error?: { message?: string; type?: string }) {
    if (!this.busy) return this.log.debug("نهاية دور لم نبدأه؛ تم تجاهلها", { data: { kind } });
    this.flushDeltas();
    this.busy = false;
    this.stopping = false;
    this.abortPending();
    let plan: string | undefined;
    if (this.options.planMode && kind === "succeeded") plan = this.turnText.match(PROPOSED_PLAN)?.[1]?.trim() || undefined;
    let errorMessage: string | undefined;
    const failed = kind === "failed";
    if (failed) {
      const raw = clip(error?.message ?? this.lastError ?? "خطأ غير معروف", 400);
      errorMessage = this.accountProblem(error?.type) ?? `انتهى الدور بخطأ من OpenCode: ${raw}`;
      this.log.warn("فشل دور OpenCode", { data: { type: error?.type, message: raw } });
    } else this.log.info("انتهى دور OpenCode", { data: { kind } });
    this.turnText = "";
    this.host.onTurnDone({ plan, isError: failed, errorMessage, ...(failed && error?.type && !this.accountProblem(error.type) ? { errorCode: error.type } : {}), ...this.turnResultExtras() });
  }

  /** نموذج يحتاج مفتاح Go أو مفتاحه مرفوض: نقول وش المطلوب بدل «النموذج غير متاح» */
  private accountProblem(type?: string): string | undefined {
    const ref = this.currentModel();
    if (!ref) return undefined;
    if (ref.providerID !== "opencode" && ref.providerID !== GO)
      return type === "provider.no-route" ? `${ref.providerID}/${ref.id} غير متاح الآن. تأكد أن خادمه يعمل وأن مفتاحه محفوظ في إعدادات المزوّدين، أو اختر نموذجاً آخر.` : undefined;
    if (type === "provider.auth" && ref.providerID === GO) return "رفض OpenCode مفتاح Go المحفوظ. احفظ مفتاحاً جديداً من الإعدادات وأرسل رسالتك مرة أخرى.";
    if (type !== "provider.no-route") return undefined;
    const name = `${ref.providerID}/${ref.id}`;
    return this.goKey
      ? `${name} ليس ضمن النماذج التي يتيحها مفتاح OpenCode Go. اختر نموذجاً من القائمة.`
      : `${name} يحتاج إلى اشتراك OpenCode، وSeeWork لا يستخدم حسابك في تطبيق OpenCode. احفظ مفتاح OpenCode Go من الإعدادات، أو اختر نموذجاً مجانياً من القائمة.`;
  }

  /** الاستخدام تراكمياً منذ start() (يبقى بعد موت العملية) ونموذج الدور */
  protected turnResultExtras(): { usage?: EngineUsage; models?: string[] } {
    const ref = this.currentModel();
    return { usage: { ...this.usage }, ...(ref ? { models: [`${ref.providerID}/${ref.id}`] } : {}) };
  }

  // ------------------------------------------------------------------ الاستخدام والأوامر وحدود الخطة

  private usage: Required<EngineUsage> = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0 };
  /** معرّفات أحداث شفناها (إعادة الاتصال ممكن تكرر حدثاً): ما نحسب الاستخدام مرتين */
  private seenEvents = new Set<string>();

  /**
   * session.step.ended لكل نداء للنموذج: input بدون المقروء من الكاش (جرّبناه: input 49 مع cache.read 21504)،
   * والتفكير (reasoning) ينحسب مع المخرجات. cost بالدولار كما يحسبه OpenCode (0 للنماذج المجانية)
   */
  protected onStepEnded(d: Record<string, unknown>) {
    const t = d.tokens as Partial<{ input: number; output: number; reasoning: number; cache: { read?: number; write?: number } }> | undefined;
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
    this.usage.inputTokens += n(t?.input);
    this.usage.outputTokens += n(t?.output) + n(t?.reasoning);
    this.usage.cacheReadTokens += n(t?.cache?.read);
    this.usage.cacheCreationTokens += n(t?.cache?.write);
    this.usage.costUsd += n(d.cost);
    this.host.onUsage?.({ ...this.usage });
    this.host.onContext?.(n(t?.input) + n(t?.cache?.read) + n(t?.cache?.write) + n(t?.output) + n(t?.reasoning), this.currentInfo()?.limit?.context);
  }

  /** أسماء أوامر OpenCode (من GET /api/command)؛ /اسم في الرسالة ينرسل كأمر بدل نص */
  private commandNames = new Set<string>();

  async commands(): Promise<EngineCommand[]> {
    if (!(await this.awaitReady()) || !this.client) return [];
    try {
      const res = await this.client.request<{ data: CommandInfo[] }>("GET", "/api/command", { query: OpenCodeClient.location(this.options.cwd) });
      const out: EngineCommand[] = [];
      this.commandNames.clear();
      for (const c of res.data ?? []) {
        const name = commandName(c?.name);
        if (!name || name !== c.name || this.commandNames.has(name)) continue;
        this.commandNames.add(name);
        out.push({ name, description: commandText(c.description) });
      }
      return out;
    } catch (err) {
      this.log.warn("تعذّر جلب أوامر OpenCode", { err });
      return [];
    }
  }

  /**
   * حدود OpenCode Console (GET /api/experimental/usage/limits): نوافذ OpenCode Go والميزانيات.
   * null = OpenCode ما يبلّغ عن حدود (مو مسجّل في Console)، والخادم يكتب سطراً يقول كذا
   */
  async planUsage(): Promise<{ subscription: string | null; limits: PlanLimit[] } | null> {
    if (!(await this.awaitReady()) || !this.client) throw new Error("OpenCode غير جاهز.");
    const res = await this.client.request<{ data: UsageLimits | null }>("GET", "/api/experimental/usage/limits", { query: OpenCodeClient.location(this.options.cwd) });
    return res.data ? opencodePlan(res.data) : null;
  }

  // ------------------------------------------------------------------ الأحداث

  /** بعد رجوع بث الأحداث: طلبات الإذن والأسئلة اللي ممكن فاتتنا، ونهاية دور فاتت */
  private async resync(gen: number) {
    const { client, sessionId } = this;
    this.log.info("عاد بث أحداث OpenCode؛ تُعاد المزامنة");
    if (!client || !sessionId || !this.busy || this.stopping) return;
    const turn = this.turnNumber;
    const current = () => gen === this.generation && turn === this.turnNumber && this.busy && !this.stopping;
    try {
      await this.submission;
      if (!current()) return;
      const existing = [...this.pending];
      const [perms, forms] = await Promise.all([
        client.request<{ data: PermissionRequest[] }>("GET", `/api/session/${sessionId}/permission`),
        client.request<{ data: FormInfo[] }>("GET", `/api/session/${sessionId}/form`),
      ]);
      if (!current()) return;
      const outstanding = new Set([...perms.data, ...forms.data].filter((request) => request.sessionID === sessionId).map((request) => request.id));
      for (const [id, controller] of existing) {
        if (this.pending.get(id) === controller && !outstanding.has(id) && !this.answered.has(id)) controller.abort();
      }
      for (const p of perms.data) if (!this.pending.has(p.id) && !this.answered.has(p.id)) void this.onPermission(p);
      for (const f of forms.data ?? []) if (!this.pending.has(f.id) && !this.answered.has(f.id)) void this.onForm(f);
      if (this.busy) {
        const active = await client.request<ActiveSessions>("GET", "/api/session/active");
        if (!current()) return;
        if (!Object.hasOwn(active.data, sessionId)) this.finishTurn("failed", { message: "انقطع البث وتعذّر التحقق من نتيجة الدور." });
      }
    } catch (err) {
      if (current()) this.fail("تعذّرت إعادة المزامنة مع OpenCode. أُغلقت عملية الجلسة.", err);
    }
  }

  protected onEvent(e: OpenCodeEvent) {
    if (e.id) {
      if (this.seenEvents.has(e.id)) return;
      this.seenEvents.add(e.id);
      if (this.seenEvents.size > 2000) this.seenEvents.delete(this.seenEvents.values().next().value as string);
    }
    const d = e.data ?? {};
    const sid = typeof d.sessionID === "string" ? d.sessionID : undefined;
    if ((e.type === "session.created" || e.type === "session.forked") && this.sessionId && d.parentID === this.sessionId) {
      this.log.warn("أبلغ OpenCode عن جلسة فرعية غير متوقعة", { data: { engineSessionId: this.sessionId, subagentId: sid } });
      return this.fail(SUBAGENT_POLICY_DENIED);
    }
    if (e.type === "form.created") {
      const form = d.form as FormInfo | undefined;
      if (form && form.sessionID === this.sessionId) void this.onForm(form);
      return;
    }
    if (!sid || sid !== this.sessionId) return;
    switch (e.type) {
      case "session.tool.input.started":
        if (typeof d.id === "string" && typeof d.name === "string") this.tools.set(d.id, d.name);
        return;
      case "session.tool.called": {
        if (typeof d.id !== "string") return;
        const input = (d.input ?? {}) as Record<string, unknown>;
        const raw = this.tools.get(d.id);
        const name = toolName(raw);
        // أدوات SeeWork بنفس شكل Codex: «MCP: seework/update_plan»
        this.host.onToolUse(name, name === "MCP" && raw ? `seework/${raw.slice("seework_".length)}` : toolSummary(name, input, this.options.cwd));
        const file = input.path ?? input.filePath ?? input.file_path;
        if (name === "Read" && typeof file === "string" && !partialRead(input)) this.host.onFileRead?.(d.id, file);
        return;
      }
      case "session.tool.success":
      case "session.tool.failed":
        if (typeof d.id === "string") {
          this.tools.delete(d.id);
          // أمر انتهى برمز غير الصفر يجي success ومعه metadata.exit
          const exit = (d.metadata as { exit?: unknown } | undefined)?.exit;
          const exitCode = typeof exit === "number" ? exit : undefined;
          const failed = e.type === "session.tool.failed";
          this.host.onToolDone(
            d.id,
            failed || exitCode !== undefined ? { ...(exitCode !== undefined ? { exitCode } : {}), ...(failed ? { failed: true } : {}), ...(failed || exitCode ? { output: outputText(d) } : {}) } : undefined,
          );
        }
        return;
      case "session.text.delta": {
        const key = `${String(d.assistantMessageID)}:${String(d.ordinal)}`;
        const delta = typeof d.delta === "string" ? d.delta : "";
        this.host.onTextDelta?.(delta, !this.deltas.has(key));
        this.deltas.set(key, (this.deltas.get(key) ?? "") + delta);
        return;
      }
      case "session.text.ended": {
        const key = `${String(d.assistantMessageID)}:${String(d.ordinal)}`;
        this.deltas.delete(key);
        if (typeof d.text === "string") this.emitText(d.text);
        return;
      }
      case "session.reasoning.ended":
        if (typeof d.text === "string" && d.text.trim()) this.host.onThinking?.(d.text);
        return;
      case "session.step.ended":
        return this.onStepEnded(d);
      case "session.step.failed":
        this.lastError = typeof (d.error as { message?: unknown } | undefined)?.message === "string" ? (d.error as { message: string }).message : this.lastError;
        return;
      case "session.execution.succeeded":
        return this.finishTurn("succeeded");
      case "session.execution.failed":
        return this.finishTurn("failed", d.error as { message?: string; type?: string } | undefined);
      case "session.execution.interrupted":
        return this.finishTurn("interrupted");
      case "permission.asked":
        return void this.onPermission(d as unknown as PermissionRequest);
      case "permission.replied":
      case "form.replied":
      case "form.cancelled": {
        // OpenCode حلّ الطلب بنفسه (مثلاً رفض طلباً ثانياً في نفس الخطوة): نقفل البطاقة كـ «أُلغي»
        const id = typeof d.requestID === "string" ? d.requestID : typeof d.id === "string" ? d.id : undefined;
        if (id && !this.answered.has(id)) this.pending.get(id)?.abort();
        return;
      }
    }
  }


  private emitText(text: string) {
    this.turnText = this.turnText ? `${this.turnText}\n\n${text}` : text;
    const shown = this.options.planMode ? text.replace(PROPOSED_PLAN, "").trimEnd() : text;
    if (shown.trim()) this.host.onText(shown);
  }

  /** نص بُث وما وصل له session.text.ended (انقطع الدور مثلاً) */
  private flushDeltas() {
    for (const text of this.deltas.values()) if (text.trim()) this.emitText(text);
    this.deltas.clear();
  }

  // ------------------------------------------------------------------ طلبات الموافقة

  private async onPermission(p: PermissionRequest) {
    if (!this.busy || this.stopping || p?.sessionID !== this.sessionId || !/^per_[\w-]+$/.test(p?.id) || this.pending.has(p.id) || this.answered.has(p.id)) return;
    const gen = this.generation;
    const ac = new AbortController();
    this.pending.set(p.id, ac);
    try {
      const req = this.toApproval(p, ac.signal);
      if (!req) {
        // ما نعرف وش التغيير: نرفض بدل ما نوافق على شي ما شافه المستخدم
        this.log.warn("طلب إذن من OpenCode لا يمكن عرضه؛ تم رفضه", { data: { action: p.action } });
        return void (await this.reply(p, "reject", "SeeWork could not show this request to the user."));
      }
      const decision = await this.host.requestApproval(req);
      if (gen !== this.generation || this.stopping || ac.signal.aborted) return;
      if (decision.approved) await this.reply(p, "once");
      else await this.reply(p, "reject", this.stopping ? undefined : decision.reason ? `The user rejected this. Reason: ${decision.reason}` : undefined);
    } catch (err) {
      if (gen === this.generation && !ac.signal.aborted) this.fail("تعذّر عرض طلب موافقة OpenCode.", err);
    } finally {
      if (this.pending.get(p.id) === ac) this.pending.delete(p.id);
    }
  }

  private async reply(p: PermissionRequest, decision: "once" | "reject", message?: string) {
    const client = this.client;
    if (!client) return;
    const gen = this.generation;
    this.answered.add(p.id);
    try {
      await client.request("POST", `/api/session/${p.sessionID}/permission/${p.id}/reply`, { body: { decision, ...(message ? { message } : {}) } });
    } catch (err) {
      // 404: OpenCode حلّه بنفسه (رفض طلب ثاني في نفس الخطوة يلغي الباقي)
      if (err instanceof OpenCodeHttpError && err.status === 404) return this.log.debug("طلب إذن انتهى قبل ردنا", { data: { action: p.action } });
      if (gen === this.generation && !this.stopping) this.fail("تعذّر تأكيد رد الموافقة في OpenCode. أُغلقت عملية الجلسة.", err);
    }
  }

  /** طلب إذن OpenCode ← طلب موافقة SeeWork (نفس بطاقات Claude وCodex) */
  private toApproval(p: PermissionRequest, signal: AbortSignal): ApprovalRequest | null {
    if (!Array.isArray(p.resources) || !p.resources.every((resource) => typeof resource === "string")) return null;
    const cwd = this.options.cwd;
    const first = p.resources?.[0] ?? "";
    const callId = p.source?.id;
    const origin = { sessionId: p.sessionID };
    const tool = (name: string, input: Record<string, unknown>): ApprovalRequest => ({ kind: "tool", tool: name, input, ...(callId ? { callId } : {}), signal, origin });
    switch (p.action) {
      case "edit": {
        const files = editProposals(p.metadata);
        return files.length ? { kind: "edit", files, signal, origin } : null;
      }
      case "shell":
        // المجلد ينعرض في البطاقة من cwd بلغة الواجهة
        return tool("Shell", { command: p.resources.join(" && ") || first, cwd });
      case "webfetch":
        return tool("WebFetch", { url: first, ...(p.resources.length > 1 ? { urls: p.resources } : {}) });
      case "websearch":
        return tool("WebSearch", { query: first });
      case "external_directory":
        return tool("ExternalDirectory", { path: stripGlob(first), description: "الوصول إلى مسار خارج مجلد الجلسة" });
      case "read":
        return tool("Read", { file_path: path.resolve(cwd, first) });
      case "glob":
      case "grep":
        return tool(p.action === "glob" ? "Glob" : "Grep", { pattern: first });
      default:
        return null;
    }
  }

  // ------------------------------------------------------------------ الأسئلة (forms)

  private async onForm(form: FormInfo) {
    if (!this.busy || this.stopping || form?.sessionID !== this.sessionId || !/^frm_[\w-]+$/.test(form?.id) || this.pending.has(form.id) || this.answered.has(form.id)) return;
    const gen = this.generation;
    const questions = formQuestions(form);
    const client = this.client;
    if (!client) return;
    if (!questions) {
      this.log.warn("سؤال من OpenCode بصيغة لا تدعمها بطاقة الأسئلة؛ تم إلغاؤه", { data: { fields: form.fields?.map((f) => f.type).join(",") } });
      this.answered.add(form.id);
      return void client.request("DELETE", `/api/session/${form.sessionID}/form/${form.id}`).catch((err) => this.log.debug("تعذّر إلغاء السؤال", { err }));
    }
    const ac = new AbortController();
    this.pending.set(form.id, ac);
    try {
      const decision = await this.host.requestApproval({
        kind: "tool", tool: ASK_TOOL, input: { questions: questions.map((q) => q.ask) },
        signal: ac.signal, origin: { sessionId: form.sessionID },
      });
      if (gen !== this.generation || this.stopping || ac.signal.aborted) return;
      this.answered.add(form.id);
      const answers = decision.approved ? (decision.input.answers as Record<string, string> | undefined) : undefined;
      if (!answers) return void (await client.request("DELETE", `/api/session/${form.sessionID}/form/${form.id}`).catch(() => {}));
      const answer = Object.fromEntries(questions.map((q) => [q.field.key, formValue(q.field, answers[q.ask.question] ?? "")]));
      await client.request("POST", `/api/session/${form.sessionID}/form/${form.id}/reply`, { body: { answer } });
    } catch (err) {
      this.log.warn("تعذّر الرد على سؤال OpenCode", { err });
    } finally {
      if (this.pending.get(form.id) === ac) this.pending.delete(form.id);
    }
  }
}

// ------------------------------------------------------------------ مساعدات

function sameDirectory(a: string | undefined, b: string): boolean {
  if (typeof a !== "string" || !path.isAbsolute(a)) return false;
  try {
    return path.relative(realpathSync.native(a), realpathSync.native(b)) === "";
  } catch {
    return false;
  }
}

function workspaceInstructions(cwd: string): string {
  const file = path.join(realpathSync.native(cwd), "AGENTS.md");
  const before = lstatSync(file, { throwIfNoEntry: false });
  if (!before?.isFile() || before.size > 64 * 1024) return "";
  const fd = openSync(file, "r");
  try {
    const after = fstatSync(fd);
    if (!after.isFile() || after.dev !== before.dev || after.ino !== before.ino) return "";
    const buffer = Buffer.alloc(64 * 1024 + 1);
    const bytes = readSync(fd, buffer, 0, buffer.length, 0);
    return bytes < buffer.length ? buffer.toString("utf8", 0, bytes).trim() : "";
  } finally {
    closeSync(fd);
  }
}

/** variants اختياري في الرد الحقيقي (النموذج الافتراضي ممكن يجي بدونه) */
const variantIds = (m: ModelInfo) => (Array.isArray(m.variants) ? m.variants.map((v) => v.id).filter((v): v is string => typeof v === "string") : []);

const iso = (ms: number) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null);

/** حدود OpenCode Console ← حدود الخطة في صفحة الاستهلاك */
export function opencodePlan(u: UsageLimits): { subscription: string | null; limits: PlanLimit[] } {
  const limits: PlanLimit[] = [];
  if (u.go) {
    const windows: [keyof NonNullable<UsageLimits["go"]>, string, number | null][] = [
      ["rolling", "OpenCode Go (النافذة المتجددة)", null],
      ["weekly", "OpenCode Go (كل 7 أيام)", 10080],
      ["monthly", "OpenCode Go (شهرياً)", null],
    ];
    for (const [key, label, windowMins] of windows) {
      const m = u.go[key];
      if (m) limits.push({ label, utilization: typeof m.percent === "number" ? m.percent : null, resetsAt: iso(m.resetsAt), windowMins });
    }
  }
  for (const b of u.budgets ?? []) {
    if (!(b.limit > 0)) continue;
    limits.push({ label: `ميزانية OpenCode Console ($${b.limit})`, utilization: Math.min(100, (b.spent / b.limit) * 100), resetsAt: iso(b.resetsAt) });
  }
  return { subscription: u.go ? "OpenCode Go" : u.workspace.name ?? null, limits };
}

/**
 * نص الرسالة مع المرفقات. كل المرفقات تنرسل في files (file: URL يقرأه خادم OpenCode بنفسه، حتى 20MB):
 * مجلد المرفقات برا مجلد الجلسة، فلو أرسلنا المسار كنص كان الوكيل يحتاج إذن external_directory لكل مرفق
 * (وفي التخطيط ممنوع أصلاً).
 */
export function buildPrompt(text: string, attachments: SavedAttachment[], planning: boolean): { body: string; files: { uri: string; name: string }[] } {
  const body = planning ? `${PLAN_INSTRUCTIONS}\n\n${text}` : text;
  return { body, files: attachments.map((a) => ({ uri: pathToFileURL(a.path).href, name: a.name })) };
}

/** metadata.files لطلب edit: unified diff لكل ملف (added/modified/deleted) */
export function editProposals(metadata: Record<string, unknown> | undefined): EditProposal[] {
  const raw = Array.isArray(metadata?.files) ? (metadata.files as Record<string, unknown>[]) : [];
  const out: EditProposal[] = [];
  for (const f of raw) {
    const file = typeof f?.file === "string" ? f.file : typeof f?.path === "string" ? f.path : "";
    const patch = typeof f?.patch === "string" ? f.patch : "";
    if (!file) return [];
    const movePath = typeof f.movePath === "string" && f.movePath ? { movePath: f.movePath } : {};
    if (f.status === "deleted") out.push({ filePath: file, change: "delete", ...movePath });
    else if (f.status === "added") {
      // ملف جديد: نطبّق الـ diff على محتوى فاضي ونعرض المحتوى كاملاً؛ ما انطبق = خام
      const after = patch ? applyUnifiedDiff("", patch) : null;
      out.push(after !== null ? { filePath: file, change: "content", after, ...movePath } : { filePath: file, change: "patch", diff: patch, ...movePath });
    } else if (patch) out.push({ filePath: file, change: "patch", diff: patch, ...movePath });
    else return [];
  }
  return out;
}

/** مورد external_directory نمط مثل C:\dir\* ؛ نعرض المجلد نفسه */
const stripGlob = (p: string) => p.replace(/[\\/]\*+$/, "") || p;

function toolSummary(name: string, input: Record<string, unknown>, cwd: string): string {
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  if (name === "Shell") return clip(s(input.command), 160);
  const p = s(input.path) || s(input.filePath) || s(input.file_path);
  if (p) {
    const rel = path.relative(cwd, path.resolve(cwd, p));
    return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : p;
  }
  return clip(s(input.url) || s(input.query) || s(input.pattern), 160);
}

const YES = "نعم";
const NO = "لا";

/**
 * حقول سؤال OpenCode ← أسئلة بطاقة SeeWork: الاختيار (string بخيارات وmultiselect) وboolean (نعم/لا).
 * غير كذا (نص حر بدون خيارات، أرقام، external) أو أكثر من 4 = null (نلغي السؤال بدل بطاقة ناقصة)
 */
export function formQuestions(form: FormInfo): { field: FormField; ask: AskQuestion }[] | null {
  const fields = (form.fields ?? []).filter((f) => !f.hidden);
  if (!fields.length || fields.length > 4) return null;
  const out: { field: FormField; ask: AskQuestion }[] = [];
  const seen = new Set<string>();
  for (const f of fields) {
    let question = (f.title || f.description || form.title || f.key).trim();
    if (seen.has(question)) question = `${question} (${f.key})`;
    seen.add(question);
    const header = fields.length === 1 ? "" : clip(form.title, 40);
    if (f.type === "boolean") out.push({ field: f, ask: { question, header, multiSelect: false, options: [{ label: YES, description: "" }, { label: NO, description: "" }] } });
    else if ((f.type === "string" || f.type === "multiselect") && f.options?.length)
      out.push({ field: f, ask: { question, header, multiSelect: f.type === "multiselect", options: f.options.map((o) => ({ label: o.label, description: o.description ?? "" })) } });
    else return null;
  }
  return out;
}

/** جواب البطاقة (نص) ← قيمة الحقل: التسمية ← value، والاختيار المتعدد مصفوفة، والنص الحر كما هو */
export function formValue(field: FormField, answer: string): string | boolean | string[] {
  if (field.type === "boolean") return answer.trim() === YES;
  const byLabel = (label: string) => field.options?.find((o) => o.label === label)?.value ?? label;
  if (field.type === "multiselect") return answer.split(MULTI_ANSWER_SEPARATOR).map((x) => byLabel(x.trim())).filter(Boolean);
  return byLabel(answer.trim());
}
