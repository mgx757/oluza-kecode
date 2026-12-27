import { ENGINES, isCustomAcpEngine, type ClientCommand, type Engine, type EngineLoginState, type EngineSetupAction, type EngineState, type EngineStatus, type LoginEngine, type ServerEvent } from "@seework/shared";

/**
 * «تثبيت» و«تسجيل الدخول» و«تحديث» من إدارة المحرّكات: تأكيد صريح، ثم طرفية مستقلة، ثم إعادة فحص ونتيجة.
 * الواجهة ترسل المحرّك والإجراء بس؛ الأمر يعرضه التأكيد من حالة الفحص، والخادم يشغّل الأمر من مواصفاته هو.
 * تسجيل الدخول في Claude وCodex له خيار ثاني في نفس التأكيد: بدون طرفية (رابط في المتصفح، ورمز يلصقه المستخدم لو طلبه).
 */

/**
 * المحرّكات اللي يسجّل الخادم دخولها بدون طرفية (engine-login-start): أمرها للعرض في التأكيد، والحساب اللي يسجّل فيه المستخدم،
 * وهل المتصفح ممكن يعطي رمزاً يلصقه في SeeWork (Claude)، أو يرجع للتطبيق تلقائياً (Codex)
 */
export const IN_APP_LOGIN: Record<LoginEngine, { command: string; account: [string, string]; pastesCode: boolean }> = {
  "claude-code": { command: "claude auth login", account: ["حسابك (Pro أو Max)", "your account (Pro or Max)"], pastesCode: true },
  codex: { command: "codex login", account: ["حساب ChatGPT", "your ChatGPT account"], pastesCode: false },
};
export const canLoginInApp = (engine: Engine): engine is LoginEngine => Object.hasOwn(IN_APP_LOGIN, engine);

/** الإجراء المناسب لحالة المحرّك مع الأمر اللي ينعرض في التأكيد؛ null = ما فيه زر */
export function setupActionFor(s: EngineStatus): { action: EngineSetupAction; command: string } | null {
  // الوكلاء المضافين من الإعدادات ما لهم تثبيت ولا دخول من SeeWork
  if (isCustomAcpEngine(s.engine)) return null;
  if (s.state === "not-installed" && s.installCommand) return { action: "install", command: s.installCommand };
  if (s.state === "needs-login" && s.loginCommand) return { action: "login", command: s.loginCommand };
  // مع «إصدار غير مدعوم» حقل installCommand فيه أمر التحديث (check.ts)
  if (s.state === "unsupported" && s.installCommand) return { action: "update", command: s.installCommand };
  return null;
}

/** روابط التحميل في الأمر (مثل irm https://x.ai/cli/install.ps1 | iex)، بدون تكرار */
export function commandUrls(command: string): string[] {
  return [...new Set(command.match(/https?:\/\/[^\s'"`|;<>()]+/g) ?? [])];
}

export type SetupPhase =
  | { kind: "confirm" }
  | { kind: "starting" }
  | { kind: "running"; terminalId: string }
  | { kind: "rechecking"; terminalId: string; code: number | null }
  | { kind: "done"; terminalId: string; code: number | null; state?: EngineState }
  | { kind: "error"; message: string }
  /** تسجيل دخول بدون طرفية: الحالة من أحداث engine-login */
  | { kind: "login"; login: EngineLoginState };

export interface SetupRequest {
  engine: Engine;
  label: string;
  action: EngineSetupAction;
  /** الأمر للعرض فقط (من حالة الفحص)؛ ما ينرسل للخادم */
  command: string;
}

export type SetupFlow = SetupRequest & { phase: SetupPhase };

export class EngineSetupStore {
  current: SetupFlow | null = null;
  private listeners = new Set<() => void>();
  private version = 0;

  getVersion = () => this.version;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  private set(next: SetupFlow | null) {
    this.current = next;
    this.version++;
    for (const fn of this.listeners) fn();
  }

  /** فيه أمر شغّال (طرفية أو تسجيل دخول ينتظر): ما نفتح تأكيد ثاني فوقه */
  busy(): boolean {
    const p = this.current?.phase;
    if (!p) return false;
    if (p.kind === "login") return p.login.state === "waiting";
    return p.kind === "starting" || p.kind === "running" || p.kind === "rechecking";
  }

  /** زر «تثبيت/تسجيل الدخول/تحديث»: يفتح التأكيد بس، ما يشتغل شي */
  ask(req: SetupRequest) {
    if (this.busy()) return;
    this.set({ ...req, phase: { kind: "confirm" } });
  }

  /** ضغطة «شغّل» الصريحة: الطلب الوحيد اللي ينرسل، وفيه المحرّك والإجراء بس */
  confirm(send: (cmd: ClientCommand) => boolean) {
    const c = this.current;
    if (!c || c.phase.kind !== "confirm") return;
    if (!send({ type: "engine-setup", engine: c.engine, action: c.action })) return this.set({ ...c, phase: { kind: "error", message: "" } });
    this.set({ ...c, phase: { kind: "starting" } });
  }

  /** ضغطة «سجّل الدخول في المتصفح» الصريحة في نفس التأكيد: الخادم يشغّل أمر الدخول بدون طرفية */
  confirmInApp(send: (cmd: ClientCommand) => boolean) {
    const c = this.current;
    if (!c || c.phase.kind !== "confirm" || c.action !== "login" || !canLoginInApp(c.engine)) return;
    if (!send({ type: "engine-login-start", engine: c.engine })) return this.set({ ...c, phase: { kind: "error", message: "" } });
    this.set({ ...c, phase: { kind: "login", login: { state: "waiting" } } });
  }

  dismiss() {
    this.set(null);
  }

  /** أحداث الخادم؛ يرجع true للأحداث الخاصة به (أحداث الطرفية يكمل بها terminalStore) */
  handle(e: ServerEvent): boolean {
    const c = this.current;
    switch (e.type) {
      case "terminal-opened":
        if (c && c.phase.kind === "starting" && e.setup && e.setup.engine === c.engine && e.setup.action === c.action) this.set({ ...c, phase: { kind: "running", terminalId: e.terminalId } });
        return false;
      case "terminal-exit":
        if (c && c.phase.kind === "running" && c.phase.terminalId === e.terminalId) this.set({ ...c, phase: { kind: "rechecking", terminalId: e.terminalId, code: e.code } });
        return false;
      case "engine-setup-done":
        if (c && (c.phase.kind === "running" || c.phase.kind === "rechecking") && c.phase.terminalId === e.terminalId)
          this.set({ ...c, phase: { kind: "done", terminalId: e.terminalId, code: e.code, ...(e.state ? { state: e.state } : {}) } });
        return true;
      case "engine-setup-error":
        if (c && c.phase.kind === "starting" && (!e.engine || e.engine === c.engine)) this.set({ ...c, phase: { kind: "error", message: e.message } });
        return true;
      case "engine-login":
        // «idle» يجي عند الاتصال بس؛ حالة تسجيل دخول ما بدأ من هذي النافذة ما تفتحها
        if (c && c.phase.kind === "login" && e.engine === c.engine && e.login.state !== "idle") this.set({ ...c, phase: { kind: "login", login: e.login } });
        return true;
      default:
        return false;
    }
  }
}

export const engineSetupStore = new EngineSetupStore();

/** «تسجيل الدخول» من الإعدادات (حساب Claude): نفس التأكيد، حتى لو المحرّك جاهز (حساب آخر) */
export function askInAppLogin(engine: LoginEngine) {
  engineSetupStore.ask({ engine, label: ENGINES.find((e) => e.id === engine)?.label ?? engine, action: "login", command: IN_APP_LOGIN[engine].command });
}
