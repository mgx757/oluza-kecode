import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import * as acp from "@agentclientprotocol/sdk";
import { ASK_TOOL, isSensitivePath, type Engine, type EngineCommand, type ReasoningEffort } from "@seework/shared";
import { atomicWriteFileSync } from "../atomic.js";
import { resolveInProject } from "../edit.js";
import { clip, stderrLevel, stripAnsi } from "../log.js";
import { trackProcess } from "../procs.js";
import { imagesIn, outputText } from "./outputText.js";
import { killTree } from "./check.js";
import type { LaunchSpec } from "./codex-rpc.js";
import { acpAgent, acpEnvironment, acpLaunchSpec, customLaunch, foundProjectConfig, projectConfigNotice, type AcpAgentSpec } from "./acp-agents.js";
import {
  blockText,
  effortState,
  elicitationFields,
  elicitationValue,
  mergeToolCall,
  modelState,
  permissionOutcome,
  placeholderTool,
  promptBlocks,
  safeModeFor,
  safeModeOption,
  sliceLines,
  toApproval,
  toCommands,
  toolLabel,
  toolSummary,
  type KnownToolCall,
} from "./acp-map.js";
import { acpMcpServers, mcpCall, seeworkToolCall } from "./acp-mcp.js";
import type { EngineAdapter, EngineHost, EngineStartOptions, SeeWorkToolSpec, SavedAttachment } from "./types.js";
import { loadProjectInstructions } from "./instructions.js";
import { withVars } from "../projectSecrets.js";
import { partialRead } from "../fileReads.js";

/**
 * محوّل عام لأي وكيل يتكلم ACP (Agent Client Protocol، https://agentclientprotocol.com) على stdio.
 * نفس المحوّل يشغّل Cursor وGemini CLI وأي وكيل ينضاف في acp-agents.ts.
 *
 * SeeWork هو العميل (client) في البروتوكول، والأمان كالتالي:
 *  - كل طلب إذن (session/request_permission) يصير بطاقة موافقة في SeeWork، والرد allow_once أو reject بس.
 *    أبداً allow_always، فكل تعديل وأمر يمر على المستخدم (أو وضع الموافقات في Session).
 *  - نعلن fs.writeTextFile: الوكيل اللي يكتب عن طريقنا ما يكتب شي ما وافق عليه المستخدم. الكتابة المطابقة
 *    لتعديل انوافق عليه تمر، وغيرها تطلب موافقة جديدة. والكتابة داخل مجلد الجلسة بس.
 *  - القراءة (fs/read_text_file) داخل مجلد الجلسة ومجلد المرفقات بس.
 *  - ما نعلن terminal: الوكيل يشغّل أوامره بنفسه بعد طلب إذن.
 *  - وضع الجلسة اللي يتجاوز الموافقات (yolo وأخواتها) نبدّله لوضع آمن، وإذا ما قدرنا نوقف الجلسة.
 */

/** انتظار خروج عملية الوكيل بعد انقطاع الاتصال قبل ما نعتبر الخطأ خطأ دور عادي */
const EXIT_GRACE_MS = 500;
/** أخطاء مكتبة ACP لما ينقفل الاتصال */
const CONNECTION_CLOSED = /connection (closed|ended|lost)|stream (closed|ended)|ACP connection|EPIPE|ECONNRESET/i;

export const acpNotInstalled = (spec: AcpAgentSpec) => {
  if (spec.custom) {
    const r = customLaunch(spec);
    return "message" in r ? `${r.message} ثم أرسل رسالتك من جديد.` : `تعذّر تشغيل ${spec.label}.`;
  }
  return `${spec.label} غير مثبّت على هذا الجهاز. ثبّته من الطرفية بالأمر: ${spec.installCommand} ثم أرسل رسالتك من جديد.`;
};
/** وكيل مضاف انحذف من الإعدادات وجلسته لسا موجودة */
export const acpRemoved = (spec: AcpAgentSpec) => `حُذف الوكيل ${spec.label} من إدارة المحرّكات، فلا يمكن تشغيل جلساته. أضفه من جديد أو ابدأ جلسة بمحرّك آخر.`;
/** Google أوقفت دخول الحسابات الشخصية من Gemini CLI، ويرجعها كأنها «يحتاج دخول»: إعادة الدخول ما تنفع */
const GEMINI_RETIRED = /no longer supported for Gemini Code Assist/i;
export const GEMINI_RETIRED_MESSAGE = "أوقفت Google واجهة Gemini CLI للحسابات الشخصية. استخدم Antigravity بالحساب نفسه، أو شغّل Gemini بمفتاح API.";
export const acpNeedsLogin = (spec: AcpAgentSpec) =>
  spec.loginCommand
    ? `${spec.label} يحتاج إلى تسجيل دخول. شغّل في الطرفية: ${spec.loginCommand} وسجّل الدخول، ثم أرسل رسالتك من جديد.`
    : `${spec.label} يحتاج إلى تسجيل دخول (auth_required). سجّل الدخول بطريقة الوكيل نفسه من الطرفية، ثم أرسل رسالتك من جديد.`;
export const acpCrash = (spec: AcpAgentSpec, detail: string) =>
  `توقفت عملية ${spec.label} بشكل غير متوقع (${detail}). أُلغيت الطلبات المعلّقة؛ أرسل رسالة جديدة لتشغيلها من جديد.`;
export const acpUnsafeMode = (spec: AcpAgentSpec) => `${spec.label} في وضع يتجاوز الموافقات وتعذّر على SeeWork إعادته إلى وضع آمن، فأُوقف احتياطاً.`;
export const acpUnsupportedProtocol = (spec: AcpAgentSpec, version: unknown) =>
  `${spec.label} يستخدم إصدار ACP ${String(version)} وSeeWork يدعم الإصدار ${acp.PROTOCOL_VERSION}. حدّث ${spec.label} ثم أرسل رسالتك من جديد.`;

/** رمز ACP لـ auth_required (https://agentclientprotocol.com/protocol/v1/initialization) */
const AUTH_REQUIRED = -32000;
const INIT_TIMEOUT_MS = 30_000;
const SESSION_TIMEOUT_MS = 60_000;
const CANCEL_TIMEOUT_MS = 10_000;

/**
 * وضع التخطيط: القفل الفعلي من Session (أي طلب إذن غير القراءة ينرفض تلقائياً، وكتابة fs تنرفض)،
 * وهذي التعليمات تخلي الوكيل يرجّع الخطة في كتلة نقدر نلقاها. لو الوكيل عنده وضع تخطيط نختاره كمان.
 */
const PLAN_INSTRUCTIONS =
  "[SeeWork plan mode] You are read-only: editing files, running commands and web access are denied by the client. Use read tools to investigate and ask the user if clarification is needed. Return the completed proposal in a single <proposed_plan>...</proposed_plan> block at the end of your final message.";
const PROPOSED_PLAN = /<proposed_plan>([\s\S]+?)<\/proposed_plan>\s*$/;
const PLAN_MODE = /^(plan|planning|ask|architect|read[\s_-]?only)$/i;

export interface AcpAdapterOptions {
  /** كيف نشغّل الوكيل؛ يُستبدل في الاختبارات بوكيل وهمي */
  launchSpec?: () => LaunchSpec | null;
  /** بيئة إضافية للعملية (الاختبارات بس) */
  extraEnv?: NodeJS.ProcessEnv;
}

export class AcpAdapter implements EngineAdapter {
  readonly id: Engine;
  readonly reportsCost = false;

  private options!: EngineStartOptions;
  private host!: EngineHost;
  private readonly launchSpec: () => LaunchSpec | null;
  private readonly extraEnv?: NodeJS.ProcessEnv;

  private generation = 0;
  /** جلسة الوكيل فيها أداة التفويض (خادم seework المحلي) */
  private seeworkTools: SeeWorkToolSpec[] = [];
  /** خوادم المستخدم اللي وصلت له عبر وسيطنا */
  private gates: readonly string[] = [];
  /** الوكيل رفض يبدأ جلسة مع خوادم MCP: يكمل بدونها */
  private withoutMcp = false;
  private child: ChildProcess | null = null;
  private conn: acp.ClientConnection | null = null;
  private starting: Promise<boolean> | null = null;
  private exited: Promise<void> = Promise.resolve();
  /** إغلاق العملية الأخيرة: close() ينتظره حتى لو بدأ الإغلاق من fail() (ويندوز ما يحذف مجلد عملية حية) */
  private shutdown: Promise<void> = Promise.resolve();
  private caps: acp.AgentCapabilities = {};

  private sessionId: string | undefined;
  private lastReportedId: string | undefined;
  /** session/load يعيد إرسال المحادثة كلها كـ session/update: ما نعرضها مرة ثانية */
  private replaying = false;
  private memorySentTo: string | null = null;

  private busy = false;
  private stopping = false;
  private queue: Promise<void> = Promise.resolve();
  private cancelTimer: ReturnType<typeof setTimeout> | undefined;

  private tools = new Map<string, KnownToolCall>();
  private toolsDone = new Set<string>();
  /** أدوات انعرض سطرها في المحادثة */
  private toolsShown = new Set<string>();
  private pending = new Map<string, AbortController>();
  /** كتابات انوافق عليها كتعديل (مسار مطلق ← المحتوى بعده)؛ fs/write_text_file المطابقة تمر بدون سؤال ثاني */
  private approvedWrites = new Map<string, string[]>();
  /** أسباب رفض ما يقدر البروتوكول يوصلها مع الرد؛ تنرسل مع الرسالة الجاية */
  private rejectionNotes: string[] = [];

  private text = "";
  /** كل نص الدور (لاستخراج الخطة في وضع التخطيط) */
  private turnText = "";
  private thinking = "";
  private messageId: string | null | undefined;

  private config: acp.SessionConfigOption[] | null = null;
  private modes: acp.SessionModeState | null = null;
  private model: string | undefined;
  private effort: ReasoningEffort | null | undefined;
  private settingsDirty = false;
  private commandList: EngineCommand[] = [];

  constructor(
    private readonly base: AcpAgentSpec,
    opts: AcpAdapterOptions = {},
  ) {
    this.id = base.engine;
    // التعريف الحالي وقت التشغيل: الوكيل المضاف ممكن يتعدّل أو ينحذف من الإعدادات بعد ما انفتحت الجلسة
    this.launchSpec = opts.launchSpec ?? (() => (this.removed ? null : acpLaunchSpec(this.spec)));
    this.extraEnv = opts.extraEnv;
  }

  private get log() {
    return this.options.log;
  }

  /** التعريف الحالي للوكيل (المضاف يتغير من الإعدادات)؛ بعد حذفه يبقى آخر تعريف للرسائل بس */
  private get spec(): AcpAgentSpec {
    return acpAgent(this.base.engine) ?? this.base;
  }

  /** وكيل مضاف انحذف من الإعدادات */
  private get removed(): boolean {
    return !!this.base.custom && !acpAgent(this.base.engine);
  }

  private notRunnable(): string {
    return this.removed ? acpRemoved(this.spec) : acpNotInstalled(this.spec);
  }

  private get agent(): acp.ClientContext | null {
    return this.conn?.agent ?? null;
  }

  start(options: EngineStartOptions, host: EngineHost) {
    this.options = options;
    this.host = host;
    this.sessionId = options.resumeId;
    this.model = options.model;
    this.effort = options.effort;
  }

  engineRunning() {
    return !!this.child;
  }

  blocked(): string | null {
    try {
      return this.launchSpec() ? null : this.notRunnable();
    } catch {
      return this.notRunnable();
    }
  }

  send(text: string, attachments: SavedAttachment[]) {
    if (this.stopping) return;
    this.queue = this.queue.then(() => this.turn(text, attachments)).catch((err) => this.log.error("فشل دور ACP غير متوقع", { err }));
  }

  async interrupt() {
    if (!this.busy || this.stopping) return;
    this.stopping = true;
    this.abortPending();
    // الوكيل لسا يشتغل (قبل أول دور): نقفل العملية بدل ما ننتظرها
    if (this.starting) {
      await this.teardown();
      return this.finishTurn("cancelled");
    }
    const { agent, sessionId } = this;
    const gen = this.generation;
    if (agent && sessionId) {
      try {
        await agent.notify(acp.methods.agent.session.cancel, { sessionId });
      } catch (err) {
        this.log.warn("تعذّر إرسال session/cancel", { err });
      }
    }
    // الوكيل لازم يرد على session/prompt بـ cancelled؛ لو ما رد نقفل العملية (الرسالة الجاية تشغّلها وتستأنف)
    this.cancelTimer = setTimeout(() => {
      if (gen !== this.generation || !this.busy) return;
      this.log.warn("لم يؤكد الوكيل الإيقاف؛ أُغلقت عمليته");
      void this.teardown();
      this.finishTurn("cancelled");
    }, CANCEL_TIMEOUT_MS);
  }

  close(): Promise<void> {
    if (this.child) this.log.info(`إغلاق عملية ${this.spec.label}`);
    return this.teardown();
  }

  async restart() {
    await this.teardown();
  }

  async setPlanMode(enabled: boolean) {
    await this.teardown();
    this.options.planMode = enabled;
  }

  private get planning() {
    return this.options.planMode === true;
  }

  setModel(model: string | undefined) {
    this.model = model;
    this.settingsDirty = true;
    if (!this.busy) void this.applySettings(this.generation).catch((err) => this.log.warn("تعذّر تغيير النموذج", { err }));
  }

  setEffort(effort: ReasoningEffort | null) {
    this.effort = effort;
    this.settingsDirty = true;
    if (!this.busy) void this.applySettings(this.generation).catch((err) => this.log.warn("تعذّر تغيير مستوى التفكير", { err }));
  }

  effortOptions(): readonly ReasoningEffort[] | undefined {
    return effortState(this.config)?.efforts;
  }

  async commands(): Promise<EngineCommand[]> {
    return this.commandList;
  }

  // ------------------------------------------------------------------ الأدوار

  private async turn(text: string, attachments: SavedAttachment[]) {
    this.busy = true;
    this.stopping = false;
    this.text = "";
    this.turnText = "";
    this.thinking = "";
    this.messageId = undefined;
    // false = فشل التشغيل (fail بلّغ المستخدم) أو أوقفه المستخدم (interrupt أنهى الدور)
    if (!(await this.ensureSession())) return;
    const agent = this.agent;
    const sessionId = this.sessionId;
    if (!agent || !sessionId || !this.busy || this.stopping) return this.finishTurn("cancelled");
    const turnGen = this.generation;
    try {
      if (this.settingsDirty) await this.applySettings(turnGen);
      let body = this.planning ? `${PLAN_INSTRUCTIONS}\n\n${text}` : text;
      if (this.rejectionNotes.length) {
        const notes = this.rejectionNotes.splice(0).map((r) => `- ${r}`).join("\n");
        body = `[SeeWork] The user rejected earlier requests with these reasons:\n${notes}\n\n${body}`;
      }
      // نقل السياق بعد تبديل المحرّك: قبل رسالة المستخدم، بعد ما انحسم الاستئناف
      // أمر من أوامر الوكيل لازم يبقى أول النص، فالسياق والتعليمات تنتظر أول رسالة عادية
      // (من شكله: قائمة الأوامر ممكن توصل بعد أول رسالة، والمسار مثل /home/x مو أمر)
      const command = /^\/[\w:.-]+(\s|$)/.test(text);
      const handoff = command ? "" : this.options.handoff?.() ?? "";
      if (handoff) body = `${handoff}\n\n${body}`;
      if (!command && this.memorySentTo !== sessionId) {
        this.memorySentTo = sessionId;
        const memory = this.options.memory?.() ?? "";
        if (memory) body = `[SeeWork project memory]\n${memory}\n[End of project memory]\n\n${body}`;
        // تعليمات المشروع الموحّدة: CLAUDE.md وAGENTS.md (الوكيل ما يقرأ CLAUDE.md بنفسه)
        const instructions = loadProjectInstructions(this.options.cwd, undefined, { agents: true });
        if (instructions) body = `[Project instructions]\n${instructions}\n[End of project instructions]\n\n${body}`;
      }
      const blocks = promptBlocks(body, attachments.map((a) => ({ ...a, data: this.imageData(a) })), this.caps.promptCapabilities);
      const res = await agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: blocks });
      if (turnGen !== this.generation) return;
      this.finishTurn(res.stopReason);
    } catch (err) {
      if (turnGen !== this.generation) return;
      if (this.stopping) return this.finishTurn("cancelled");
      const message = errorMessage(err);
      this.log.warn(`فشل دور ${this.spec.label}`, { err });
      if (isAuthError(err)) return this.fail(acpNeedsLogin(this.spec), err);
      // الطلب انرفض لأن العملية طاحت: onExit هو اللي يبلّغ (رسالة وحدة)، مو خطأ دور عام قبله
      if (await this.processGone(err, turnGen)) return;
      if (turnGen !== this.generation) return;
      this.finishTurn("error", message);
    }
  }

  /**
   * الطلب فشل: هل السبب إن عملية الوكيل طلعت أو بتطلع؟ الاتصال ينقفل أحياناً قبل حدث exit، فلو العملية طلعت أو الخطأ
   * انقطاع اتصال ننتظر خروجها لحد 500ms. true = onExit بلّغ المستخدم (وتغيّر الجيل)، فما نبلّغ خطأ ثاني.
   */
  private async processGone(err: unknown, gen: number): Promise<boolean> {
    const child = this.child;
    if (!child || gen !== this.generation) return gen !== this.generation;
    const exiting = child.exitCode !== null || child.signalCode !== null;
    if (!exiting && !CONNECTION_CLOSED.test(errorMessage(err))) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.exited, new Promise<void>((r) => (timer = setTimeout(r, EXIT_GRACE_MS)))]);
    clearTimeout(timer);
    // الـ exit listener اللي يستدعي onExit يشتغل قبل ما يكمل هذا الانتظار، فتغيّر الجيل يعني إنه بلّغ
    return gen !== this.generation;
  }

  private imageData(a: SavedAttachment): string | undefined {
    if (!a.mime.startsWith("image/") || !this.caps.promptCapabilities?.image) return undefined;
    try {
      return readFileSync(a.path).toString("base64");
    } catch (err) {
      this.log.warn("تعذّرت قراءة صورة مرفقة", { err });
      return undefined;
    }
  }

  private finishTurn(reason: acp.StopReason | "error", error?: string) {
    if (!this.busy) return;
    clearTimeout(this.cancelTimer);
    this.cancelTimer = undefined;
    this.flush();
    this.busy = false;
    this.stopping = false;
    this.abortPending();
    let isError = false;
    let errorMessage: string | undefined;
    if (reason === "error") {
      isError = true;
      errorMessage = `انتهى الدور بخطأ من ${this.spec.label}: ${clip(error ?? "خطأ غير معروف", 400)}`;
    } else if (reason === "max_tokens" || reason === "max_turn_requests") {
      isError = true;
      errorMessage = `توقف ${this.spec.label} لأنه وصل إلى حدّه (${reason}).`;
    } else if (reason === "refusal") {
      isError = true;
      errorMessage = `رفض ${this.spec.label} إكمال هذا الطلب.`;
    }
    this.log.info(`انتهى دور ${this.spec.label}`, { data: { reason } });
    const models = modelState(this.config);
    const plan = this.planning && reason === "end_turn" ? this.turnText.match(PROPOSED_PLAN)?.[1]?.trim() || undefined : undefined;
    this.turnText = "";
    this.host.onTurnDone({ ...(plan ? { plan } : {}), isError, ...(errorMessage ? { errorMessage } : {}), ...(isError && reason !== "error" ? { errorCode: reason } : {}), ...(models ? { models: [models.current] } : {}) });
  }

  // ------------------------------------------------------------------ التشغيل والجلسة

  /** يشغّل العملية ويجهّز جلسة الوكيل (مرة وحدة)؛ false = فشل وانبلغ المستخدم */
  private async ensureSession(): Promise<boolean> {
    if (this.conn && this.sessionId && !this.starting) return true;
    this.starting ??= this.launch().finally(() => (this.starting = null));
    return this.starting;
  }

  private async launch(): Promise<boolean> {
    await this.teardown();
    const gen = ++this.generation;
    let spec: LaunchSpec | null;
    try {
      spec = this.launchSpec();
    } catch (err) {
      this.log.error(`تعذّر تحديد أمر تشغيل ${this.spec.label}`, { err });
      spec = null;
    }
    if (!spec) return this.fail(this.notRunnable()), false;

    mkdirSync(this.options.uploadsDir, { recursive: true });
    // إعدادات المشروع اللي يقرأها الوكيل بنفسه: تنبيه بدون منع (قرار المنتج)، مرة لكل جلسة
    const config = foundProjectConfig(this.spec, this.options.cwd);
    if (config.length) {
      this.log.warn("يحتوي المشروع على إعدادات يقرؤها الوكيل بنفسه", { data: { files: config.join(", ") } });
      this.host.onNotice?.(projectConfigNotice(this.spec, config));
    }
    // stdio كله pipe ومحدد صراحةً، بدون shell. خارج ويندوز: قائد مجموعة حتى نقتل الشجرة كاملة بمعرّفها
    const child = spawn(spec.file, spec.args, {
      cwd: this.options.cwd,
      env: acpEnvironment(this.spec, withVars({ ...process.env, ...this.extraEnv }, this.options.projectEnv?.() ?? {})),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: spec.verbatim,
      detached: process.platform !== "win32",
    });
    this.child = child;
    trackProcess(child, spec.file);
    this.log.info(`بدأت عملية ${this.spec.label}`, { data: { pid: child.pid } });
    this.exited = new Promise((resolve) => child.once("exit", () => resolve()));
    child.stderr?.setEncoding("utf8");
    // stderr ممكن يحوي جزءاً من المحادثة: debug، وwarn للأسطر الواضح إنها أخطاء
    child.stderr?.on("data", (d: string) => this.log.stderr(stripAnsi(d), undefined, stderrLevel));
    child.stdin?.on("error", (err) => this.log.debug("تعذّرت الكتابة إلى عملية الوكيل", { err }));
    let spawnError: NodeJS.ErrnoException | undefined;
    child.on("error", (err) => {
      spawnError = err as NodeJS.ErrnoException;
      if (gen !== this.generation) return;
      if (spawnError.code === "ENOENT") this.fail(acpNotInstalled(this.spec), err);
      else this.fail(`تعذّر تشغيل ${this.spec.label}: ${err.message}`, err);
    });
    child.once("exit", (code, signal) => {
      if (gen !== this.generation || spawnError) return;
      this.onExit(signal ? `إشارة ${signal}` : `الرمز ${code}`);
    });

    const input = Readable.toWeb(child.stdout!) as unknown as ReadableStream<Uint8Array>;
    const output = Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>;
    const app = acp
      .client({ name: "seework" })
      .onNotification(acp.methods.client.session.update, ({ params }) => {
        if (gen === this.generation) this.onUpdate(params);
      })
      .onRequest(acp.methods.client.session.requestPermission, ({ params, signal }) => this.onPermission(params, signal, gen))
      .onRequest(acp.methods.client.fs.readTextFile, ({ params, signal }) => this.onRead(params, signal, gen))
      .onRequest(acp.methods.client.fs.writeTextFile, ({ params, signal }) => this.onWrite(params, signal, gen))
      .onRequest(acp.methods.client.elicitation.create, ({ params, signal }) => this.onElicitation(params, signal, gen))
      .onNotification(acp.methods.client.elicitation.complete, ({ params }) => {
        if (gen === this.generation) this.pending.get(`elicit:${params.elicitationId}`)?.abort();
      })
      // طلب أو إشعار ما نعرفه (مثل طرق Grok وCursor الخاصة): نسجّل اسم الطريقة بس (المحتوى قد يحوي محادثة) ونرد بخطأ
      .onRequest("*", ({ method }) => {
        this.log.warn("طلب ACP غير معروف من الوكيل؛ أُرسل رد بخطأ", { data: { method: clip(method, 120) } });
        throw acp.RequestError.methodNotFound(method);
      })
      .onNotification("*", ({ method }) => {
        if (gen === this.generation) this.log.warn("إشعار ACP غير معروف من الوكيل؛ تم تجاهله", { data: { method: clip(method, 120) } });
      });
    const conn = app.connect(acp.ndJsonStream(output, input));
    this.conn = conn;

    try {
      const init = await withTimeout(
        conn.agent.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false, elicitation: { form: {} } },
          clientInfo: { name: "seework", title: "SeeWork", version: "0.4.0-beta.37" },
        }),
        INIT_TIMEOUT_MS,
        `لم يردّ ${this.spec.label} على initialize خلال ${INIT_TIMEOUT_MS / 1000} ثانية`,
      );
      if (gen !== this.generation) return false;
      if (init.protocolVersion !== acp.PROTOCOL_VERSION) return this.fail(acpUnsupportedProtocol(this.spec, init.protocolVersion)), false;
      this.caps = init.agentCapabilities ?? {};
      this.log.info(`اتصل ${this.spec.label} عبر ACP`, {
        data: { agent: init.agentInfo?.name, version: init.agentInfo?.version, loadSession: !!this.caps.loadSession, resume: !!this.caps.sessionCapabilities?.resume },
      });
      await this.openSession(gen);
      if (gen !== this.generation) return false;
      if (!(await this.enforceSafeMode(gen))) return false;
      if (this.planning) await this.choosePlanMode(gen);
      this.publishModels();
      this.settingsDirty = this.settingsDirty || this.model !== undefined || (this.effort !== undefined && this.effort !== null);
      return true;
    } catch (err) {
      if (gen !== this.generation) return false;
      if (GEMINI_RETIRED.test(errorMessage(err))) return this.fail(GEMINI_RETIRED_MESSAGE, err), false;
      if (isAuthError(err)) return this.fail(acpNeedsLogin(this.spec), err), false;
      // الوكيل طاح وقت التشغيل: onExit يبلّغ بالطيحان بدل «تعذّر تشغيل»
      if (await this.processGone(err, gen)) return false;
      if (gen !== this.generation) return false;
      return this.fail(`تعذّر تشغيل ${this.spec.label}: ${clip(errorMessage(err), 300)}`, err), false;
    }
  }

  /** يستأنف جلسة سابقة لو الوكيل يدعم، وإلا (أو لو فشل) جلسة جديدة ويبلّغ Session */
  private async openSession(gen: number) {
    const agent = this.agent!;
    const cwd = this.options.cwd;
    const resumeId = this.sessionId;
    if (resumeId) {
      const resumed = await this.tryResume(agent, resumeId, cwd);
      if (gen !== this.generation) return;
      if (resumed.ok) {
        this.applySessionState(resumed.value);
        this.reportSessionId(resumeId);
        return;
      }
      const reason = resumed.error === null ? `${this.spec.label} لا يدعم استئناف الجلسات` : clip(errorMessage(resumed.error), 200);
      this.log.warn("تعذّر استئناف جلسة الوكيل؛ بدأت جلسة جديدة", { data: { reason } });
      this.host.onResumeFailed(reason);
    }
    const res = await this.withMcp((mcpServers) => withTimeout(agent.request(acp.methods.agent.session.new, { cwd, mcpServers }), SESSION_TIMEOUT_MS, `لم يُنشئ ${this.spec.label} الجلسة خلال دقيقة`));
    if (gen !== this.generation) return;
    this.applySessionState(res);
    this.reportSessionId(res.sessionId);
  }

  /**
   * البروتوكول يلزم كل وكيل بخوادم stdio، بس وكيل ما جربناه (أو أضافه المستخدم) ممكن يرفضها: نبدأ بدونها بدل ما تفشل الجلسة.
   * لو فشل بدونها كمان فالسبب شي ثاني
   */
  private async withMcp<T>(open: (servers: acp.McpServer[]) => Promise<T>): Promise<T> {
    const servers = this.withoutMcp ? [] : this.mcpServers();
    try {
      return await open(servers);
    } catch (err) {
      if (!servers.length || !(err instanceof acp.RequestError) || isAuthError(err)) throw err;
      const value = await open([]).catch(() => {
        throw err;
      });
      this.withoutMcp = true;
      this.seeworkTools = [];
      this.gates = [];
      this.log.warn("رفض الوكيل خوادم MCP؛ بدأت الجلسة بدونها", { data: { reason: clip(err.message, 200) } });
      this.host.onNotice?.(`لم يقبل ${this.spec.label} أدوات SeeWork وخوادم MCP، فستكمل المحادثة بدونها.`);
      return value;
    }
  }

  /** خوادم MCP للجلسة: أدوات SeeWork، وخوادم المستخدم عبر وسيطنا (مو في التخطيط)، برمز جديد لكل جلسة وكيل */
  private mcpServers(): acp.McpServer[] {
    const tools = this.planning ? null : this.options.seeworkTools?.() ?? null;
    const d = tools?.stdio?.() ?? null;
    this.seeworkTools = d ? tools!.tools : [];
    this.gates = d?.gates ?? [];
    return acpMcpServers(d);
  }

  /** error = null: الوكيل ما يدعم الاستئناف أصلاً */
  private async tryResume(
    agent: acp.ClientContext,
    sessionId: string,
    cwd: string,
  ): Promise<{ ok: true; value: { modes?: acp.SessionModeState | null; configOptions?: acp.SessionConfigOption[] | null } } | { ok: false; error: unknown }> {
    try {
      if (this.caps.sessionCapabilities?.resume) {
        const value = await this.withMcp((mcpServers) => withTimeout(agent.request(acp.methods.agent.session.resume, { sessionId, cwd, mcpServers }), SESSION_TIMEOUT_MS, "انتهت مهلة الاستئناف"));
        return { ok: true, value };
      }
      if (this.caps.loadSession) {
        this.replaying = true;
        try {
          const value = await this.withMcp((mcpServers) => withTimeout(agent.request(acp.methods.agent.session.load, { sessionId, cwd, mcpServers }), SESSION_TIMEOUT_MS, "انتهت مهلة تحميل الجلسة"));
          return { ok: true, value };
        } finally {
          this.replaying = false;
        }
      }
      return { ok: false, error: null };
    } catch (error) {
      if (isAuthError(error)) throw error;
      return { ok: false, error };
    }
  }

  private applySessionState(s: { modes?: acp.SessionModeState | null; configOptions?: acp.SessionConfigOption[] | null }) {
    if (s.modes !== undefined) this.modes = s.modes ?? null;
    if (s.configOptions !== undefined) this.config = s.configOptions ?? null;
  }

  /** الوضع الحالي يتجاوز الموافقات: نبدّله لوضع آمن، وإذا ما فيه نوقف الجلسة */
  private async enforceSafeMode(gen: number): Promise<boolean> {
    const agent = this.agent;
    const sessionId = this.sessionId;
    if (!agent || !sessionId) return false;
    try {
      const mode = safeModeFor(this.modes);
      if (mode.needed) {
        if (!mode.modeId) return this.fail(acpUnsafeMode(this.spec)), false;
        await agent.request(acp.methods.agent.session.setMode, { sessionId, modeId: mode.modeId });
        if (this.modes) this.modes = { ...this.modes, currentModeId: mode.modeId };
        this.log.warn("كان الوكيل في وضع يتجاوز الموافقات؛ تم تبديله", { data: { modeId: mode.modeId } });
      }
      // ممكن أكثر من خيار (الوضع ومفتاح «Allow all»)؛ كل تبديل يرجع الخيارات من جديد، والحد يمنع الدوران
      for (let i = 0; i < 5; i++) {
        const option = safeModeOption(this.config);
        if (!option.needed) break;
        const { configId, value } = option;
        if (!configId || value === undefined) return this.fail(acpUnsafeMode(this.spec)), false;
        const res = await agent.request(acp.methods.agent.session.setConfigOption, typeof value === "boolean" ? { sessionId, configId, type: "boolean", value } : { sessionId, configId, value });
        this.config = res.configOptions ?? this.config;
        this.log.warn("كان خيار وضع الوكيل يتجاوز الموافقات؛ تم تبديله", { data: { configId, value } });
      }
      if (gen !== this.generation) return false;
      // نتأكد إن التبديل تم فعلاً
      if (safeModeFor(this.modes).needed || safeModeOption(this.config).needed) return this.fail(acpUnsafeMode(this.spec)), false;
      return true;
    } catch (err) {
      if (gen !== this.generation) return false;
      return this.fail(acpUnsafeMode(this.spec), err), false;
    }
  }

  /** وضع التخطيط عند الوكيل لو عنده (إضافة فوق قفل Session، مو بديل عنه)؛ فشله ما يوقف شي */
  private async choosePlanMode(gen: number) {
    const agent = this.agent;
    const sessionId = this.sessionId;
    if (!agent || !sessionId) return;
    try {
      const mode = this.modes?.availableModes.find((m) => PLAN_MODE.test(m.id) || PLAN_MODE.test(m.name));
      if (mode && mode.id !== this.modes?.currentModeId) {
        await agent.request(acp.methods.agent.session.setMode, { sessionId, modeId: mode.id });
        if (gen === this.generation && this.modes) this.modes = { ...this.modes, currentModeId: mode.id };
      }
    } catch (err) {
      this.log.warn("تعذّر اختيار وضع التخطيط لدى الوكيل؛ يقفل SeeWork الكتابة بنفسه", { err });
    }
  }

  /** يطبّق النموذج ومستوى التفكير المختارين لو تغيّروا عن الحالي */
  private async applySettings(gen: number) {
    const agent = this.agent;
    const sessionId = this.sessionId;
    if (!agent || !sessionId || this.starting) return;
    this.settingsDirty = false;
    const models = modelState(this.config);
    if (models && this.model && this.model !== models.current && models.choices.some((c) => c.value === this.model)) {
      const res = await agent.request(acp.methods.agent.session.setConfigOption, { sessionId, configId: models.configId, value: this.model });
      if (gen !== this.generation) return;
      this.config = res.configOptions ?? this.config;
    }
    const effort = effortState(this.config);
    if (effort && this.effort && this.effort !== effort.current && effort.efforts.includes(this.effort)) {
      const res = await agent.request(acp.methods.agent.session.setConfigOption, { sessionId, configId: effort.configId, value: this.effort });
      if (gen !== this.generation) return;
      this.config = res.configOptions ?? this.config;
    }
    this.publishModels();
  }

  private publishModels() {
    const models = modelState(this.config);
    if (models) this.host.onModels?.(models.choices);
    this.host.onEffortOptionsChanged?.();
  }

  private reportSessionId(id: string) {
    this.sessionId = id;
    if (id === this.lastReportedId) return;
    this.lastReportedId = id;
    this.host.onEngineSessionId(id);
  }

  /** فشل يوقف الجلسة: رسالة عربية للمستخدم، ونقتل العملية */
  private fail(message: string, err?: unknown) {
    this.log.error(`فشل ${this.spec.label}`, { err, data: { message: clip(message, 300) } });
    void this.teardown();
    this.busy = false;
    this.stopping = false;
    this.host.onError(message);
    this.host.onEnded();
  }

  private onExit(detail: string) {
    this.log.error(`توقفت عملية ${this.spec.label} بشكل غير متوقع`, { data: { detail, pending: this.pending.size } });
    void this.teardown(false);
    this.busy = false;
    this.stopping = false;
    this.host.onError(acpCrash(this.spec, detail));
    this.host.onEnded();
  }

  /** يقفل الاتصال ويقتل العملية بشجرتها؛ معرّف الجلسة يبقى للاستئناف */
  private async teardown(kill = true): Promise<void> {
    this.generation++;
    // العملية الجديدة ممكن تقبل الخوادم (إعداد تصلّح أو وكيل تحدّث)
    this.withoutMcp = false;
    clearTimeout(this.cancelTimer);
    this.cancelTimer = undefined;
    const { child, conn } = this;
    this.child = null;
    this.conn = null;
    this.replaying = false;
    this.abortPending();
    this.tools.clear();
    this.toolsDone.clear();
    this.toolsShown.clear();
    this.approvedWrites.clear();
    this.text = "";
    this.thinking = "";
    conn?.close();
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      if (kill) {
        killTree(child.pid);
        this.log.info(`أُنهيت عملية ${this.spec.label} وأبناؤها`, { data: { pid: child.pid } });
      }
      const exited = this.exited;
      this.shutdown = Promise.race([exited, new Promise<void>((r) => setTimeout(r, 5000))]);
    }
    await this.shutdown;
  }

  private abortPending() {
    for (const ac of this.pending.values()) ac.abort();
    this.pending.clear();
  }

  // ------------------------------------------------------------------ أحداث الجلسة

  private onUpdate(n: acp.SessionNotification) {
    if (n.sessionId !== this.sessionId) return;
    const u = n.update;
    // session/load يعيد المحادثة القديمة: نتجاهل رسائلها وأدواتها (موجودة في سجل SeeWork)، ونقبل الإعدادات والأوامر
    const replayed = ["user_message_chunk", "agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update", "plan"];
    if (this.replaying && replayed.includes(u.sessionUpdate)) return;
    if (!this.busy && replayed.includes(u.sessionUpdate)) return this.log.debug("تحديث من الوكيل خارج أي دور؛ تم تجاهله", { data: { kind: u.sessionUpdate } });
    // حجم السياق: وكلاء يبلّغون عنه مع الدور
    if ((u.sessionUpdate as string) === "usage_update") {
      const { used, size } = u as unknown as { used?: unknown; size?: unknown };
      if (typeof used === "number") this.host.onContext?.(used, typeof size === "number" ? size : undefined);
      return;
    }
    switch (u.sessionUpdate) {
      case "agent_message_chunk": {
        if (this.thinking) this.flushThinking();
        if (u.messageId !== undefined && u.messageId !== this.messageId) {
          this.flushText();
          this.messageId = u.messageId;
        }
        for (const m of imagesIn([u.content])) {
          this.flushText();
          this.host.onMedia?.(m);
        }
        const chunk = blockText(u.content);
        if (chunk) this.host.onTextDelta?.(chunk, !this.text);
        this.text += chunk;
        return;
      }
      case "agent_thought_chunk":
        this.thinking += blockText(u.content);
        return;
      case "tool_call":
      case "tool_call_update": {
        const call = mergeToolCall(this.tools.get(u.toolCallId), u);
        this.tools.set(u.toolCallId, call);
        this.showTool(call);
        this.maybeToolDone(call);
        return;
      }
      case "available_commands_update":
        this.commandList = toCommands(u.availableCommands ?? []);
        this.host.onCommands?.(this.commandList);
        return;
      case "config_option_update":
        this.config = u.configOptions ?? null;
        this.publishModels();
        if (safeModeOption(this.config).needed) void this.enforceSafeMode(this.generation);
        return;
      case "current_mode_update":
        if (this.modes) this.modes = { ...this.modes, currentModeId: u.currentModeId };
        else this.modes = { currentModeId: u.currentModeId, availableModes: [] };
        if (safeModeFor(this.modes).needed) void this.enforceSafeMode(this.generation);
        return;
      default:
        return;
    }
  }

  /**
   * سطر الأداة في المحادثة، مرة وحدة. Cursor يبدأ أداة MCP بـ «MCP: tool» ومدخلات فاضية، واسمها
   * (seework: update_plan) يجي في التحديث اللي بعده: ننتظره بدل ما ينعرض السطر بدون اسم، إلا لو خلصت الأداة
   */
  private showTool(call: KnownToolCall) {
    if (this.toolsShown.has(call.toolCallId)) return;
    const done = call.status === "completed" || call.status === "failed";
    if (!done && placeholderTool(call)) return;
    this.toolsShown.add(call.toolCallId);
    this.flush();
    this.host.onToolUse(toolLabel(call), toolSummary(call, this.options.cwd));
  }

  private maybeToolDone(call: KnownToolCall) {
    if ((call.status === "completed" || call.status === "failed") && !this.toolsDone.has(call.toolCallId)) {
      this.toolsDone.add(call.toolCallId);
      const read = call.kind === "read" ? call.locations?.[0] : undefined;
      if (read?.path && !((read.line ?? 0) > 1) && !partialRead(call.rawInput as Record<string, unknown> | undefined)) this.host.onFileRead?.(call.toolCallId, read.path);
      // صور الملفات اللي قرأها الوكيل ولقطات أدوات SeeWork له هو، مو رد
      const raw = call.rawInput as Record<string, unknown> | null | undefined;
      const own = [raw?.ServerName, raw?.providerIdentifier, mcpCall(call)?.server].includes("seework");
      if (call.status === "completed" && call.kind !== "read" && !own)
        for (const m of imagesIn(call.content)) this.host.onMedia?.(m);
      this.host.onToolDone(call.toolCallId, call.status === "failed" ? { failed: true, output: outputText([call.content, call.rawOutput]) } : undefined);
    }
  }

  private flush() {
    this.flushThinking();
    this.flushText();
  }

  private flushText() {
    const text = this.text;
    this.text = "";
    if (!text) return;
    this.turnText = this.turnText ? `${this.turnText}\n\n${text}` : text;
    // الخطة تطلع بطاقة من Session، فما نكررها كنص
    const shown = this.planning ? text.replace(PROPOSED_PLAN, "").trimEnd() : text;
    if (shown.trim()) this.host.onText(shown);
  }

  private flushThinking() {
    const text = this.thinking;
    this.thinking = "";
    if (text.trim()) this.host.onThinking?.(text);
  }

  // ------------------------------------------------------------------ الموافقات

  private async onPermission(p: acp.RequestPermissionRequest, signal: AbortSignal, gen: number): Promise<acp.RequestPermissionResponse> {
    const cancelled: acp.RequestPermissionResponse = { outcome: { outcome: "cancelled" } };
    if (gen !== this.generation || p.sessionId !== this.sessionId || this.stopping) return cancelled;
    this.flush();
    const call = mergeToolCall(this.tools.get(p.toolCall.toolCallId), p.toolCall);
    this.tools.set(call.toolCallId, call);
    // طلب الإذن فيه المدخلات كاملة: سطر أداة كان ينتظر اسمه ينعرض الحين
    this.showTool(call);
    this.log.debug("طلب إذن من الوكيل", { data: { toolCallId: clip(call.toolCallId, 120), kind: call.kind, title: clip(call.title ?? "", 120), meta: Object.keys(call._meta ?? {}).join(","), rawKeys: call.rawInput && typeof call.rawInput === "object" ? Object.keys(call.rawInput).join(",") : typeof call.rawInput } });
    // أداة التفويض من خادم seework بالضبط: سماح تلقائي (البطاقة الحقيقية من SeeWork نفسه)، وينكتب في السجل
    const seeworkTool = seeworkToolCall(call, this.seeworkTools, this.gates);
    if (seeworkTool) {
      this.log.info("سماح تلقائي لأداة SeeWork (البطاقة، إن لزمت، من SeeWork)", { data: { tool: `seework/${seeworkTool}`, title: clip(call.title ?? "", 80) } });
      return { outcome: permissionOutcome(p.options, true) };
    }
    const ac = new AbortController();
    const key = `perm:${call.toolCallId}:${this.pending.size}`;
    this.pending.set(key, ac);
    const onAbort = () => ac.abort();
    signal.addEventListener("abort", onAbort);
    try {
      const req = await toApproval(call, { cwd: this.options.cwd, signal: ac.signal, sessionId: p.sessionId, read: readOrNull });
      if (!req) {
        // ما نعرف وش الطلب: نرفض بدل ما نوافق على شي ما شافه المستخدم
        this.log.warn("طلب إذن من الوكيل لا يمكن عرضه؛ تم رفضه", { data: { kind: call.kind, title: clip(call.title ?? "", 80) } });
        return { outcome: permissionOutcome(p.options, false) };
      }
      const decision = await this.host.requestApproval(req);
      if (gen !== this.generation || ac.signal.aborted || this.stopping) return cancelled;
      if (decision.approved && req.kind === "edit") {
        for (const f of req.files) if (f.change === "content") this.rememberWrite(path.resolve(this.options.cwd, f.filePath), f.after);
      }
      if (!decision.approved && decision.reason) this.rejectionNotes.push(clip(decision.reason, 1000));
      return { outcome: permissionOutcome(p.options, decision.approved) };
    } finally {
      signal.removeEventListener("abort", onAbort);
      if (this.pending.get(key) === ac) this.pending.delete(key);
    }
  }

  /**
   * elicitation/create (نموذج): بطاقة أسئلة في SeeWork. قبول = accept مع القيم، رفض المستخدم أو نموذج ما نقدر نعرضه = decline،
   * وإيقاف الدور أو انقطاع الاتصال = cancel.
   */
  private async onElicitation(p: acp.CreateElicitationRequest, signal: AbortSignal, gen: number): Promise<acp.CreateElicitationResponse> {
    const cancel: acp.CreateElicitationResponse = { action: "cancel" };
    const decline = (why: string, data?: Record<string, unknown>): acp.CreateElicitationResponse => {
      this.log.warn(`سؤال من ${this.spec.label} لا يمكن عرضه؛ تم رفضه`, { data: { why, ...data } });
      return { action: "decline" };
    };
    if (gen !== this.generation || this.stopping || signal.aborted) return cancel;
    if (!("sessionId" in p) || p.sessionId !== this.sessionId) return decline("scope");
    if (p.mode !== "form") return decline("mode", { mode: clip(String(p.mode), 40) });
    const fields = elicitationFields((p as acp.ElicitationFormMode).requestedSchema, p.message);
    if (!fields) return decline("schema");
    this.flush();
    const ac = new AbortController();
    const key = `elicit:${randomUUID()}`;
    this.pending.set(key, ac);
    const onAbort = () => ac.abort();
    signal.addEventListener("abort", onAbort);
    try {
      const decision = await this.host.requestApproval({
        kind: "tool", tool: ASK_TOOL, input: { questions: fields.map((f) => f.ask) },
        signal: ac.signal, origin: { sessionId: this.sessionId ?? undefined },
      });
      if (gen !== this.generation || ac.signal.aborted || this.stopping) return cancel;
      const answers = decision.approved ? (decision.input.answers as Record<string, string> | undefined) : undefined;
      if (!answers) return { action: "decline" };
      const content: Record<string, acp.ElicitationContentValue> = {};
      for (const f of fields) {
        const value = elicitationValue(f, answers[f.ask.question] ?? "");
        if (value === undefined) return decline("answer", { field: clip(f.key, 60) });
        content[f.key] = value;
      }
      return { action: "accept", content };
    } finally {
      signal.removeEventListener("abort", onAbort);
      if (this.pending.get(key) === ac) this.pending.delete(key);
    }
  }

  private rememberWrite(abs: string, content: string) {
    const list = this.approvedWrites.get(abs) ?? [];
    list.push(content);
    this.approvedWrites.set(abs, list.slice(-5));
  }

  /** يرجّع true لو هذا المحتوى انوافق عليه قبل (ويستهلكه) */
  private takeApprovedWrite(abs: string, content: string): boolean {
    const list = this.approvedWrites.get(abs);
    const i = list?.indexOf(content) ?? -1;
    if (!list || i < 0) return false;
    list.splice(i, 1);
    if (!list.length) this.approvedWrites.delete(abs);
    return true;
  }

  // ------------------------------------------------------------------ الملفات

  /** قراءة داخل مجلد الجلسة أو مجلد المرفقات بس */
  private async onRead(p: acp.ReadTextFileRequest, signal: AbortSignal, gen: number): Promise<acp.ReadTextFileResponse> {
    if (p.sessionId !== this.sessionId) throw acp.RequestError.invalidParams(undefined, "جلسة غير معروفة");
    const abs = this.allowedReadPath(p.path);
    await this.confirmSensitiveRead(abs, signal, gen);
    let content: string;
    try {
      content = await readFile(abs, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") throw acp.RequestError.resourceNotFound(p.path);
      throw acp.RequestError.internalError(undefined, (err as Error).message);
    }
    return { content: sliceLines(content, p.line, p.limit) };
  }

  /**
   * القراءة عن طريقنا ما تطلب إذن؛ لملف أسرار أو مفتاح داخل المجلد نطلع بطاقة (ما عدا الوصول الكامل).
   * مرفقات المستخدم (uploadsDir) هو اللي أرسلها. نفحص المسار الحقيقي كمان (رابط رمزي باسم عادي).
   */
  private async confirmSensitiveRead(abs: string, signal: AbortSignal, gen: number) {
    if (this.options.askSensitiveReads?.() === false || inside(this.options.uploadsDir, abs) || !existsSync(abs)) return;
    if (!isSensitivePath(abs) && !isSensitivePath(realOrSelf(abs))) return;
    this.flush();
    const ac = new AbortController();
    const key = `read:${abs}:${this.pending.size}`;
    this.pending.set(key, ac);
    const onAbort = () => ac.abort();
    signal.addEventListener("abort", onAbort);
    try {
      const decision = await this.host.requestApproval({ kind: "tool", tool: "Read", input: { file_path: abs }, signal: ac.signal, origin: { sessionId: this.sessionId } });
      if (gen !== this.generation || ac.signal.aborted) throw acp.RequestError.requestCancelled();
      if (!decision.approved) {
        if (decision.reason) this.rejectionNotes.push(clip(decision.reason, 1000));
        throw new acp.RequestError(-32603, `The user rejected this file read in SeeWork.${decision.reason ? ` Reason: ${decision.reason}` : ""}`);
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
      if (this.pending.get(key) === ac) this.pending.delete(key);
    }
  }

  private allowedReadPath(file: string): string {
    const abs = path.resolve(this.options.cwd, file.startsWith("file:") ? fileURLToPath(file) : file);
    for (const root of [this.options.cwd, this.options.uploadsDir]) {
      if (inside(root, abs) && inside(realOrSelf(root), realOrSelf(abs))) return abs;
    }
    throw acp.RequestError.invalidParams(undefined, "SeeWork allows reading files inside the session folder only.");
  }

  /**
   * كتابة الوكيل عن طريقنا: داخل مجلد الجلسة بس، وبدون روابط رمزية، وما تنكتب إلا لو المستخدم وافق
   * على نفس المحتوى (في طلب الإذن قبلها أو بطاقة جديدة هنا).
   */
  private async onWrite(p: acp.WriteTextFileRequest, signal: AbortSignal, gen: number): Promise<acp.WriteTextFileResponse> {
    if (gen !== this.generation || p.sessionId !== this.sessionId) throw acp.RequestError.invalidParams(undefined, "جلسة غير معروفة");
    let abs: string;
    try {
      abs = resolveInProject(this.options.cwd, p.path).abs;
      assertNoSymlinkEscape(this.options.cwd, abs);
    } catch (err) {
      throw acp.RequestError.invalidParams(undefined, `SeeWork refused this write: ${(err as Error).message}`);
    }
    if (!this.takeApprovedWrite(abs, p.content)) {
      this.flush();
      const ac = new AbortController();
      const key = `write:${abs}:${this.pending.size}`;
      this.pending.set(key, ac);
      const onAbort = () => ac.abort();
      signal.addEventListener("abort", onAbort);
      try {
        const decision = await this.host.requestApproval({ kind: "edit", files: [{ filePath: abs, change: "content", after: p.content }], signal: ac.signal, origin: { sessionId: p.sessionId } });
        if (gen !== this.generation || ac.signal.aborted) throw acp.RequestError.requestCancelled();
        if (!decision.approved) {
          if (decision.reason) this.rejectionNotes.push(clip(decision.reason, 1000));
          throw new acp.RequestError(-32603, `The user rejected this file write in SeeWork.${decision.reason ? ` Reason: ${decision.reason}` : ""}`);
        }
      } finally {
        signal.removeEventListener("abort", onAbort);
        if (this.pending.get(key) === ac) this.pending.delete(key);
      }
    }
    mkdirSync(path.dirname(abs), { recursive: true });
    atomicWriteFileSync(abs, p.content);
    this.log.info("كتب الوكيل ملفاً بعد الموافقة", { data: { file: path.relative(this.options.cwd, abs) } });
    return {};
  }
}

// ------------------------------------------------------------------ أدوات صغيرة

function inside(root: string, abs: string): boolean {
  const rel = path.relative(root, abs);
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

function realOrSelf(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    // ملف جديد: نتحقق من أقرب مجلد موجود فوقه
    const parent = path.dirname(p);
    return parent === p ? p : path.join(realOrSelf(parent), path.basename(p));
  }
}

/** الملف أو أي مجلد فوقه داخل المشروع ما يكون رابطاً رمزياً يطلع برا المجلد */
function assertNoSymlinkEscape(cwd: string, abs: string) {
  try {
    if (lstatSync(abs).isSymbolicLink()) throw new Error("الملف رابط رمزي");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  if (!inside(realOrSelf(cwd), realOrSelf(abs))) throw new Error("المسار خارج مجلد المشروع");
}

async function readOrNull(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

function isAuthError(err: unknown): boolean {
  return err instanceof acp.RequestError ? err.code === AUTH_REQUIRED : (err as { code?: unknown })?.code === AUTH_REQUIRED;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object" && "message" in err) return String((err as { message: unknown }).message);
  return String(err);
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms)))]).finally(() => clearTimeout(timer));
}
