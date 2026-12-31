import { spawn } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import path from "node:path";
import {
  createSdkMcpServer,
  query,
  resolveSettings,
  tool,
  type CanUseTool, type HookCallback,
  type McpServerConfig,
  type Query,
  type Settings,
  type SDKMessage,
  type SDKUserMessage,
  type SpawnedProcess,
  type SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import { classifyEngineError, DEFAULT_MODEL, engineToolName, isReasoningEffort, isSensitiveRead, modelLabel, terminalOnlyMessage, type EngineCommand, type ModelChoice, type ReasoningEffort, type SkillSource } from "@seework/shared";
import { claudeKeyEnv, claudeKeySettings, claudeLoginEnv, NO_KEY_MESSAGE, type ClaudeLaunch } from "../claudeAuth.js";
import { importTranscript, ownRemoteSettings, syncClaudeConfig } from "../claudeConfig.js";
import { stderrLevel } from "../log.js";
import { killProcessTree, trackProcess, watchTreeForClose } from "../procs.js";
import { imagesIn, outputText } from "./outputText.js";
import { claudeSkillSources, planLimits, TERMINAL_ONLY, toEngineCommands, type RawCommand } from "./claude-commands.js";
import { loadProjectInstructions } from "./instructions.js";
import { PLAN_TOOLS } from "./planning.js";
import { CLAUDE_DELEGATION_TOOLS, isClaudeDelegationTool, SUBAGENT_POLICY_DENIED } from "./subagent-policy.js";
import { z } from "zod";
import { partialRead } from "../fileReads.js";
import type { CloseOptions, EngineAdapter, EngineHost, EngineStartOptions, EngineUsage, SeeWorkToolProp, SeeWorkTools, McpLaunch, SavedAttachment } from "./types.js";
import { hookMatchers } from "../projectHooks.js";
import { withVars } from "../projectSecrets.js";
import { toSdkServer } from "../projectTrust.js";

export { stderrLevel };

const PLAN_POLICY_ERROR = "تعذّر تقييد أدوات Claude لوضع التخطيط.";
/** بادئة أدوات خادمنا كما يسميها Claude */
/** خوادم المستخدم بصيغة SDK. المفاتيح تنضاف بعد التوسيع، فما يتغيّر فيها شي مثل ${X} */
const userMcpServers = (list: McpLaunch[], cwd: string) => Object.fromEntries(list.map((s) => [s.name,
  "url" in s ? { type: "http", url: s.url, headers: s.headers } : { ...toSdkServer({ command: s.command, args: s.args }, cwd), env: s.env },
])) as Record<string, McpServerConfig>;

const SEEWORK_PREFIX = "mcp__seework__";

/** خاصية من مخطط الأداة (JSON Schema بسيط) كـ zod، لأن خادم SDK ياخذ zod */
function zodProp(p: SeeWorkToolProp): z.ZodTypeAny {
  const base =
    p.type === "string" ? (p.enum?.length ? z.enum(p.enum as [string, ...string[]]) : z.string())
    : p.type === "integer" ? z.number().int()
    : p.type === "number" ? z.number()
    : p.type === "boolean" ? z.boolean()
    : p.type === "array" ? z.array(zodProp(p.items))
    : z.object(Object.fromEntries(Object.entries(p.properties).map(([k, v]) => [k, p.required.includes(k) ? zodProp(v) : zodProp(v).optional()]))).strict();
  return base.describe(p.description);
}

/** خادم MCP داخل نفس العملية فيه أدوات SeeWork (ما يحتاج عملية ولا شبكة) */
function seeworkServer(t: SeeWorkTools) {
  return createSdkMcpServer({
    name: "seework",
    version: "1.0.0",
    tools: t.tools.map((spec) => {
      const required = new Set(spec.inputSchema.required ?? []);
      const shape = Object.fromEntries(Object.entries(spec.inputSchema.properties).map(([k, p]) => [k, required.has(k) ? zodProp(p) : zodProp(p).optional()]));
      return tool(spec.name, spec.description, shape, async (args, extra) => {
        const signal = (extra as { signal?: AbortSignal } | undefined)?.signal ?? new AbortController().signal;
        const r = await t.call(spec.name, args, signal);
        return {
          content: [{ type: "text" as const, text: r.text }, ...(r.images ?? []).map((i) => ({ type: "image" as const, data: i.data, mimeType: i.mimeType }))],
          ...(r.isError ? { isError: true } : {}),
        };
      });
    }),
  });
}
const PROPOSED_PLAN = /<proposed_plan>([\s\S]+?)<\/proposed_plan>\s*$/;

function hasManagedMcp(): boolean {
  const dir = process.platform === "win32" ? path.join(process.env.ProgramFiles ?? "C:\\Program Files", "ClaudeCode")
    : process.platform === "darwin" ? "/Library/Application Support/ClaudeCode" : "/etc/claude-code";
  // A machine-wide MCP file takes precedence over strictMcpConfig.
  return !!statSync(path.join(dir, "managed-mcp.json"), { throwIfNoEntry: false });
}

/** طابور رسائل المستخدم: نغذّي به query() كمدخل متدفق، فتبقى جلسة واحدة حيّة عبر عدة رسائل */
class PromptQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = [];
  private wake: (() => void) | null = null;
  private closed = false;

  push(text: string) {
    this.items.push({
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
    } as SDKUserMessage);
    this.wake?.();
  }

  close() {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator]() {
    while (true) {
      const next = this.items.shift();
      if (next) {
        yield next;
        continue;
      }
      if (this.closed) return;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}

/**
 * رد Claude لما resume يشير لجلسة غير موجودة: نتيجة error_during_execution قبل رسالة init.
 * (جرّبناه فعلياً مع SDK 0.3.x: errors = ["No conversation found with session ID: …"])
 */
/** رد Claude لنموذج ما يشمله الاشتراك، ووصفه في قائمة النماذج */
const NEEDS_CREDITS = /usage credits/i;
const RESUME_NOT_FOUND = /no conversation found/i;

type Usage = Required<EngineUsage>;
const zeroUsage = (): Usage => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0 });
const sumUsage = (a: Usage, b: Usage): Usage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
  cacheCreationTokens: a.cacheCreationTokens + b.cacheCreationTokens,
  costUsd: a.costUsd + b.costUsd,
});

/** مهلة خروج عملية Claude لحالها بعد الإغلاق قبل ما نقتل شجرتها */
export const CLOSE_GRACE_MS = 2000;

/** ينتظر خروج العملية حتى الموعد (Date.now())؛ لو ما خرجت يقتل شجرتها وينتظر القتل. يرجع true لو خرجت بهدوء */
async function waitOrKill(exited: Promise<void>, until: number, pid: number): Promise<boolean> {
  // ويندوز: لقطة الأحفاد قبل ما تخرج (أدوات Bash وخوادم MCP)، لأن خروج Claude بهدوء ما يقتلهم
  const tree = watchTreeForClose(pid);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const quiet = await Promise.race([
    exited.then(() => true),
    new Promise<boolean>((r) => (timer = setTimeout(() => r(false), Math.max(0, until - Date.now())))),
  ]);
  clearTimeout(timer);
  if (!quiet) await tree.kill();
  // اللي بقي من اللقطة (واليتامى) يتنظّف في الخلفية (قراءة جدول العمليات تاخذ ثانية)؛ الجلسة تنتظره بـ settleReaps قبل حذف مجلدها
  tree.sweep();
  return quiet;
}

/** المصدر اللي يبلّغ عنه init لما المفتاح جاي من env (ANTHROPIC_API_KEY) */
const API_KEY_SOURCE = "ANTHROPIC_API_KEY";
/** المصدر اللي يبلّغ عنه init لما الاتصال بتسجيل دخول claude.ai (بدون أي مفتاح) */
const LOGIN_SOURCE = "none";

export const AUTH_MISMATCH_MESSAGE = "أُوقفت الجلسة: SeeWork مضبوط على «مفتاح API» لكن Claude عمل بمصدر مصادقة آخر. تأكد من المفتاح في الإعدادات وحاول مرة أخرى.";

export const LOGIN_MISMATCH_MESSAGE = "أُوقفت الجلسة: SeeWork مضبوط على «تسجيل دخول Claude» لكن Claude عمل بمفتاح أو مصدر مصادقة آخر (مثل apiKeyHelper في إعدادات Claude). أزل هذا المصدر أو اختر «مفتاح API» في الإعدادات.";

/** محوّل Claude عبر Claude Agent SDK */
export class ClaudeAdapter implements EngineAdapter {
  readonly id = "claude-code" as const;
  readonly reportsCost = true;
  private prompts = new PromptQueue();
  private q: Query | null = null;
  /** عملية Claude الجانبية الشغّالة؛ نقتل شجرتها كاملة (أدوات Bash وخوادم MCP أبناؤها) عند الإغلاق */
  private pid: number | undefined;
  /** ينحل لما تخرج عملية Claude الحالية (بأي طريقة) */
  private exited: Promise<void> | undefined;
  private options!: EngineStartOptions;
  private host!: EngineHost;
  /** الجلسة اللي نستأنفها في التشغيل القادم؛ تتحدث بآخر session_id حتى لو طاحت العملية نكمل بنفس الذاكرة */
  private resumeId: string | undefined;
  /** التشغيل الحالي طلب resume وما وصلت رسالة init بعد */
  private resuming = false;
  private lastReportedId: string | undefined;
  /** رسائل أُرسلت للعملية الحالية وما انتهى دورها؛ نعيد إرسالها لو فشل الاستئناف */
  private unanswered: string[] = [];
  /** بدأت كتلة نص جديدة، والجزء الجاي أولها */
  private textStarts = false;
  /** استدعاءات أدوات MCP (غير أدوات SeeWork) اللي ممكن ترجّع صوراً */
  private mcpCalls = new Set<string>();
  /** الاستخدام في SDK تراكمي لكل عملية؛ نجمع العمليات السابقة حتى يبقى تراكمياً منذ start() */
  private carried = zeroUsage();
  private current = zeroUsage();
  /** النموذج للرسائل الجاية (undefined = الافتراضي) */
  private model: string | undefined;
  /** تغيّر النموذج والعملية شغّالة: يُطبَّق بـ setModel قبل الرسالة الجاية */
  private modelPending = false;
  /** النموذج اللي تشتغل به العملية فعلاً: نرجع له لو انرفض الجديد */
  private appliedModel: string | undefined;
  private effortPending = false;
  /** Prompts wait for the session settings queued ahead of them. */
  private gate: Promise<void> | null = null;
  private promptGeneration = 0;
  /** آخر modelUsage (تراكمي داخل العملية) لكل نموذج: نعرف منه أي نموذج اشتغل في كل دور */
  private lastModelUsage: Record<string, { cost: number; tokens: number }> = {};
  private contextModel = "";
  private contextUsed = 0;
  private contextWindow: number | undefined;

  /** استخدام آخر نداء للنموذج الرئيسي = حجم السياق الحين */
  private noteContext(m: { model?: string; usage?: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null } }) {
    const u = m.usage;
    const used = (u?.input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0) + (u?.output_tokens ?? 0);
    if (!used || !m.model || m.model === "<synthetic>") return;
    if (m.model !== this.contextModel) this.contextWindow = undefined;
    this.contextModel = m.model;
    this.contextUsed = used;
    this.host.onContext?.(used, this.contextWindow);
  }
  /** آخر قائمة أوامر خام من SDK، وأوامر الطرفية اللي بلّغ عنها init: نعيد بناء القائمة لما يتغير أحدهما */
  private rawCommands: RawCommand[] = [];
  private skillSources = new Map<string, SkillSource>();
  private terminalOnly: string[] = [];
  private models?: ModelChoice[];
  private modelsRequest?: Promise<ModelChoice[]>;
  /** تدفّق رسائل العملية الحالية (ينتهي لما تنتهي) */
  private consuming: Promise<void> | undefined;
  /** طريقة الاتصال اللي انطلقت بها العملية الحالية (undefined = بدون إعداد) */
  private authMode: ClaudeLaunch["mode"] | undefined;
  /** العملية الشغّالة فيها أداة التفويض (خادم seework داخل العملية) */
  /** أدوات خادم seework في التشغيل الحالي لعملية Claude */
  private seeworkToolNames = new Set<string>();
  private get log() {
    return this.options.log;
  }

  /**
   * auth: طريقة الاتصال الحالية (تُقرأ عند كل تشغيل للعملية). بدونها (الاختبارات القديمة) تشتغل العملية ببيئة الخادم
   * كما هي وبدون فحص مصدر المصادقة.
   */
  constructor(
    private readonly auth?: () => ClaudeLaunch,
    /** طريقة المفتاح: يتأكد إن المفتاح ما يروح إلا لـ api.anthropic.com (الإعدادات المُدارة تغلب --settings) */
    private readonly endpoint?: (cwd: string) => Promise<string | null>,
    /** ينسخ سكلز المستخدم ووكلاءه وCLAUDE.md من ~/.claude لمجلد SeeWork؛ يُقرأ عند كل تشغيل للعملية */
    private readonly shareExtras: () => boolean = () => true,
  ) {}

  /** سبب يمنع تشغيل Claude الحين (طريقة المفتاح بدون مفتاح محفوظ) */
  blocked(): string | null {
    const a = this.auth?.();
    return a?.mode === "apiKey" && !a.key ? NO_KEY_MESSAGE : null;
  }

  /** أوامر الطرفية (/login و/logout و/config…، ومعها اللي بلّغ عنها init) ما تنرسل كنص: نفس منع الواجهة */
  rejectInput(text: string): string | null {
    const m = text.trim().match(/^\/([A-Za-z0-9_:.-]+)(?:\s|$)/);
    if (!m) return null;
    const name = m[1].toLowerCase();
    if (name === "effort") return "غيّر مستوى الاستدلال من قائمة النموذج.";
    return TERMINAL_ONLY.includes(name) || this.terminalOnly.some((t) => t.replace(/^\//, "").toLowerCase() === name) ? terminalOnlyMessage(engineToolName(this.id)) : null;
  }

  /** طريقة المفتاح: سبب يمنع تشغيل عملية جديدة لأن المفتاح ممكن يروح لغير Anthropic؛ العملية الشغّالة انفحصت قبل تشغيلها */
  async preflight(): Promise<string | null> {
    if (this.options.planMode && !this.q) {
      try {
        const { sources } = await resolveSettings({ cwd: this.options.cwd, settingSources: [], serverManagedSettings: ownRemoteSettings() });
        const managed = sources.find((source) => source.source === "managed")?.settings;
        if (hasManagedMcp() || managed?.policyHelper || Object.keys(managed?.hooks ?? {}).length || Object.keys(managed?.managedMcpServers ?? {}).length) return PLAN_POLICY_ERROR;
      } catch (err) {
        this.log.warn("تعذّر فحص إعدادات Claude للتخطيط", { err });
        return PLAN_POLICY_ERROR;
      }
    }
    if (this.q || this.auth?.().mode !== "apiKey" || !this.endpoint) return null;
    return this.endpoint(this.options.cwd);
  }

  start(options: EngineStartOptions, host: EngineHost) {
    this.options = options;
    this.host = host;
    this.resumeId = options.resumeId;
    this.model = options.model;
  }

  private nameOf(model: string | undefined) {
    const name = modelLabel(model, this.models);
    return model && model !== DEFAULT_MODEL ? name : "النموذج الافتراضي";
  }

  /** يطبّق من الرسالة الجاية: العملية الشغّالة تاخذ setModel قبلها، والجديدة تبدأ بالنموذج في خياراتها */
  setModel(model: string | undefined) {
    this.model = model;
    this.modelPending = !!this.q;
    this.effortPending = this.options.effort !== undefined && !!this.q;
  }

  setEffort(effort: ReasoningEffort | null) {
    this.options.effort = effort;
    this.effortPending = !!this.q;
  }

  effortOptions() {
    return this.levelsFor(this.model);
  }

  private levelsFor(model: string | undefined) {
    if (!this.models) return undefined;
    const id = (model ?? DEFAULT_MODEL).toLowerCase();
    const found = this.models.find((m) => m.value.toLowerCase() === id)
      ?? this.models.find((m) => m.value !== DEFAULT_MODEL && m.resolved?.toLowerCase() === id);
    return found?.supportedEfforts ?? [];
  }

  async loadEffortOptions() {
    const problem = this.blocked() ?? await this.preflight();
    if (problem) throw new Error(problem);
    const q = this.warm();
    if (q) await this.fetchModels(q);
  }

  async setPlanMode(enabled: boolean) {
    await this.restart();
    this.options.planMode = enabled;
  }

  send(text: string, attachments: SavedAttachment[]) {
    let body = text;
    if (attachments.length) {
      const list = attachments.map((a) => `- ${a.path}`).join("\n");
      body = `${text}\n\nأرفق المستخدم هذه الملفات (اقرأها بأداة Read):\n${list}`;
    }
    if (!this.q) this.launch();
    const q = this.q;
    if (!q) return;
    const enqueue = () => {
      // نقل السياق بعد تبديل المحرّك: قبل أول رسالة عادية (الأوامر /… و!… تبقى كما هي). unanswered يحفظ الرسالة بدونه:
      // لو فشل الاستئناف وانعادت الرسالة تاخذ النقل الكامل بدل الفرق
      const handoff = /^\s*[/!]/.test(body) ? "" : this.options.handoff?.() ?? "";
      this.unanswered.push(body);
      this.prompts.push(handoff ? `${handoff}\n\n${body}` : body);
    };
    const updateModel = this.modelPending;
    const updateEffort = this.effortPending;
    if (!this.gate && !updateModel && !updateEffort) return enqueue();

    const model = this.model;
    const effort = this.options.effort;
    const promptGeneration = this.promptGeneration;
    this.modelPending = false;
    this.effortPending = false;
    const applied = this.appliedModel;
    const work = (this.gate ?? Promise.resolve()).then(async () => {
      if (q !== this.q) return;
      let modelApplied = true;
      if (updateModel) {
        try {
          await q.setModel(model);
          this.appliedModel = model;
          this.log.info("تغيّر النموذج", { data: { model: model ?? DEFAULT_MODEL } });
        } catch (err) {
          modelApplied = false;
          this.log.warn("تعذّر تغيير النموذج؛ ستكمل الرسالة بالنموذج السابق", { err, data: { model } });
          // ما نكمّل بنموذج ثاني بصمت: الاسم في الشريط يرجع للي يرد فعلاً، والسبب عند الرسالة
          if (q === this.q) {
            if (this.model === model) this.model = applied;
            const [from, to] = [this.nameOf(model), this.nameOf(applied)];
            this.host.onModelReplaced?.(applied ?? DEFAULT_MODEL, NEEDS_CREDITS.test(err instanceof Error ? err.message : String(err))
              ? `${from} مدفوع وخارج اشتراكك في Claude، فأُكملت المحادثة بـ ${to}. يعمل إذا كان لديك رصيد استخدام إضافي في حسابك.`
              : `تعذّر تشغيل ${from}، فأُكملت المحادثة بـ ${to}.`);
          }
        }
      }
      if (updateEffort) {
        if (effort && modelApplied) await this.fetchModels(q);
        if (q !== this.q) return;
        const supported = effort && effort !== "ultra" && modelApplied && this.levelsFor(model)?.includes(effort);
        await q.applyFlagSettings({ effortLevel: supported ? effort : null });
      }
      if (q === this.q && promptGeneration === this.promptGeneration) enqueue();
    }).catch((err) => {
      if (q !== this.q) return;
      this.effortPending = true;
      this.log.warn("تعذّر تطبيق مستوى الاستدلال", { err });
      if (promptGeneration === this.promptGeneration) this.host.onError("تعذّر تطبيق مستوى الاستدلال في Claude.");
    });
    this.gate = work;
    void work.then(() => {
      if (this.gate === work) this.gate = null;
    });
  }

  async interrupt() {
    this.promptGeneration++;
    if (this.gate && !this.unanswered.length) {
      this.host.onTurnDone({ isError: false });
      return;
    }
    await this.q?.interrupt();
  }

  /** عملية Claude الخاملة (بدون رسالة): تكفي لسؤال SDK عن الأوامر وحدود الخطة؛ تبقى شغّالة وتستقبل أول رسالة عادي */
  private warm(): Query | null {
    if (!this.q && !this.blocked()) this.launch();
    return this.q;
  }

  /**
   * أوامر Claude وسكلزه؛ SDK يردّ قبل أول رسالة. سكلز المستخدم دائماً، وسكلز المشروع وأوامره بس لو المجلد
   * موثوق (من المجلد النظيف، options.project). بدون ثقة settingSources = ["user"] وما ينحمّل شي من المشروع
   */
  async commands(): Promise<EngineCommand[]> {
    const problem = await this.preflight();
    if (problem) throw new Error(problem);
    const q = this.warm();
    if (!q || typeof q.supportedCommands !== "function") return [];
    const commands = await q.supportedCommands();
    if (q !== this.q) return [];
    await this.updateCommandMetadata(q, commands);
    return this.commandList();
  }

  private commandList() {
    return toEngineCommands(this.rawCommands, this.terminalOnly, this.skillSources);
  }

  private async updateCommandMetadata(q: Query, commands: RawCommand[]) {
    this.rawCommands = commands;
    this.skillSources.clear();
    if (typeof q.getContextUsage !== "function") return;
    try {
      // Summary uses local estimates. It supplies provenance without listing files
      // ourselves, reloading skills, or calling the token-count API.
      const context = await q.getContextUsage({ detail: "summary" });
      if (q === this.q && commands === this.rawCommands)
        this.skillSources = claudeSkillSources(context.skills?.skillFrontmatter ?? []);
    } catch (err) {
      this.log.debug("تعذّر جلب مصادر مهارات Claude", { err });
    }
  }

  /** حدود خطة الاشتراك (API تجريبي في SDK؛ فشله ما يكسر شي). null = ما تنطبق (مفتاح API مثلاً) */
  async planUsage() {
    if (await this.preflight()) return null;
    const q = this.warm();
    const fn = (q as unknown as { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: (o: { skipBehaviors: boolean }) => Promise<{ subscription_type: string | null; rate_limits_available: boolean; rate_limits: Record<string, unknown> | null }> } | null)?.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
    if (!q || typeof fn !== "function") return null;
    const r = await fn.call(q, { skipBehaviors: true });
    if (!r.rate_limits_available) return null;
    return { subscription: r.subscription_type, limits: planLimits(r.rate_limits) };
  }

  /**
   * إغلاق هادئ ثم قتل: نوقف المدخل (EOF) ونقفل الـ query بالطريقة العادية، وننتظر لين تخرج العملية لحالها
   * (حتى CLOSE_GRACE_MS، أو opts.deadline لو أقرب: إطفاء الخادم يعطي كل الجلسات مهلة مشتركة وحدة).
   * لو ما خرجت نقتل شجرتها كاملة (أدوات Bash وخوادم MCP أبناؤها؛ q.close() لحاله يقتل الأولى فقط).
   * الوعد ينتهي بعد خروج العملية أو قتلها؛ لا يُرفض أبداً.
   */
  close(opts: CloseOptions = {}): Promise<void> {
    this.prompts.close();
    this.q?.close();
    const pid = this.pid;
    const exited = this.exited;
    this.pid = undefined;
    this.exited = undefined;
    if (!pid || !exited) return Promise.resolve();
    const until = Math.min(opts.deadline ?? Infinity, Date.now() + CLOSE_GRACE_MS);
    return waitOrKill(exited, until, pid).then((quiet) => {
      if (quiet) this.log.info("خرجت عملية Claude بهدوء", { data: { pid } });
      else this.log.info("لم تخرج عملية Claude خلال المهلة؛ أُنهيت هي والعمليات التابعة لها", { data: { pid, graceMs: CLOSE_GRACE_MS } });
    });
  }

  /**
   * نشغّل العملية بأنفسنا (بدل التشغيل الافتراضي في SDK) حتى نعرف معرّفها: نسجّله ونقتل شجرتها عند الإغلاق.
   * نفس خيارات التشغيل الافتراضي، مع detached خارج ويندوز عشان تصير قائد مجموعة تُقتل كلها بـ kill(-pid)
   */
  private spawnClaude = (o: SpawnOptions): SpawnedProcess => {
    const child = spawn(o.command, o.args, {
      cwd: o.cwd,
      env: { ...o.env, ...(process.versions.electron && o.command === process.execPath ? { ELECTRON_RUN_AS_NODE: "1" } : {}) },
      signal: o.signal,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    this.pid = child.pid;
    this.exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    trackProcess(child, o.command);
    // التشغيل الافتراضي في SDK هو اللي كان يوصّل stderr لخيار stderr؛ مع التشغيل المخصص نوصّله بأنفسنا (وبدونه يمتلئ الأنبوب)
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d: string) => this.log.stderr(d, undefined, stderrLevel));
    // انتهت العملية: نقتل أي أبناء بقوا (خارج ويندوز مجموعتها تبقى ما دام فيها أحد حي)
    child.once("exit", () => {
      if (this.pid === child.pid) {
        this.pid = undefined;
        this.exited = undefined;
      }
      if (child.pid && process.platform !== "win32") void killProcessTree(child.pid);
    });
    return child;
  };

  /** Session owns interactive approval decisions. */
  private canUseTool: CanUseTool = async (toolName, input, { signal, toolUseID, agentID, mcpServer }) => {
    // أدوات خادمنا داخل العملية بالضبط (المصدر sdk ما يقدر يسجّله إلا SeeWork): اللي يحتاج موافقة يطلع بطاقته من الجلسة نفسها
    if (toolName.startsWith(SEEWORK_PREFIX) && this.seeworkToolNames.has(toolName.slice(SEEWORK_PREFIX.length)) && agentID === undefined && mcpServer?.name === "seework" && mcpServer.source === "sdk") {
      this.log.info("سماح تلقائي لأداة SeeWork (البطاقة، إن لزمت، من SeeWork)", { data: { tool: toolName } });
      return { behavior: "allow", updatedInput: input };
    }
    const decision = await this.host.requestApproval({
      kind: "tool", tool: toolName, input, callId: toolUseID, signal,
      ...(agentID !== undefined ? { origin: { subagentId: agentID } } : {}),
    });
    return decision.approved
      ? { behavior: "allow", updatedInput: decision.input }
      : { behavior: "deny", message: decision.reason ?? "رفض المستخدم هذا الإجراء." };
  };

  /**
   * Claude Code يسمح لنفسه بالقراءة داخل المجلد (Read، cat…) بدون ما ينادي canUseTool، فما يوصلنا طلب ولا بطاقة.
   * للملف الحساس نرجّع "ask" من PreToolUse، فيمر على canUseTool مثل أي طلب (ما عدا الوصول الكامل). يشتغل حتى في وضع التخطيط.
   */
  private gateSensitiveReads: HookCallback = async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    if (input.tool_name === "WebFetch" && this.options.askWebFetch?.()) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask" } };
    if (this.options.askSensitiveReads?.() === false) return {};
    if (!isSensitiveRead(input.tool_name, (input.tool_input ?? {}) as Record<string, unknown>)) return {};
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask" } };
  };

  private launch() {
    // المفتاح للعملية هذي بس (env حق SDK يستبدل بيئتها كاملة)؛ process.env حق الخادم ما يتغيّر
    const auth = this.auth?.();
    if (auth?.mode === "apiKey" && !auth.key) {
      this.host.onError(NO_KEY_MESSAGE);
      return;
    }
    this.authMode = auth?.mode;
    mkdirSync(this.options.uploadsDir, { recursive: true });
    const resume = this.resumeId;
    // مجلد Claude المستقل (claudeLoginEnv وclaudeKeyEnv يوجّهون العملية له)
    if (auth) {
      syncClaudeConfig(this.shareExtras());
      if (resume) importTranscript(resume);
    }
    this.resuming = !!resume;
    this.modelPending = false;
    this.appliedModel = this.model;
    this.effortPending = this.options.effort !== undefined;
    this.lastModelUsage = {};
    // تعليمات المشروع (CLAUDE.md، وAGENTS.md الموحّد لكل الوكلاء) ثم ذاكرة المشروع من SeeWork
    const instructions = [loadProjectInstructions(this.options.cwd, undefined, { agents: true }), this.options.memory?.()].filter(Boolean).join("\n\n");
    // مجلد موثوق: المجلد النظيف (يُبنى من جديد عند كل تشغيل) وخوادم MCP الموافَق عليها
    const planning = this.options.planMode;
    const project = planning ? null : this.options.project?.() ?? null;
    const projectHooks = hookMatchers(project?.hooks ?? [], this.options.cwd, (t) => this.host.onNotice?.(t));
    // أدوات SeeWork: مو في التخطيط، والإعداد العام وقت تشغيل العملية
    const seework = planning ? null : this.options.seeworkTools?.() ?? null;
    this.seeworkToolNames = new Set(seework?.tools.map((t) => t.name) ?? []);
    const mcpServers: Record<string, McpServerConfig> = {
      ...(project ? project.mcpServers as Record<string, McpServerConfig> : {}),
      ...(planning ? {} : userMcpServers(this.options.mcpServers?.() ?? [], this.options.cwd)),
      // خادمنا آخر شي: لو المشروع فيه خادم بنفس الاسم ما يحل محله
      ...(seework?.tools.length ? { seework: seeworkServer(seework) } : {}),
    };
    const keyMode = auth?.mode === "apiKey" && !!auth.key;
    const vars = this.options.projectEnv?.() ?? {};
    const env = keyMode && auth?.mode === "apiKey" && auth.key ? claudeKeyEnv(process.env, auth.key) : auth?.mode === "claudeLogin" ? claudeLoginEnv(process.env) : null;
    const limit = this.options.contextLimit?.() ?? 0;
    const settings: Settings = {
      // نفس الحد وسط الدور، لأن ضغطنا يشتغل بين الأدوار بس
      ...(limit ? { autoCompactWindow: limit } : {}),
      ...(keyMode ? claudeKeySettings() : {}),
      ...(planning ? {
        disableAllHooks: true,
        disableSkillShellExecution: true,
        disableBundledSkills: true,
        disableClaudeAiConnectors: true,
        syncClaudeAiPlugins: false,
      } : {}),
      // الأوامر المضمّنة (!) في السكلز والأوامر تشتغل بدون بطاقة (تجربة فعلية)، وCLAUDE.md نقرأه بأنفسنا
      ...(project ? { disableSkillShellExecution: true, claudeMdExcludes: project.claudeMdExcludes } : {}),
    };
    this.q = query({
      prompt: this.prompts,
      options: {
        cwd: this.options.cwd,
        ...(this.model ? { model: this.model } : {}),
        additionalDirectories: [this.options.uploadsDir],
        permissionMode: planning ? "plan" : "default",
        // التخطيط يعرض الخطة بطاقة كاملة، فما فيه شي ينبث
        includePartialMessages: !planning,
        disallowedTools: [...CLAUDE_DELEGATION_TOOLS],
        ...(planning ? {
          tools: [...PLAN_TOOLS],
          verbatimPrompts: true,
          strictMcpConfig: true,
          mcpServers: {},
          plugins: [],
          extraArgs: { "safe-mode": null, "disable-slash-commands": null },
          planModeInstructions: "Use read-only tools to investigate. Ask the user if clarification is needed. Return the completed proposal in a single <proposed_plan>...</proposed_plan> block in your final message. SeeWork stores the plan and handles approval. Do not write a plan file or call ExitPlanMode.",
        } : {}),
        canUseTool: this.canUseTool,
        hooks: { ...projectHooks, PreToolUse: [{ hooks: [this.gateSensitiveReads] }, ...(projectHooks.PreToolUse ?? [])] },
        spawnClaudeCodeProcess: this.spawnClaude,
        ...(env || Object.keys(vars).length ? { env: withVars(env ?? { ...process.env }, vars) } : {}),
        ...(Object.keys(settings).length ? { settings } : {}),
        // ما نقرأ .claude/settings*.json حق المستودع أبداً: قواعد allow وhooks فيه تتجاوز canUseTool (بطاقة الموافقة).
        // مجلد موثوق: "project" بس مع projectConfigRoot = المجلد النظيف (سكلز ووكلاء وأوامر منقّاة، بدون إعدادات ولا .mcp.json)
        settingSources: project ? ["user", "project"] : ["user"],
        ...(project ? { projectConfigRoot: project.configRoot } : {}),
        ...(Object.keys(mcpServers).length ? { mcpServers } : {}),
        // CLAUDE.md نقرأه بأنفسنا (الاستيراد بـ @ محصور داخل المجلد) ونضيفه (append) على تعليمات Claude Code الأساسية؛
        // مع "project" نستبعد نسخة Claude بـ claudeMdExcludes حتى ينحمّل مرة وحدة
        systemPrompt: { type: "preset", preset: "claude_code", ...(instructions ? { append: instructions } : {}) },
        // الخيار الرسمي في SDK: يحمّل محادثة الجلسة المحددة بنفس المعرّف (forkSession غير مفعّل)
        ...(resume ? { resume } : {}),
        // مخرجات stderr من عملية Claude الجانبية: debug لأنها ممكن تحوي جزءاً من المحادثة، وwarn لما تبان خطأ
        stderr: (data) => this.log.stderr(data, undefined, stderrLevel),
      },
    });
    if (resume) this.log.info("شُغّلت عملية Claude الجانبية لاستئناف جلسة سابقة", { data: { engineSessionId: resume, project: !!project } });
    else this.log.info("شُغّلت عملية Claude الجانبية", { data: { project: !!project } });
    this.consuming = this.consume(this.q);
  }

  engineRunning(): boolean {
    return !!this.q;
  }

  /** يقفل العملية الحالية بهدوء والجلسة تبقى: الرسالة الجاية تشغّل عملية جديدة (بالإعدادات الجديدة) وتستأنف المحادثة */
  async restart(): Promise<void> {
    const q = this.q;
    if (!q) return;
    const { pid, exited, consuming } = this;
    this.prompts.close();
    q.close();
    if (pid && exited) await waitOrKill(exited, Date.now() + CLOSE_GRACE_MS, pid);
    // ننتظر نهاية التدفّق (يجهّز طابوراً جديداً ويصفّر q) قبل ما نقبل رسالة
    await consuming;
    this.log.info("أُعيد تشغيل عملية Claude؛ ستعمل الرسالة التالية بالإعدادات الجديدة");
  }

  private async consume(q: Query) {
    let resumeFailed: string | null = null;
    try {
      for await (const msg of q) {
        resumeFailed = this.handle(msg);
        if (resumeFailed) break;
      }
    } catch (err) {
      this.log.error("فشل تدفّق Claude", { err });
      this.host.onError((err as Error).message);
    } finally {
      this.q = null;
      this.resuming = false;
      this.carried = sumUsage(this.carried, this.current);
      this.current = zeroUsage();
      // الطابور القديم انتهى مع الاستعلام؛ نجهّز طابوراً جديداً حتى تعمل الرسالة التالية
      this.prompts = new PromptQueue();
      this.gate = null;
      this.models = undefined;
      this.modelsRequest = undefined;
      this.rawCommands = [];
      this.skillSources.clear();
      if (resumeFailed) {
        q.close();
        this.restartFresh(resumeFailed);
      } else {
        this.unanswered = [];
        this.host.onEnded();
      }
    }
  }

  /** الاستئناف فشل: جلسة جديدة في نفس المجلد، ونعيد إرسال ما كان ينتظر رداً */
  private restartFresh(reason: string) {
    this.resumeId = undefined;
    this.lastReportedId = undefined;
    this.host.onResumeFailed(reason);
    const pending = this.unanswered;
    this.unanswered = [];
    if (!pending.length) return;
    for (const body of pending) this.send(body, []);
  }

  /** يرجع سبب فشل الاستئناف إذا كانت هذه الرسالة رد "ما لقيت الجلسة"، وإلا null */
  private handle(msg: SDKMessage): string | null {
    const agentId = "agent_id" in msg ? msg.agent_id : undefined;
    if ((msg.type === "system" && msg.subtype === "task_started" &&
          (msg.task_type === "local_agent" || msg.task_type === "local_workflow" || msg.subagent_type !== undefined)) ||
        ((msg.type === "assistant" || msg.type === "user") && (msg.parent_tool_use_id != null || agentId !== undefined))) {
      this.log.warn("أبلغ Claude عن تنفيذ وكيل فرعي غير متوقع", { data: { engineSessionId: msg.session_id,
        subagentId: msg.type === "system" ? msg.task_id : agentId } });
      this.host.onError(SUBAGENT_POLICY_DENIED);
      this.q?.close();
      return null;
    }
    // سكل جديد انكتشف أثناء الجلسة: القائمة الجديدة تحل محل القديمة
    if (msg.type === "system" && msg.subtype === "commands_changed") {
      const q = this.q;
      if (q) void this.updateCommandMetadata(q, msg.commands).then(() => {
        if (q === this.q && this.rawCommands === msg.commands) this.host.onCommands?.(this.commandList());
      });
      return null;
    }

    if (msg.type === "system" && msg.subtype === "compact_boundary") {
      this.contextUsed = 0;
      this.host.onCompacted?.(msg.compact_metadata.pre_tokens, msg.compact_metadata.post_tokens);
      return null;
    }

    // انقطاع اتصال (بدون كود HTTP) والـ SDK يعيد المحاولة بنفسه
    if (msg.type === "system" && msg.subtype === "api_retry") {
      if (msg.error_status === null) this.host.onNetwork?.(true);
      return null;
    }

    if (msg.type === "system" && msg.subtype === "init") {
      this.resuming = false;
      if (!Array.isArray(msg.tools) || msg.tools.some(isClaudeDelegationTool)) {
        this.host.onError(SUBAGENT_POLICY_DENIED);
        this.q?.close();
        return null;
      }
      if (this.options.planMode && (msg.permissionMode !== "plan" || msg.tools.some((name) => !PLAN_TOOLS.includes(name)) || msg.mcp_servers.length)) {
        this.host.onError(PLAN_POLICY_ERROR);
        this.q?.close();
        return null;
      }
      // مصدر المصادقة فقط (اسم المصدر، بدون أي قيمة سرية)
      const source = (msg as { apiKeySource?: string }).apiKeySource ?? "unknown";
      if (this.authMode) this.log.info("مصدر مصادقة Claude", { data: { mode: this.authMode, apiKeySource: source } });
      const expected = this.authMode === "apiKey" ? API_KEY_SOURCE : this.authMode === "claudeLogin" ? LOGIN_SOURCE : null;
      if (expected && source !== expected) {
        this.log.warn("مصدر المصادقة غير المتوقع لطريقة الاتصال؛ أُوقفت العملية", { data: { mode: this.authMode, apiKeySource: source } });
        this.host.onError(this.authMode === "apiKey" ? AUTH_MISMATCH_MESSAGE : LOGIN_MISMATCH_MESSAGE);
        this.unanswered = [];
        this.q?.close();
        return null;
      }
      // init يحدد أوامر الطرفية بدقة (ما كانت معروفة قبل أول رسالة)
      const terminal = msg.terminal_slash_commands ?? [];
      if (terminal.length && terminal.join() !== this.terminalOnly.join()) {
        this.terminalOnly = terminal;
        if (this.rawCommands.length) this.host.onCommands?.(this.commandList());
      }
      this.reportSessionId(msg.session_id);
      if (this.q) void this.fetchModels(this.q).catch((err) => this.log.warn("تعذّر جلب قائمة النماذج؛ تُعرض القائمة الاحتياطية", { err }));
      return null;
    }

    // أجزاء الرد وهو ينكتب (includePartialMessages): للعرض بس، والكتلة كاملة تجي في رسالة assistant بعدها
    if (msg.type === "stream_event") {
      if (msg.parent_tool_use_id != null) return null;
      const e = msg.event;
      if (e.type === "content_block_start" && e.content_block.type === "text") this.textStarts = true;
      else if (e.type === "content_block_delta" && e.delta.type === "text_delta") {
        this.host.onTextDelta?.(e.delta.text, this.textStarts);
        this.textStarts = false;
      }
      return null;
    }

    if (msg.type === "assistant") {
      this.reportSessionId(msg.session_id);
      this.noteContext(msg.message);
      for (const block of msg.message.content) {
        if (block.type === "text" && block.text.trim()) {
          const text = this.options.planMode ? block.text.replace(PROPOSED_PLAN, "").trimEnd() : block.text;
          if (text) {
            if (msg.error) this.host.onText(text, msg.error);
            else this.host.onText(text);
          }
        } else if (block.type === "thinking") {
          // كتلة redacted_thinking (مشفّرة) أو تفكير فاضي (عرض مخفي) ما فيها شي ينعرض
          if (block.thinking.trim()) this.host.onThinking?.(block.thinking);
        } else if (block.type === "tool_use") {
          const input = block.input as Record<string, unknown>;
          this.host.onToolUse(block.name, summarizeTool(block.name, input));
          if (block.name.startsWith("mcp__") && !block.name.startsWith(SEEWORK_PREFIX)) this.mcpCalls.add(block.id);
          if (block.name === "Read" && typeof input.file_path === "string" && !partialRead(input)) this.host.onFileRead?.(block.id, input.file_path);
        }
      }
      return null;
    }

    // نتيجة الأداة ترجع للنموذج كرسالة user فيها tool_result بنفس tool_use_id: هذي نهاية تنفيذها
    if (msg.type === "user" && Array.isArray(msg.message.content)) {
      for (const block of msg.message.content) {
        if (block.type !== "tool_result") continue;
        if (this.mcpCalls.delete(block.tool_use_id) && !block.is_error) for (const m of imagesIn(block.content)) this.host.onMedia?.(m);
        this.host.onToolDone(block.tool_use_id, block.is_error ? { failed: true, output: outputText(block.content) } : undefined);
      }
      return null;
    }

    if (msg.type === "result") {
      if (this.resuming && msg.subtype !== "success") {
        const reason = msg.errors.find((e) => RESUME_NOT_FOUND.test(e));
        if (reason) return reason;
      }
      this.reportSessionId(msg.session_id);
      this.unanswered.shift();
      const usage = zeroUsage();
      // modelUsage تراكمي داخل العملية ولكل نموذج تكلفته بسعره (حسب الوثائق: الحقل الصحيح للتكلفة).
      // النموذج اللي زادت أرقامه عن الدور السابق هو اللي اشتغل في هذا الدور
      const ran: string[] = [];
      const next: typeof this.lastModelUsage = {};
      const perModel = Object.entries(msg.modelUsage ?? {});
      // حجم السياق الأقصى للنموذج الرئيسي (مو نماذج الوكلاء الفرعيين)
      const main = perModel.find(([key, m]) => key.replace(/\[.*\]$/, "") === this.contextModel || m.canonicalModel === this.contextModel)?.[1];
      if (main?.contextWindow) {
        this.contextWindow = main.contextWindow;
        if (this.contextUsed) this.host.onContext?.(this.contextUsed, this.contextWindow);
      }
      for (const [key, m] of perModel) {
        usage.inputTokens += m.inputTokens;
        usage.outputTokens += m.outputTokens;
        usage.cacheReadTokens += m.cacheReadInputTokens;
        usage.cacheCreationTokens += m.cacheCreationInputTokens;
        usage.costUsd += m.costUSD ?? 0;
        const tokens = m.inputTokens + m.outputTokens + m.cacheReadInputTokens + m.cacheCreationInputTokens;
        const prev = this.lastModelUsage[key];
        if (!prev || tokens > prev.tokens || (m.costUSD ?? 0) > prev.cost) ran.push(m.canonicalModel ?? key);
        next[key] = { cost: m.costUSD ?? 0, tokens };
      }
      this.lastModelUsage = next;
      // نتيجة بدون تفصيل لكل نموذج (مثل نتائج الخطأ المبكر): نرجع للمجموع العام
      if (!perModel.length) usage.costUsd = msg.total_cost_usd;
      // القيم تراكمية داخل العملية الواحدة؛ نضيف عليها ما قبلها من عمليات
      this.current = usage;
      const plan = this.options.planMode && msg.subtype === "success" && !msg.is_error
        ? msg.result.match(PROPOSED_PLAN)?.[1]?.trim()
        : undefined;
      let errorCode: string | undefined;
      if (msg.subtype !== "success" && msg.is_error) {
        const diagnostic = msg.errors?.join("\n") ?? "";
        this.log.error("فشل دور Claude", { err: diagnostic || undefined, data: { errorCode: msg.subtype } });
        errorCode = classifyEngineError(diagnostic, msg.subtype);
      }
      this.host.onTurnDone({ plan, usage: sumUsage(this.carried, this.current), isError: !!msg.is_error, ...(errorCode ? { errorCode } : {}), ...(ran.length ? { models: [...new Set(ran)] } : {}) });
    }
    return null;
  }

  /** Capabilities are scoped to the running process and its account/configuration. */
  private fetchModels(q: Query): Promise<ModelChoice[]> {
    if (this.models) return Promise.resolve(this.models);
    if (this.modelsRequest) return this.modelsRequest;
    if (typeof q.supportedModels !== "function") return Promise.resolve([]);
    this.modelsRequest = q.supportedModels().then((list) => {
      const models: ModelChoice[] = list.filter((m) => m.value).map((m) => ({
        value: m.value,
        // «Opus» لحاله ما يقول أي إصدار: نكتبه من المعرّف الكامل
        label: m.value !== DEFAULT_MODEL && m.resolvedModel && !/\d/.test(m.displayName ?? "") ? modelLabel(m.resolvedModel, []) : m.displayName || m.value,
        ...(m.description ? { description: m.description } : {}),
        ...(NEEDS_CREDITS.test(m.description ?? "") ? { paid: true as const } : {}),
        ...(m.resolvedModel ? { resolved: m.resolvedModel } : {}),
        ...(m.supportedEffortLevels && m.supportsEffort !== false
          ? { supportedEfforts: m.supportedEffortLevels.filter(isReasoningEffort) } : {}),
      }));
      if (q === this.q) {
        this.models = models;
        if (models.length) this.host.onModels?.(models);
        this.host.onEffortOptionsChanged?.();
      }
      return models;
    }).finally(() => {
      if (q === this.q) this.modelsRequest = undefined;
    });
    return this.modelsRequest;
  }

  private reportSessionId(id: string | undefined) {
    if (!id || id === this.lastReportedId) return;
    this.lastReportedId = id;
    this.resumeId = id;
    this.host.onEngineSessionId(id);
  }
}

function summarizeTool(name: string, input: Record<string, unknown>): string {
  const pick = input.file_path ?? input.command ?? input.pattern ?? input.path ?? input.url ?? input.description;
  return pick ? String(pick).slice(0, 160) : "";
}
