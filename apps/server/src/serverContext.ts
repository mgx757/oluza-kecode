import type { AutomationWatcher } from "./automationWatch.js";
import type { TaskQueue } from "./taskQueue.js";
import type { Engine, EnginePlan, Reminder, ServerEvent } from "@seework/shared";
import type { ClaudeAuth } from "./claudeAuth.js";
import type { CustomAcpAgents } from "./engines/acp-custom.js";
import type { EngineAdapter } from "./engines/index.js";
import type { NativePicker } from "./nativeFolder.js";
import type { GhRunner } from "./pr.js";
import type { PrWatcher } from "./prWatch.js";
import type { PreferencesStore } from "./preferences.js";
import type { EngineChecks } from "./serverEngineChecks.js";
import type { Session, SessionOptions } from "./session.js";
import type { SessionMeta, SessionStore } from "./store.js";
import type { TerminalManager } from "./terminal.js";
import type { UpdateChecker } from "./updates.js";

/** رد للطالب فقط (مو بث لكل النوافذ) */
export type Reply = (e: ServerEvent) => void;

/** كل ما تحتاجه معالجات الأوامر من الخادم: الحالة المشتركة تنمرّر هنا بدل ما تكون عامة */
export interface ServerCtx {
  sessions: Map<string, Session>;
  broadcast: (event: ServerEvent) => void;
  store: SessionStore;
  auth: ClaudeAuth;
  agents: CustomAcpAgents;
  createAdapter: (engine: Engine) => EngineAdapter;
  sessionEmit: (event: ServerEvent) => void;
  addSession: (s: Session) => void;
  /** جلسة من بياناتها المحفوظة على القرص */
  restore: (meta: SessionMeta) => Session | undefined;
  refreshSharers: (worktreePath: string | undefined) => void;
  siblings: () => Session[];
  projectOpts: (engine: Engine) => Pick<SessionOptions, "projectLaunch" | "projectTrusted" | "handoffEnabled" | "warnLargeReads" | "autoCompact" | "contextLimit" | "outputStyle" | "delegation" | "replay">;
  gh: GhRunner;
  prWatch: PrWatcher;
  nativePicker: NativePicker;
  engines: EngineChecks;
  terminals: TerminalManager;
  updates: UpdateChecker;
  preferences: PreferencesStore;
  planCache: Map<Engine, EnginePlan>;
  enginePlan: (engine: Engine) => Promise<EnginePlan>;
  /** يعرض تذكير وصل موعده: إشعار ويندوز، والجوالات، والواجهة */
  remind: (r: Reminder) => void;
  /** «شغّلها الحين» لمهمة مجدولة */
  runSchedule: (scope: string, dir: string, id: unknown) => Promise<void>;
  /** قواعد الأحداث وتشغيلات GitHub Actions */
  automations: AutomationWatcher;
  /** بدء مهمة بدون ما يتابعها أحد: تبدأ أو تنتظر دورها (taskQueue.ts) */
  taskQueue: TaskQueue;
  /** انربطت مهمة: اللي قبلها ممكن تكون خلصت شغلها */
  taskLinked: (scope: string, id: unknown) => void;
}
