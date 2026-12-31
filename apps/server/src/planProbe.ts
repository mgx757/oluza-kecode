import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Engine, PlanLimit } from "@seework/shared";
import { runWithTimeout, type RunResult } from "./engines/check.js";
import { engineProvider } from "./engines/providers.js";
import type { EngineAdapter, EngineHost } from "./engines/types.js";
import { scope } from "./log.js";

export { parseAgyUsage } from "./engines/agy-usage.js";

/**
 * حدود الخطة بدون جلسة مفتوحة: أمر المحرّك نفسه لو عنده واحد (Antigravity)، وإلا نشغّل المحرّك لحظة في مجلد فاضي
 * ونسأله عن حدوده ونقفله. ما نرسل أي رسالة، فما يستهلك من الخطة.
 */
export interface PlanUsage {
  subscription: string | null;
  limits: PlanLimit[];
}

const PROBE_MS = 25_000;
const log = scope("server");

export interface ProbeDeps {
  createAdapter: (engine: Engine) => EngineAdapter;
  run?: (command: string, args: readonly string[], ms: number) => Promise<RunResult>;
  ms?: number;
}

const silentHost: EngineHost = {
  onText: () => {},
  onThinking: () => {},
  onToolUse: () => {},
  onToolDone: () => {},
  requestApproval: async () => ({ approved: false, reason: "Not a chat." }),
  onTurnDone: () => {},
  onError: () => {},
  onEnded: () => {},
  onEngineSessionId: () => {},
  onResumeFailed: () => {},
  onNotice: () => {},
};

/** null = المحرّك ما يعطي حدوداً لطريقة الاتصال هذي؛ "unsupported" = ما عنده طريقة أصلاً */
export async function probePlan(engine: Engine, deps: ProbeDeps): Promise<PlanUsage | null | "unsupported"> {
  const ms = deps.ms ?? PROBE_MS;
  const cli = engineProvider(engine)?.usage;
  if (cli) {
    const r = await (deps.run ?? runWithTimeout)(cli.command, cli.args, ms);
    if (r.kind === "timeout") throw new Error("لم يردّ المحرّك بحدود الخطة");
    if (r.kind === "failed") throw new Error(r.message);
    if (r.kind === "not-found" || r.code !== 0) return null;
    return cli.parse(r.stdout);
  }
  const adapter = deps.createAdapter(engine);
  if (!adapter.planUsage) {
    await adapter.close();
    return "unsupported";
  }
  // المحرّك يبلّغ سبب فشل تشغيله هنا؛ بدونه ما نعرف إن الدخول انلغى
  let failure = "";
  const host: EngineHost = { ...silentHost, onError: (message) => void (failure ||= message) };
  const cwd = await mkdtemp(path.join(tmpdir(), "seework-plan-"));
  let timer: NodeJS.Timeout | undefined;
  try {
    adapter.start({ cwd, uploadsDir: cwd, log, askSensitiveReads: () => true }, host);
    return await Promise.race([
      adapter.planUsage(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("لم يردّ المحرّك بحدود الخطة")), ms);
      }),
    ]);
  } catch (err) {
    throw failure ? new Error(failure) : err;
  } finally {
    clearTimeout(timer);
    await Promise.resolve(adapter.close()).catch((err: unknown) => log.warn("تعذّر إغلاق المحرّك بعد جلب الحدود", { err }));
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}
