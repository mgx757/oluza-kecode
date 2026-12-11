import { isCustomAcpEngine, type ClientCommand, type Engine, type EngineSetupAction, type EngineState, type EngineStatus, type ServerEvent } from "@kecode/shared";

/**
 * «تثبيت» و«تسجيل الدخول» و«تحديث» من إدارة المحرّكات: تأكيد صريح، ثم طرفية مستقلة، ثم إعادة فحص ونتيجة.
 * الواجهة ترسل المحرّك والإجراء بس؛ الأمر يعرضه التأكيد من حالة الفحص، والخادم يشغّل الأمر من مواصفاته هو.
 */

/** الإجراء المناسب لحالة المحرّك مع الأمر اللي ينعرض في التأكيد؛ null = ما فيه زر */
export function setupActionFor(s: EngineStatus): { action: EngineSetupAction; command: string } | null {
  // الوكلاء المضافين من الإعدادات ما لهم تثبيت ولا دخول من Kecode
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
  | { kind: "error"; message: string };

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

  /** زر «تثبيت/تسجيل الدخول/تحديث»: يفتح التأكيد بس، ما يشتغل شي */
  ask(req: SetupRequest) {
    if (this.current && this.current.phase.kind !== "confirm" && this.current.phase.kind !== "done" && this.current.phase.kind !== "error") return;
    this.set({ ...req, phase: { kind: "confirm" } });
  }

  /** ضغطة «شغّل» الصريحة: الطلب الوحيد اللي ينرسل، وفيه المحرّك والإجراء بس */
  confirm(send: (cmd: ClientCommand) => boolean) {
    const c = this.current;
    if (!c || c.phase.kind !== "confirm") return;
    if (!send({ type: "engine-setup", engine: c.engine, action: c.action })) return this.set({ ...c, phase: { kind: "error", message: "" } });
    this.set({ ...c, phase: { kind: "starting" } });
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
      default:
        return false;
    }
  }
}

export const engineSetupStore = new EngineSetupStore();
