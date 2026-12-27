import type { EngineCommand, PlanLimit } from "@seework/shared";
import type { CloseOptions, EngineAdapter, EngineHost, EngineStartOptions, SavedAttachment } from "../src/engines/types.js";

/** محرّك وهمي للاختبارات: نحرّك host يدوياً بدون أي اتصال بنموذج */
export class FakeAdapter implements EngineAdapter {
  readonly id = "claude-code" as const;
  host!: EngineHost;
  options!: EngineStartOptions;
  sent: string[] = [];
  closed = false;
  /** كل استدعاءات setModel (undefined = الافتراضي) */
  models: (string | undefined)[] = [];

  constructor(readonly reportsCost = true) {}

  start(options: EngineStartOptions, host: EngineHost) {
    this.options = options;
    this.host = host;
  }
  /** ما وصل «للمحرّك» فعلاً: الرسالة ومعها نقل السياق قبلها لو فيه (مثل المحوّلات الحقيقية) */
  prompts: string[] = [];
  send(text: string, _attachments: SavedAttachment[]) {
    this.sent.push(text);
    const handoff = this.options?.handoff?.() ?? "";
    this.prompts.push(handoff ? `${handoff}\n\n${text}` : text);
  }
  setModel(model: string | undefined) {
    this.models.push(model);
  }
  /** أوامر المحرّك للاختبار؛ commandsError = المحرّك يفشل في الرد */
  commandList: EngineCommand[] = [];
  commandsError: string | null = null;
  commandsCalls = 0;
  async commands() {
    this.commandsCalls++;
    if (this.commandsError) throw new Error(this.commandsError);
    return this.commandList;
  }
  plan: { subscription: string | null; limits: PlanLimit[] } | null = null;
  async planUsage() {
    return this.plan;
  }
  async interrupt() {}
  /** عملية المحرّك «شغّالة» (للاختبار: تغيّر الثقة يطلب إعادة تشغيل) */
  running = false;
  restarts = 0;
  engineRunning() {
    return this.running;
  }
  async restart() {
    this.restarts++;
    this.running = false;
  }
  async setPlanMode(enabled: boolean) {
    await this.restart();
    this.options.planMode = enabled;
  }
  /** خيارات كل استدعاء close()، ومدة انتظاره (تحاكي محرّك يأخذ وقتاً يخرج لحاله) */
  closeOpts: (CloseOptions | undefined)[] = [];
  closeDelayMs = 0;
  close(opts?: CloseOptions) {
    this.closed = true;
    this.closeOpts.push(opts);
    return this.closeDelayMs ? new Promise<void>((r) => setTimeout(r, this.closeDelayMs)) : undefined;
  }
}
