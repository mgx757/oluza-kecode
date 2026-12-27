import { classifyEngineError, engineCaps, ENGINES, needsTrustPrompt, type ApprovalMode, type ClientCommand, type Engine, type EngineErrorKind, type ProjectTrustInfo, type EngineStatus, type FolderInfo } from "@seework/shared";
import { startEffort } from "./agentDefaults";
import { defaultApprovalMode } from "./approvalMode";
import { lastModel } from "./models";

/** قواعد بدء المحادثة، بدون React: هل المحرّك جاهز، ووش ينرسل للخادم، ومتى نسأل عن الثقة بالمجلد */
export type StartCommand = Extract<ClientCommand, { type: "start-session" }>;

export const hasModels = (engine: Engine): boolean => !!ENGINES.find((e) => e.id === engine)?.models;

/** ليش المحرّك ما يبدأ؛ null = جاهز. openSettings = الحل في إعدادات الوكيل نفسها (مفتاح ناقص) */
export function engineBlock(engine: Engine, statuses: readonly EngineStatus[] | undefined): { kind: EngineErrorKind; openSettings?: true } | null {
  const st = statuses?.find((x) => x.engine === engine);
  if (st?.state === "needs-api-key") return { kind: "authentication_required", openSettings: true };
  if (st?.state === "not-installed") return { kind: "missing_dependency" };
  if (st?.state === "needs-login") return { kind: "authentication_required" };
  if (st?.state === "unsupported") return { kind: "unsupported_version" };
  if (ENGINES.find((e) => e.id === engine)?.requiresReady && st?.state !== "ready") return { kind: classifyEngineError(st?.message ?? "") ?? "engine_not_ready" };
  return null;
}

/** أمر البدء بالافتراضيات: آخر نموذج ومستوى تفكير للمحرّك، والصلاحية من إعداداته. اللي في opts يغلبها */
export function startCommand(engine: Engine, { model, ...opts }: Omit<StartCommand, "type" | "engine" | "approvalMode"> & { approvalMode?: ApprovalMode }): StartCommand {
  return {
    type: "start-session",
    engine,
    ...startEffort(engine),
    ...(hasModels(engine) ? { model: model ?? lastModel(engine) } : {}),
    ...opts,
    approvalMode: opts.approvalMode ?? defaultApprovalMode(engine),
  };
}

/**
 * نافذة الثقة قبل البدء، حسب قدرة المحرّك: claude = إعدادات Claude مع MCP، project = إعدادات المشروع (OpenCode)، وغيرها ما تطلع له.
 * cloned = مستودع مستنسخ للتو: تطلع قبل أول جلسة حتى لو ما فيه إعدادات للمحرّك، وما نوثقه تلقائياً أبداً
 */
export function trustStep(engine: Engine, folder: FolderInfo | null, cloned = false): { info: ProjectTrustInfo; fresh: boolean } | null {
  const kind = engineCaps(engine).trust;
  const info = kind === "project" ? folder?.openCodeTrust : kind === "claude" ? folder?.trust : undefined;
  if (!info) return null;
  const fresh = cloned && info.decision === null;
  return fresh || needsTrustPrompt(info) ? { info, fresh } : null;
}
