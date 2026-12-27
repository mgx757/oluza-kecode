import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { setClientLogSink, reportClientError } from "./clientLog";
import { voiceRecorder } from "./voiceRecorder";
import { type AppConnectorState, ASK_TOOL, GENERAL_BOARD, type PrFailure, type ReportKind, type ReportLang, type ToolkitFile, type ToolkitItem, type AgentPlanStep, type TaskSchedule, type MemoryProposalKind, type Preferences, DEV_TOKEN_PATH, setCustomEngines, type CustomAcpAgentInfo, EDIT_TOOLS, FALLBACK_MODELS, type EngineCommand, type ModelChoice, WS_PROTOCOL, WS_RESUME_PROTOCOL, WS_TOKEN_PREFIX, REMOTE_CLOSE, type AskQuestion, type Attachment, type ChangedFile, type ClaudeAuthInfo, type ClaudeKeyTest, type ClientCommand, type Engine, EngineStatus, type FolderInfo, type GitStatus, type MemoryEntry, type ProjectTask, type CheckRun, type ReviewScope, type DelegationMode, type DelegationSource, type TrustEntry, type UpdateInfo, PendingEdit, PendingTool, ServerEvent, SessionInfo } from "@seework/shared";
import { deviceProtocols, forgetDevice, isRemoteMode, remoteWsUrl } from "./deviceAuth";
import { browserStore } from "./browserStore";
import { terminalStore } from "./terminals";
import { issuesStore } from "./seework/IssuesPicker";
import { engineSetupStore } from "./engineSetupStore";
import { liveReplies } from "./liveReply";
import { emitAppControl } from "./appControl";
import type { CodexAuthState } from "./CodexAccount";
import type { PrCommentResult } from "./PrReview";
import type { SessionReport } from "./ExportDialog";
import { mediaStore } from "./media";
import { remoteStore } from "./remoteStore";
import { pushStore } from "./pushClient";
import { NOT_SENT_MESSAGE, NOT_SENT_MESSAGE_EN, PromptTracker, sendIfOpen } from "./promptAck";
import { composerText as tx } from "./composerLocale";
import { showNotification } from "./alerts";
import { openTasks } from "./settingsNav";
import { AuthFailures, Liveness, backoffDelay, isAuthFailure, type ConnectionState } from "./reconnect";
import { SeqTracker } from "./seq";
import { installDevConnectionTools } from "./devConnection";
import { Outbox, newMsgId, type OutboxItem } from "./outbox";

export interface EnginesInfo {
  statuses: EngineStatus[];
  checkedAt: number;
  git?: GitStatus;
}

/** آخر رد على get-changes لكل جلسة */
export interface ChangesInfo {
  files: ChangedFile[];
  error?: string;
  at: number;
}

export type WorkspaceConfirm = Extract<ServerEvent, { type: "workspace-confirm" }>;
export type WorkspaceResult = Extract<ServerEvent, { type: "workspace-result" }>;
export type UndoConfirm = Extract<ServerEvent, { type: "shell-undo-confirm" }>;
export type RewindConfirm = Extract<ServerEvent, { type: "rewind-confirm" }>;
/** إعداد فحوص مشروع الجلسة (آخر رد)؛ at يميّز الردود */
export type ChecksConfigInfo = Omit<Extract<ServerEvent, { type: "checks-config" }>, "type" | "sessionId"> & { at: number };
/** ذاكرة مشروع (آخر رد أو بث لنطاقه)؛ error = سبب رفض آخر أمر من هذي النافذة */
export interface MemoryInfo {
  dir: string | null;
  entries: MemoryEntry[];
  error?: string;
  at: number;
}
/** المهام المجدولة لمشروع (آخر رد أو بث لنطاقه) */
export interface SchedulesInfo {
  dir: string;
  schedules: TaskSchedule[];
  error?: string;
}
/** لوحة مهام مشروع (آخر رد أو بث لنطاقه)؛ error = سبب رفض آخر أمر من هذي النافذة */
export interface TasksInfo {
  dir: string;
  tasks: ProjectTask[];
  error?: string;
  at: number;
}
/** تجهيز «افتح طلب دمج» (آخر رد للجلسة) */
export type PrDraft = Omit<Extract<ServerEvent, { type: "pr-draft" }>, "type"> & { at: number };
/** نتيجة تجهيز أو فتح طلب الدمج (آخر رد للجلسة)؛ at يميّز الردود */
export type PrResult = Omit<Extract<ServerEvent, { type: "pr-result" }>, "type"> & { at: number };
/** رد /usage: اليوم والأسبوع (كل الجلسات) وحدود الخطة لو متوفرة */
export type UsageReport = Extract<ServerEvent, { type: "usage-report" }>;
/** رد صفحة الاستهلاك: النشاط وحدود كل محرّك */
export type EngineStatsData = Extract<ServerEvent, { type: "engine-stats" }>;
/** سؤال الحَكَم عن محاولات مهمة: شغّال، أو آخر خطأ */
export type JudgeState = { running: boolean; error?: string };
export type AuditLogData = Extract<ServerEvent, { type: "audit-log" }>;
export type UsagePageData = Extract<ServerEvent, { type: "usage-page" }>;
/** حالة استنساخ واحد (بمعرّف النافذة) */
export type CloneState =
  | { state: "running"; percent: number | null; phase: string; line: string }
  /** نزل وينتظر المستخدم يختار مكانه؛ error = ما انتقل للمكان المختار */
  | { state: "staged"; error?: string }
  | { state: "placing" }
  | { state: "done"; path: string }
  | { state: "failed"; error: string; cancelled?: boolean };

export type DirListing = Extract<ServerEvent, { type: "dir-listing" }>;

/** الواجهة من المستمع البعيد (الجوال): الاتصال بتوقيع مفتاح الجهاز بدل الرمز */
const REMOTE_MODE = typeof window !== "undefined" && isRemoteMode();
const WS_URL = REMOTE_MODE ? remoteWsUrl() : ((typeof window !== "undefined" ? (window as { seework?: { wsUrl?: string } }).seework?.wsUrl : undefined) ?? import.meta.env.VITE_SEEWORK_WS ?? "ws://127.0.0.1:4317");

/**
 * رمز الاتصال: في Electron تمرره العملية الرئيسية عبر preload (window.seework.token)،
 * وفي وضع التطوير نجيبه من middleware حق Vite. نجيبه من جديد مع كل محاولة اتصال
 * لأن إعادة تشغيل الخادم تغيّر الرمز.
 */
async function fetchToken(): Promise<string> {
  const injected = (window as { seework?: { token?: string } }).seework?.token;
  if (injected) return injected;
  const res = await fetch(DEV_TOKEN_PATH, { cache: "no-store" });
  if (!res.ok) throw new Error(tx(`تعذّر جلب رمز الاتصال (${res.status})`, `Couldn't fetch the connection token (${res.status})`));
  return ((await res.json()) as { token: string }).token;
}

/** نتيجة تفويض (delegation-result) بدون الحقول اللي في عنصر التفويض نفسه */
export type DelegationOutcome = Omit<Extract<ServerEvent, { type: "delegation-result" }>, "type" | "sessionId" | "id" | "engine" | "mode">;

/** sub = معرّف التفويض: الحدث من وكيل فرعي داخل الجلسة (ينعرض داخل كتلة التفويض) */
export type FeedItem = FeedItemBase & { sub?: string };

type FeedItemBase =
  /** missing = الملف ما عاد موجوداً على القرص (تعرضه الواجهة "المرفق غير متوفر") */
  | { kind: "user"; key: string; text: string; files?: { name: string; missing?: boolean }[]; /** معرّف نقطة الرجوع (لقطة الملفات قبل الرسالة) */ checkpoint?: string; /** عنوان المحادثة اللي أرسل وكيلها الرسالة */ from?: string; /** وُجّهت أثناء الدور */ steered?: true }
  | { kind: "assistant"; key: string; text: string }
  /** تفكير النموذج: ينعرض مطوياً */
  | { kind: "thinking"; key: string; text: string }
  | { kind: "tool"; key: string; tool: string; summary: string }
  /** صورة أو فيديو رجّعه المحرّك نفسه (مو ملف في المشروع) */
  | { kind: "media"; key: string; path: string }
  /** auto = وافق عليه الخادم تلقائياً حسب وضع الموافقات */
  | { kind: "edit"; key: string; edit: PendingEdit; state: Decision; auto?: true; submitted?: true }
  /** exit = نهاية الأمر الموافق عليه (command-exit)؛ ما وصلت = الأمر لسا شغّال أو المحرّك ما بلّغ */
  | { kind: "request"; key: string; request: PendingTool; state: Decision; auto?: true; submitted?: true; exit?: { code?: number; failed?: true } }
  /** سؤال من الوكيل (AskUserQuestion)؛ state = approved بعد الإجابة، وanswers = الجواب (نص السؤال ← الجواب) */
  | { kind: "question"; key: string; questions: AskQuestion[]; state: Decision; answers?: Record<string, string> }
  /** نتيجة لقطتي أمر shell (key = معرّف طلب الموافقة)؛ undo = نتيجة زر التراجع */
  | { kind: "shell"; key: string; command: string; note: Extract<ServerEvent, { type: "shell-changes" }>["note"]; files: ChangedFile[]; message?: string; undo?: { ok: boolean; message?: string } }
  /** نتيجة «تثبيت الحزم» (المخرجات مقطوعة) */
  | { kind: "install"; key: string; command: string; ok: boolean; code?: number; output: string; message?: string }
  /** نتيجة «راجع بمحرّك ثاني» */
  | { kind: "review"; key: string; engine: Engine; scope: ReviewScope; ok: boolean; text: string; files: number; error?: string; cancelled?: true; durationMs: number }
  /** تفويض مهمة لمحرّك ثاني (وكيل فرعي): result = النتيجة لما يخلص */
  | { kind: "delegation"; key: string; id: string; engine: Engine; mode: DelegationMode; source: DelegationSource; task: string; by: Engine; pr?: string; result?: DelegationOutcome }
  /** وكيل الجلسة يطلب يفوّض مهمة (أداة seework_delegate): بطاقة موافقة */
  | { kind: "delegation-request"; key: string; from: Engine; engine: Engine; mode: DelegationMode; task: string; state: Decision; submitted?: true }
  /** نتيجة «شغّل الفحوص»؛ agent = طلبها الوكيل بنفسه (أداة run_checks) */
  | { kind: "checks"; key: string; ok: boolean; results: CheckRun[]; auto?: true; agent?: true; durationMs: number }
  /** خطة الوكيل (أداة update_plan): بطاقة وحدة لكل دور، كل تحديث يحل محلها */
  | { kind: "plan"; key: string; steps: AgentPlanStep[]; explanation?: string }
  /** نقطة رجوع حفظها الوكيل (checkpoint) أو رجع لها (restore_checkpoint، files = عدد الملفات) */
  | { kind: "checkpoint"; key: string; id: string; action: "saved" | "restored"; label?: string; files?: number }
  /** الوكيل يقترح ملاحظة للذاكرة (أداة memory_propose): pending لين يقرر المستخدم */
  /** مهام أو مهمة مجدولة أضافها الوكيل بطلبك في المحادثة */
  | { kind: "tasks-added"; key: string; tasks: { id: string; title: string }[]; schedule?: Pick<TaskSchedule, "id" | "title" | "time" | "days" | "date" | "remind" | "engine" | "approvalMode"> }
  | { kind: "memory-proposal"; key: string; id: string; memoryKind: MemoryProposalKind; text: string; reason?: string; state: "pending" | "accepted" | "dismissed" }
  /** models = النماذج اللي اشتغلت فعلاً في هذا الدور */
  | { kind: "turn"; key: string; costUsd?: number; models?: string[]; durationMs?: number }
  | { kind: "error"; key: string; text: string; engineFailure?: true; errorCode?: string }
  /** action: زر «إعادة التشغيل الآن» (تغيّرت إعدادات المشروع والمحرّك شغّال بالقديمة) */
  | { kind: "notice"; key: string; text: string; action?: "restart-engine"; compact?: true; warn?: true }
  /** انتقل سياق المحادثة لمحرّك جديد: text = النص اللي انرسل له بالضبط */
  | { kind: "handoff"; key: string; from: Engine; to: Engine; messages: number; chars: number; text: string; since?: true; /** النقل ما وصل (فشل الاستئناف) واستُبدل بنقل كامل */ superseded?: true };

/** cancelled = أُلغي الطلب من المحرّك أو بانتهاء الجلسة (لا أن المستخدم رفضه)؛ restart = أُلغي لأن الخادم أُعيد تشغيله */
export type Decision = "pending" | "approved" | "rejected" | "cancelled" | "restart";

export interface State {
  sessions: Record<string, SessionInfo>;
  feeds: Record<string, FeedItem[]>;
  /** جلسات ما رجعت من الخادم بعد إعادة تشغيله (ملفها انحذف أو تالف): نعرضها منقطعة ونعطّل الإرسال فيها */
  lost: Record<string, true>;
  /** جلسات وصل سجلها من الخادم (history)؛ غيرها نطلب سجلها لما تنفتح */
  loaded: Record<string, true>;
}

export const LOST_MESSAGE = "انقطعت الجلسة بسبب إعادة تشغيل الخادم";

export const emptyState = (): State => ({ sessions: {}, feeds: {}, lost: {}, loaded: {} });

/** forget = إزالة جلسة منقطعة من الواجهة فقط (ما لها وجود في الخادم أصلاً) */
export type Action =
  | { type: "event"; event: ServerEvent }
  | { type: "forget"; sessionId: string }
  /** بعد إعادة الاتصال بنفس الخادم: هذي الجلسات تكمّل بـ resume، فما ينطلب سجلها من جديد */
  | { type: "keep-loaded"; ids: string[] }
  /** resync: سجل الجلسة لازم ينطلب كامل */
  | { type: "unload"; sessionId: string }
  /** قرار تراجع عنه المستخدم (من الصندوق) أو رفضه الخادم: البطاقة ترجع تقبل قرار */
  | { type: "approval-unsubmitted"; sessionId: string; id: string }
  | { type: "approval-submitted"; sessionId: string; id: string };

let seq = 0;
const key = () => `k${++seq}`;

/** بطاقة تنتظر قرار المستخدم (موافقة أو جواب) */
const isDecisionItem = (it: FeedItem): it is Extract<FeedItem, { kind: "edit" | "request" | "question" | "delegation-request" }> => it.kind === "edit" || it.kind === "request" || it.kind === "question" || it.kind === "delegation-request";

/** وسم الوكيل الفرعي على عنصر المحادثة */
const subOf = (e: { sub?: string }) => (e.sub ? { sub: e.sub } : {});

function push(state: State, sessionId: string, item: FeedItem): State {
  return { ...state, feeds: { ...state.feeds, [sessionId]: [...(state.feeds[sessionId] ?? []), item] } };
}

/** يظهر لما ينقطع الاتصال وفيه حذف ما وصل تأكيده */
export const DELETE_UNCONFIRMED_MESSAGE = "انقطع الاتصال قبل ما يأكّد الخادم حذف الجلسة، فرجّعناها للقائمة. لو بقت بعد ما يرجع الاتصال، احذفها مرة ثانية.";

/**
 * بعد إعادة الاتصال (sync): الجلسات اللي طلبنا حذفها وما وصل تأكيدها. اللي غابت عن الخادم انحذفت فعلاً
 * (ننساها بدل ما تنعرض «ضاعت»)، واللي رجعت ما انحذفت وتبقى في القائمة.
 */
export function settleDeletes(unconfirmed: Record<string, true>, sessionIds: readonly string[]): { deleted: string[]; kept: string[] } {
  const alive = new Set(sessionIds);
  const ids = Object.keys(unconfirmed);
  return { deleted: ids.filter((id) => !alive.has(id)), kept: ids.filter((id) => alive.has(id)) };
}

function without<T>(rec: Record<string, T>, id: string): Record<string, T> {
  const { [id]: _gone, ...rest } = rec;
  return rest;
}

function remove(state: State, id: string): State {
  return { sessions: without(state.sessions, id), feeds: without(state.feeds, id), lost: without(state.lost, id), loaded: without(state.loaded, id) };
}

export function reducer(state: State, action: Action): State {
  if (action.type === "forget") return remove(state, action.sessionId);
  if (action.type === "keep-loaded") return action.ids.length ? { ...state, loaded: { ...state.loaded, ...Object.fromEntries(action.ids.map((id) => [id, true as const])) } } : state;
  if (action.type === "unload") return state.loaded[action.sessionId] ? { ...state, loaded: without(state.loaded, action.sessionId) } : state;
  if (action.type === "approval-unsubmitted") {
    const feed = state.feeds[action.sessionId];
    if (!feed) return state;
    return { ...state, feeds: { ...state.feeds, [action.sessionId]: feed.map((it) =>
      (it.kind === "edit" || it.kind === "request" || it.kind === "delegation-request") && it.key === action.id && it.submitted
        ? { ...it, submitted: undefined } : it,
    ) } };
  }
  if (action.type === "approval-submitted") {
    const feed = state.feeds[action.sessionId];
    if (!feed) return state;
    return { ...state, feeds: { ...state.feeds, [action.sessionId]: feed.map((it) =>
      (it.kind === "edit" || it.kind === "request" || it.kind === "delegation-request") && it.key === action.id && it.state === "pending"
        ? { ...it, submitted: true } : it,
    ) } };
  }

  const e = action.event;
  switch (e.type) {
    case "session":
      if (state.lost[e.session.id]) return state;
      return { ...state, sessions: { ...state.sessions, [e.session.id]: e.session } };
    case "user-text":
      return push(state, e.sessionId, { kind: "user", key: key(), text: e.text, files: e.files?.map((f) => ({ name: f.name, ...(f.missing ? { missing: true } : {}) })), ...(e.checkpoint ? { checkpoint: e.checkpoint.id } : {}), ...(e.from ? { from: e.from.title } : {}), ...(e.steered ? { steered: true as const } : {}) });
    case "handoff": {
      // نقل كامل حلّ محل سطر الفرق (فشل الاستئناف): نعلّم الأخير «ما وصل»
      let feed = state.feeds[e.sessionId] ?? [];
      if (e.replaces) {
        let i = feed.length - 1;
        while (i >= 0 && !(feed[i]!.kind === "handoff" && (feed[i] as { since?: true; superseded?: true }).since && !(feed[i] as { superseded?: true }).superseded)) i--;
        if (i >= 0) feed = feed.map((it, j) => (j === i ? { ...it, superseded: true as const } : it));
      }
      return push({ ...state, feeds: { ...state.feeds, [e.sessionId]: feed } }, e.sessionId, { kind: "handoff", key: key(), from: e.from, to: e.to, messages: e.messages, chars: e.chars, text: e.text, ...(e.since ? { since: true as const } : {}) });
    }
    // حالة خروج أمر: ما لها سطر لحالها، تنكتب على طلب الأمر نفسه (الفاشل يبقى ظاهراً في المحادثة)
    case "command-exit": {
      const feed = state.feeds[e.sessionId];
      if (!feed?.some((it) => it.kind === "request" && it.key === e.id)) return state;
      const exit = { ...(e.exitCode !== undefined ? { code: e.exitCode } : {}), ...(e.failed ? { failed: true as const } : {}) };
      return { ...state, feeds: { ...state.feeds, [e.sessionId]: feed.map((it) => (it.kind === "request" && it.key === e.id ? { ...it, exit } : it)) } };
    }
    case "notice":
      return push(state, e.sessionId, { kind: "notice", key: key(), text: e.text, ...(e.action ? { action: e.action } : {}), ...(e.compact ? { compact: true as const } : {}), ...(e.warn ? { warn: true as const } : {}) });
    case "history": {
      // نبني المحادثة من السجل المحفوظ بنفس المنطق، بدون لمس بيانات الجلسة (التكلفة الحالية تجي من حدث session)
      let replay = emptyState();
      for (const ev of e.events) {
        // Older session logs predate the presentation marker. The plan length error is generated locally.
        const event = ev.type === "error" && ev.message !== "الخطة طويلة جداً. اطلب خطة أقصر."
          ? { ...ev, engineFailure: true as const }
          : ev;
        replay = reducer(replay, { type: "event", event });
      }
      return { ...state, feeds: { ...state.feeds, [e.sessionId]: replay.feeds[e.sessionId] ?? [] }, loaded: { ...state.loaded, [e.sessionId]: true } };
    }
    case "session-deleted":
      return remove(state, e.sessionId);
    case "assistant-delta":
      // liveReply.ts ياخذه قبل الـ reducer
      return state;
    case "assistant-text":
      return push(state, e.sessionId, e.errorCode
        ? { kind: "error", key: key(), text: e.text, engineFailure: true, errorCode: e.errorCode, ...subOf(e) }
        : { kind: "assistant", key: key(), text: e.text, ...subOf(e) });
    case "assistant-thinking":
      return push(state, e.sessionId, { kind: "thinking", key: key(), text: e.text, ...subOf(e) });
    case "tool-use":
      // أدوات التعديل تظهر كبطاقة diff مستقلة، والسؤال كبطاقة سؤال، فلا نكررها
      if ((EDIT_TOOLS as readonly string[]).includes(e.tool) || e.tool === ASK_TOOL) return state;
      return push(state, e.sessionId, { kind: "tool", key: key(), tool: e.tool, summary: e.summary, ...subOf(e) });
    case "media":
      return push(state, e.sessionId, { kind: "media", key: key(), path: e.path, ...subOf(e) });
    case "edit-request":
      return push(state, e.sessionId, { kind: "edit", key: e.edit.id, edit: e.edit, state: "pending", ...subOf(e) });
    case "tool-request":
      return push(state, e.sessionId, { kind: "request", key: e.request.id, request: e.request, state: "pending", ...subOf(e) });
    case "question-request":
      return push(state, e.sessionId, { kind: "question", key: e.id, questions: e.questions, state: "pending", ...subOf(e) });
    case "shell-changes":
      // مفتاح مختلف عن بطاقة الطلب نفسها (نفس المعرّف)
      return push(state, e.sessionId, { kind: "shell", key: `shell-${e.id}`, command: e.command, note: e.note, files: e.files, ...(e.message ? { message: e.message } : {}), ...subOf(e) });
    case "shell-undone": {
      const feed = (state.feeds[e.sessionId] ?? []).map((it) => (it.kind === "shell" && it.key === `shell-${e.id}` ? { ...it, undo: { ok: e.ok, message: e.message } } : it));
      return { ...state, feeds: { ...state.feeds, [e.sessionId]: feed } };
    }
    case "install-result":
      return push(state, e.sessionId, { kind: "install", key: key(), command: e.command, ok: e.ok, ...(e.code !== undefined ? { code: e.code } : {}), output: e.output, ...(e.message ? { message: e.message } : {}) });
    case "review-result":
      return push(state, e.sessionId, { kind: "review", key: `review-${e.id}`, engine: e.engine, scope: e.scope, ok: e.ok, text: e.text, files: e.files, ...(e.error ? { error: e.error } : {}), ...(e.cancelled ? { cancelled: true as const } : {}), durationMs: e.durationMs });
    case "delegation-start":
      return push(state, e.sessionId, { kind: "delegation", key: `dlg-${e.id}`, id: e.id, engine: e.engine, mode: e.mode, source: e.source, task: e.task, by: e.by, ...(e.pr ? { pr: e.pr } : {}) });
    case "delegation-result": {
      const { type: _t, sessionId: _s, id, engine, mode, ...result } = e;
      const feed = state.feeds[e.sessionId] ?? [];
      if (!feed.some((it) => it.kind === "delegation" && it.id === id)) {
        return push(state, e.sessionId, { kind: "delegation", key: `dlg-${id}`, id, engine, mode, source: "ui", task: "", by: engine, result });
      }
      return { ...state, feeds: { ...state.feeds, [e.sessionId]: feed.map((it) => (it.kind === "delegation" && it.id === id ? { ...it, result } : it)) } };
    }
    case "delegation-request":
      return push(state, e.sessionId, { kind: "delegation-request", key: e.id, from: e.from, engine: e.engine, mode: e.mode, task: e.task, state: "pending" });
    case "checks-result":
      return push(state, e.sessionId, { kind: "checks", key: `checks-${e.id}`, ok: e.ok, results: e.results, ...(e.auto ? { auto: true as const } : {}), ...(e.agent ? { agent: true as const } : {}), durationMs: e.durationMs });
    case "agent-checkpoint":
      return push(state, e.sessionId, { kind: "checkpoint", key: `cp-${key()}`, id: e.id, action: e.action, ...(e.label ? { label: e.label } : {}), ...(e.files !== undefined ? { files: e.files } : {}) });
    case "tasks-added":
      return push(state, e.sessionId, { kind: "tasks-added", key: `tasks-${e.id}`, tasks: e.tasks, ...(e.schedule ? { schedule: e.schedule } : {}) });
    case "memory-proposal":
      return push(state, e.sessionId, { kind: "memory-proposal", key: `mem-${e.id}`, id: e.id, memoryKind: e.kind, text: e.text, ...(e.reason ? { reason: e.reason } : {}), state: "pending" });
    case "memory-proposal-resolved": {
      const feed = (state.feeds[e.sessionId] ?? []).map((it) =>
        it.kind === "memory-proposal" && it.id === e.id ? { kind: it.kind, key: it.key, id: it.id, memoryKind: it.memoryKind, text: it.text, ...(it.reason ? { reason: it.reason } : {}), state: e.accepted ? ("accepted" as const) : ("dismissed" as const) } : it,
      );
      return { ...state, feeds: { ...state.feeds, [e.sessionId]: feed } };
    }
    case "agent-plan": {
      const feed = state.feeds[e.sessionId] ?? [];
      const plan = { steps: e.steps, ...(e.explanation ? { explanation: e.explanation } : {}) };
      // نفس الدور (بعد آخر رسالة من المستخدم): تتحدّث البطاقة نفسها مكانها
      let at = -1;
      for (let i = feed.length - 1; i >= 0 && feed[i]!.kind !== "user"; i--) if (feed[i]!.kind === "plan") { at = i; break; }
      if (at < 0) return push(state, e.sessionId, { kind: "plan", key: `plan-${key()}`, ...plan });
      return { ...state, feeds: { ...state.feeds, [e.sessionId]: feed.map((it, i) => (i === at ? { kind: "plan" as const, key: it.key, ...plan } : it)) } };
    }
    case "approval-resolved": {
      const feed = (state.feeds[e.sessionId] ?? []).map((it) =>
        isDecisionItem(it) && it.key === e.id
          ? { ...it, state: (e.restart ? "restart" : e.cancelled ? "cancelled" : e.approved ? "approved" : "rejected") as Decision, ...(it.kind === "question" && e.answers ? { answers: e.answers } : {}), ...(it.kind !== "question" ? { submitted: undefined, ...(e.auto ? { auto: true as const } : {}) } : {}) }
          : it,
      );
      return { ...state, feeds: { ...state.feeds, [e.sessionId]: feed } };
    }
    case "turn-done": {
      const s = state.sessions[e.sessionId];
      const next = s ? { ...state, sessions: { ...state.sessions, [e.sessionId]: { ...s, usage: e.usage } } } : state;
      return push(next, e.sessionId, { kind: "turn", key: key(), costUsd: e.turnCostUsd, ...(e.models?.length ? { models: e.models } : {}), ...(e.durationMs !== undefined ? { durationMs: e.durationMs } : {}) });
    }
    case "error":
      return e.sessionId ? push(state, e.sessionId, { kind: "error", key: key(), text: e.message,
        ...(e.engineFailure ? { engineFailure: true, errorCode: e.errorCode } : {}),
      }) : state;
    case "sync": {
      // الجلسات التي تعرفها الواجهة وما رجعت من الخادم: الخادم أُعيد تشغيله وضاعت
      const alive = new Set(e.sessionIds);
      const gone = Object.keys(state.sessions).filter((id) => !alive.has(id) && !state.lost[id]);
      // اتصال جديد: ممكن فاتتنا أحداث وقت الانقطاع، فنعيد طلب سجل أي جلسة تنفتح
      if (!gone.length) return { ...state, loaded: {} };
      let next: State = { ...state, loaded: {}, lost: { ...state.lost }, sessions: { ...state.sessions }, feeds: { ...state.feeds } };
      for (const id of gone) {
        next.lost[id] = true;
        // نوقف مؤشر "يعمل…" ونقفل الموافقات المعلّقة (ما عاد في أحد ينتظر قرارها)
        next.sessions[id] = { ...state.sessions[id], status: "idle" };
        const feed = (state.feeds[id] ?? []).map((it) => (isDecisionItem(it) && it.state === "pending" ? { ...it, state: "cancelled" as Decision } : it));
        next.feeds[id] = [...feed, { kind: "error", key: key(), text: tx(LOST_MESSAGE, "The session was cut off by a server restart") }];
      }
      return next;
    }
    case "dir-listing":
    case "engines-status":
    case "folder-info":
    case "native-folder":
    case "trust-list":
    case "toolkit":
    case "toolkit-file":
    case "toolkit-saved":
    case "apps":
    case "voice-state":
    case "voice-text":
    case "workspace-changes":
    case "media-chunk":
    case "workspace-confirm":
    case "move-result":
    case "workspace-result":
    case "shell-undo-confirm":
    case "rewind-confirm":
    case "memory":
    case "checks-config":
    case "pr-failures":
    case "pr-comment-result":
    case "tasks":
    case "schedules":
    case "app-control":
    case "reminder":
    case "judge":
    case "pr-draft":
    case "pr-result":
    case "models":
    case "prompt-ack":
    case "commands":
    case "session-report":
    case "usage-report":
    case "usage-page":
    case "engine-stats":
    case "audit-log":
    case "clone-progress":
    case "clone-staged":
    case "clone-done":
    case "clone-failed":
    case "claude-auth":
    case "opencode-key":
    case "codex-auth":
    case "claude-key-test":
    case "updates":
    case "preferences":
    // الوصول البعيد خارج الـ reducer (remoteStore)
    case "remote-status":
    case "remote-pairing":
    case "push-info":
    case "acp-agents":
    // الطرفيات خارج الـ reducer (terminalStore)
    // المتصفح المدمج خارج الـ reducer (browserStore)
    case "browser-state":
    case "browser-frame":
    case "browser-log":
    case "browser-compare":
    case "browser-element":
    case "issues":
    case "terminal-opened":
    case "terminal-output":
    case "terminal-exit":
    case "terminal-error":
    // إعداد المحرّكات خارج الـ reducer (engineSetupStore)
    case "engine-setup-error":
    case "engine-setup-done":
    case "engine-login":
    // الإعادة بعد الانقطاع يتابعها الاتصال نفسه (useServer)، مو الـ reducer
    case "resumed":
    case "resync":
    case "ping":
    case "ack":
      return state;
  }
}

export function useServer() {
  const [state, dispatch] = useReducer(reducer, undefined, emptyState);
  const [connected, setConnected] = useState(false);
  const [connection, setConnection] = useState<ConnectionState>({ state: "reconnecting", retryAt: Date.now(), attempt: 0 });
  /** «أعد المحاولة الحين» */
  const retryNowRef = useRef<() => void>(() => {});
  const [lastError, setLastError] = useState<{ message: string; engineFailure?: true } | null>(null);
  const [dirListing, setDirListing] = useState<DirListing | null>(null);
  const [engines, setEngines] = useState<EnginesInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [folderInfo, setFolderInfo] = useState<FolderInfo | null>(null);
  /** آخر رد على نافذة اختيار المجلد الأصلية (at يميّز الردود المتتالية) */
  const [nativeFolder, setNativeFolder] = useState<{ path: string | null; error?: string; at: number } | null>(null);
  /** قرارات الثقة المحفوظة (قسم «المجلدات الموثوقة» في الإعدادات)؛ null = ما وصلت بعد */
  const [trustList, setTrustList] = useState<{ entries: TrustEntry[]; error?: string } | null>(null);
  const [changes, setChanges] = useState<Record<string, ChangesInfo>>({});
  /** جلسات طلبنا حذفها وننتظر الخادم: تختفي من القائمة فوراً وترجع لو فشل الحذف أو طلب تأكيداً */
  const [deleting, setDeleting] = useState<Record<string, true>>({});
  /** آخر طلب تأكيد ثاني من الخادم (حذف جلسة نسختها فيها تغييرات ما اندمجت) */
  const [confirm, setConfirm] = useState<WorkspaceConfirm | null>(null);
  /** آخر نتيجة «حفظ ودمج» */
  const [result, setResult] = useState<WorkspaceResult | null>(null);
  /** تأكيد التراجع عن أمر shell (فيه الملفات اللي تغيّرت بعد الأمر) */
  const [undoConfirm, setUndoConfirm] = useState<UndoConfirm | null>(null);
  const [rewindConfirm, setRewindConfirm] = useState<RewindConfirm | null>(null);
  /** ذاكرة كل مشروع (بمفتاحه)، ومفتاح مشروع كل جلسة */
  const [memory, setMemory] = useState<Record<string, MemoryInfo>>({});
  const [memoryScopes, setMemoryScopes] = useState<Record<string, string>>({});
  /** لكل مراجعة طلب دمج: نتيجة آخر تعليق أرسلناه */
  const [prComments, setPrComments] = useState<Record<string, PrCommentResult>>({});
  const [toolkitFile, setToolkitFile] = useState<{ file: string; content?: ToolkitFile; error?: string } | null>(null);
  const [apps, setApps] = useState<AppConnectorState[] | null>(null);
  const [toolkitSaved, setToolkitSaved] = useState<{ file?: string; error?: string; at: number } | null>(null);
  const [toolkit, setToolkit] = useState<{ dir?: string; items: ToolkitItem[] } | null>(null);
  const [prFailures, setPrFailures] = useState<Record<string, PrFailure[]>>({});
  const [checksConfig, setChecksConfig] = useState<Record<string, ChecksConfigInfo>>({});
  /** لوحة مهام كل مشروع (بمفتاحه)، ومفتاح مشروع كل جلسة طلبتها */
  const [tasks, setTasks] = useState<Record<string, TasksInfo>>({});
  const [schedules, setSchedules] = useState<Record<string, SchedulesInfo>>({});
  const [taskScopes, setTaskScopes] = useState<Record<string, string>>({});
  const [prDrafts, setPrDrafts] = useState<Record<string, PrDraft>>({});
  const [prResults, setPrResults] = useState<Record<string, PrResult>>({});
  /** اسم مستخدم النظام (من رسالة sync الأولى) */
  /** أوامر المحرّك وSkills حقته لكل جلسة (تتجدد كل ما انفتحت القائمة، ويدفعها المحرّك لو تغيّرت) */
  const [commands, setCommands] = useState<Record<string, EngineCommand[]>>({});
  /** آخر تقرير /usage لكل جلسة */
  const [usage, setUsage] = useState<Record<string, UsageReport>>({});
  /** آخر رد لصفحة الاستهلاك؛ pending = طلبنا تحديثاً ولسا ما وصل الرد الكامل */
  const [engineStats, setEngineStats] = useState<EngineStatsData | null>(null);
  /** آخر 30 يوم دائماً (للاختيار التلقائي): engineStats يتغيّر مع مدة صفحة الوكلاء */
  const [monthStats, setMonthStats] = useState<EngineStatsData | null>(null);
  const [judging, setJudging] = useState<Record<string, JudgeState>>({});
  const [auditLog, setAuditLog] = useState<AuditLogData | null>(null);
  const [usagePage, setUsagePage] = useState<UsagePageData | null>(null);
  /** الاستنساخات اللي طلبناها (بمعرّف كل نافذة) */
  const [clones, setClones] = useState<Record<string, CloneState>>({});
  /** إعداد Claude من الخادم (بدون المفتاح نفسه)، وسبب رفض آخر أمر إعداد */
  /** حالة التحقق من التحديثات (يرسلها الخادم عند الاتصال وبعد كل تغيير) */
  const [updates, setUpdates] = useState<UpdateInfo | null>(null);
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [codexAuth, setCodexAuth] = useState<CodexAuthState>(null);
  const [openCodeKey, setOpenCodeKey] = useState<{ saved: boolean; error?: string } | null>(null);
  const [claudeAuth, setClaudeAuth] = useState<{ info: ClaudeAuthInfo; error?: string; at: number } | null>(null);
  /** وكلاء ACP المضافين من الإعدادات، وسبب رفض آخر طلب أو معرّف آخر حفظ (للطالب بس) */
  const [acpAgents, setAcpAgents] = useState<{ agents: CustomAcpAgentInfo[]; error?: string; savedId?: string; at: number } | null>(null);
  /** نتيجة آخر «اختبار المفتاح» */
  const [keyTest, setKeyTest] = useState<{ result: ClaudeKeyTest; message: string } | null>(null);
  /** طلبات get-commands اللي تنتظر ردها */
  const moveWaiters = useRef(new Map<string, (error: string | null) => void>());
  const reportWaiter = useRef<{ key: string; done: (r: SessionReport) => void } | null>(null);
  const commandWaiters = useRef(new Map<string, ((r: { commands: EngineCommand[]; error?: string }) => void)[]>());
  /** قائمة نماذج Claude من المحرّك؛ قبل ما تنعرف: القائمة الاحتياطية */
  const [modelsByEngine, setModelsByEngine] = useState<Partial<Record<Engine, ModelChoice[]>>>({});
  /** قائمة Claude (الاستخدام القديم)؛ المحرّكات الثانية من modelsByEngine عبر modelsFor */
  const models = modelsByEngine["claude-code"] ?? FALLBACK_MODELS;
  const wsRef = useRef<WebSocket | null>(null);
  /**
   * صندوق الصادر: رسائل وقرارات تنتظر الاتصال أو تأكيد الخادم. قرار واحد لكل بطاقة (يمنع الضغطة الثانية
   * حتى قبل ما يرسم React البطاقة مقفلة)
   */
  const [outboxItems, setOutboxItems] = useState<readonly OutboxItem[]>([]);
  const [outbox] = useState(() => new Outbox((items) => setOutboxItems(items)));
  const lostRef = useRef(state.lost);
  lostRef.current = state.lost;
  const deletingRef = useRef(deleting);
  deletingRef.current = deleting;
  /** حذف طلبناه وانقطع الاتصال قبل تأكيده: نحسمه بأول sync بعد الرجوع */
  const unconfirmedDeletes = useRef<Record<string, true>>({});
  /** جلسات طلبنا سجلها في هذا الاتصال، حتى ما نكرر الطلب قبل ما يوصل الرد */
  const requested = useRef(new Set<string>());
  /** رسائل المستخدم اللي تنتظر تأكيد الخادم؛ مربع الكتابة ما يمسح النص قبله */
  const prompts = useRef(new PromptTracker());
  /** بدء جلسات برسالتها الأولى ننتظر تأكيدها؛ منفصلة عن prompts لأنها ما تكمّل من صندوق الصادر لو انقطع الاتصال */
  const starts = useRef(new PromptTracker());
  /** آخر seq طبّقناه لكل جلسة محمّلة، ومعرّف تشغيل الخادم (epoch) في آخر اتصال */
  const seqs = useRef(new SeqTracker());
  const epochRef = useRef<string | null>(null);
  const loadedRef = useRef(state.loaded);
  loadedRef.current = state.loaded;

  useEffect(() => {
    let stopped = false;
    let retry: ReturnType<typeof setTimeout>;
    let tokenFailing = false;
    let attempt = 0;
    let connecting = false;
    /** الجهاز البعيد فشل يتحقق 3 مرات ورا بعض: ما نعيد الاتصال لحالنا (بس بزر «أعد المحاولة») */
    let halted = false;
    const authFailures = new AuthFailures();
    /** المحاولة الجاية بتأخير يتضاعف (مع jitter)، وبدون شبكة نعرض «منقطع» */
    const schedule = () => {
      if (stopped || halted) return;
      clearTimeout(retry);
      const delay = backoffDelay(attempt++);
      setConnection(typeof navigator !== "undefined" && navigator.onLine === false ? { state: "offline" } : { state: "reconnecting", retryAt: Date.now() + delay, attempt });
      retry = setTimeout(() => void connect(), delay);
    };
    /** اتصال حالاً (online، رجوع الصفحة، «أعد المحاولة الحين») لو ما فيه اتصال شغّال */
    const now = () => {
      if (stopped || halted || connecting) return;
      const ws = wsRef.current;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
      clearTimeout(retry);
      void connect();
    };
    retryNowRef.current = () => {
      if (halted) {
        halted = false;
        authFailures.reset();
        attempt = 0;
      }
      now();
    };
    /** ما وصل شي 45 ثانية: الاتصال ميت؛ نتركه ونبدأ غيره بدون انتظار إغلاقه */
    const liveness = new Liveness(() => {
      const ws = wsRef.current;
      if (ws) drop(ws);
    });
    /** clean=false (أداة التطوير): بدون close، كأن الشبكة انقطعت؛ الخادم يكتشفه بالنبض */
    const drop = (ws: WebSocket, clean = true) => {
      const closed = ws.onclose;
      ws.onclose = null;
      ws.onmessage = null;
      ws.onopen = null;
      if (clean) {
        try {
          ws.close();
        } catch {
          // مقفل أصلاً
        }
      }
      closed?.call(ws, new Event("close") as CloseEvent);
    };
    /** أداة التطوير offline(seconds): ما فيه محاولة اتصال قبل هالوقت */
    let blockedUntil = 0;
    const devTools = import.meta.env.DEV
      ? installDevConnectionTools(window as unknown as Parameters<typeof installDevConnectionTools>[0], {
        drop: () => {
          const ws = wsRef.current;
          if (ws && ws.onclose) drop(ws, false);
        },
        block: (ms) => {
          blockedUntil = Date.now() + ms;
        },
      })
      : undefined;
    const wake = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const ws = wsRef.current;
      // راجعين من الخلفية والاتصال «مفتوح» بس ما وصل منه شي من زمان: ميت
      if (ws && ws.readyState === WebSocket.OPEN) {
        if (liveness.stale()) drop(ws);
        return;
      }
      attempt = 0;
      now();
    };
    const offline = () => {
      if (wsRef.current?.readyState !== WebSocket.OPEN) setConnection({ state: "offline" });
    };
    window.addEventListener("online", wake);
    window.addEventListener("offline", offline);
    document.addEventListener("visibilitychange", wake);
    const connect = async () => {
      const blocked = blockedUntil - Date.now();
      if (blocked > 0) {
        clearTimeout(retry);
        setConnection({ state: "offline" });
        retry = setTimeout(() => {
          attempt = 0;
          void connect();
        }, blocked);
        return;
      }
      connecting = true;
      let protocols: string[];
      /** الخادم البعيد عطانا challenge: الانقفال قبل الفتح بعدها رفض مصادقة، مو شبكة */
      let challengeOk = false;
      try {
        // البعيد: challenge جديد موقّع بمفتاح الجهاز لكل اتصال. المحلي: الرمز
        // WS_RESUME_PROTOCOL: أول رسالة منّا resume (بعد sync)، فالخادم يحجز أحداث الجلسات لينها بدون مهلة
        protocols = REMOTE_MODE ? await deviceProtocols() : [WS_PROTOCOL, WS_TOKEN_PREFIX + (await fetchToken()), WS_RESUME_PROTOCOL];
        challengeOk = REMOTE_MODE;
      } catch (err) {
        // الخادم يعيد التشغيل أو لسا ما كتب الرمز؛ نحاول مرة ثانية. نبلّغ عن أول فشل في كل سلسلة فقط
        if (!tokenFailing) reportClientError("fetch-token", err, { level: "warn" });
        tokenFailing = true;
        connecting = false;
        schedule();
        return;
      }
      tokenFailing = false;
      connecting = false;
      if (stopped || halted) return;
      let opened = false;
      // الرمز في Sec-WebSocket-Protocol مو في الرابط، لأن الروابط تنحفظ في السجلات
      const ws = new WebSocket(WS_URL, protocols);
      wsRef.current = ws;
      ws.onopen = () => {
        opened = true;
        attempt = 0;
        liveness.touch();
        setConnection({ state: "connected" });
        setConnected(true);
        setClientLogSink((cmd) => ws.send(JSON.stringify(cmd)));
      };
      ws.onclose = (ev) => {
        liveness.stop();
        // الجهاز البعيد: رفض مصادقة (مسحوب أو توقيع غلط، ما نفرّق بينهم) 3 مرات ورا بعض = نوقف ونعرض «ربط من جديد».
        // المفتاح يبقى لين يضغط المستخدم الزر، فانقطاع شبكة غريب ما يمسح الربط
        if (REMOTE_MODE && isAuthFailure({ opened, challengeOk, code: ev?.code, online: typeof navigator === "undefined" || navigator.onLine !== false, revokedCode: REMOTE_CLOSE.revoked }) && authFailures.fail()) halted = true;
        setConnected(false);
        setClientLogSink(null);
        // رسائل انرسلت وما تأكدت: تكمّل من الصندوق (تنعاد بنفس المعرّف لما يرجع الاتصال)
        prompts.current.disconnected((cmd) => {
          const prompt = cmd as Extract<ClientCommand, { type: "prompt" }> & { clientId: string };
          outbox.adopt({ id: prompt.clientId, sessionId: prompt.sessionId, kind: "prompt", cmd: prompt, text: prompt.text, ...(prompt.attachments?.length ? { attachments: prompt.attachments } : {}) });
        });
        // بدء جلسة برسالة ما تأكد: يُرفض والنص يبقى في المربع (ما نعيد إنشاء جلسة تلقائياً)
        starts.current.disconnected();
        outbox.disconnected();
        // نقل ما وصل رده: الـ sync الجاي يبيّن وين صارت المحادثة
        for (const done of [...moveWaiters.current.values()]) done(tx("انقطع الاتصال قبل ما نتأكد من النقل. شوف وين المحادثة بعد ما يرجع.", "The connection dropped before the move was confirmed. Check where the chat is once it’s back."));
        // حذف ما وصل تأكيده: الجلسة ترجع للقائمة الحين، والـ sync الجاي يحسم هل انحذفت فعلاً
        if (Object.keys(deletingRef.current).length) {
          unconfirmedDeletes.current = { ...unconfirmedDeletes.current, ...deletingRef.current };
          setDeleting({});
          setLastError({ message: tx(DELETE_UNCONFIRMED_MESSAGE, "The connection dropped before the server confirmed deleting the session, so it was put back in the list. If it's still there once you're reconnected, delete it again.") });
        }
        if (halted) {
          clearTimeout(retry);
          return setConnection({ state: "unverified" });
        }
        schedule();
      };
      ws.onmessage = (m) => {
        liveness.touch();
        // أول رسالة من الخادم = الجهاز اتحقق منه
        authFailures.reset();
        const event = JSON.parse(m.data) as ServerEvent;
        if (event.type === "ping") return void sendIfOpen(ws, { type: "pong" });
        // أحداث الجلسات المرقّمة: بالترتيب بالضبط؛ المكرر ينرمى، وبعد فجوة نطلب resume
        const seq = (event as { seq?: unknown }).seq;
        const sid = (event as { sessionId?: unknown }).sessionId;
        if (typeof seq === "number" && typeof sid === "string") {
          const verdict = seqs.current.accept(sid, seq);
          if (verdict === "drop") return;
          if (verdict === "gap") {
            const lastSeq = seqs.current.lastOf(sid) ?? 0;
            if (seqs.current.requestResume(sid)) sendIfOpen(ws, { type: "resume", sessions: [{ sessionId: sid, lastSeq }] });
            return;
          }
        }
        if (event.type === "resumed") return seqs.current.set(event.sessionId, event.lastSeq);
        if (event.type === "resync") {
          seqs.current.forget(event.sessionId);
          requested.current.delete(event.sessionId);
          return dispatch({ type: "unload", sessionId: event.sessionId });
        }
        if (event.type === "history") seqs.current.set(event.sessionId, event.lastSeq ?? Math.max(0, ...event.events.map((e) => e.seq ?? 0)));
        // أحداث الطرفية (والمخرجات كثيرة) تروح لمخزنها مباشرة بدون الـ reducer
        // إعداد المحرّكات (تثبيت/دخول/تحديث) يتابع طرفيته قبل ما تروح لمخزن الطرفيات
        if (engineSetupStore.handle(event)) return;
        if (voiceRecorder.handle(event)) return;
        // الوصول البعيد (للاتصالات المحلية بس) في مخزنه
        if (remoteStore.handle(event)) return;
        if (pushStore.handle(event)) return;
        if (terminalStore.handle(event)) return;
        if (browserStore.handle(event)) return;
        if (issuesStore.handle(event)) return;
        // الرد وهو ينكتب: مخزن مستقل، فما ينرسم إلا سطره بدل المحادثة كاملة مع كل جزء
        if (liveReplies.handle(event)) return;
        if (mediaStore.handle(event)) return;
        // ack أو تأكيد أو رفض لعنصر في الصندوق: الفقاعة (أو البطاقة) تتحدّث
        const fromOutbox = outbox.handle(event);
        if (fromOutbox) {
          const { item, done } = fromOutbox;
          // قرار ما تنفّذ (مو لأنه انحل قبله): البطاقة ترجع تقبل قرار
          if (!done && !item.stale && item.requestId && item.kind !== "answer") dispatch({ type: "approval-unsubmitted", sessionId: item.sessionId, id: item.requestId });
          return;
        }
        if (event.type === "ack") return;
        // تأكيد أو رفض رسالة ننتظرها: الرفض ينعرض في مربع الكتابة جنب النص، مو في المحادثة
        // بدء جلسة برسالة أولى له متتبّعه؛ باقي التأكيدات (ومنها المتأخرة) لمتتبّع الرسائل
        const startAck = (event.type === "prompt-ack" || event.type === "error") && !!event.clientId && starts.current.has(event.clientId);
        if (startAck ? starts.current.handle(event) : prompts.current.handle(event)) return;
        if (event.type === "error" && !event.sessionId) setLastError(event);
        // الحذف ما تم (خطأ أو طلب تأكيد): ترجع الجلسة للقائمة. وبعد الحذف ما عاد فيه شي ننتظره
        if ((event.type === "error" || event.type === "workspace-confirm" || event.type === "session-deleted") && event.sessionId) {
          const id = event.sessionId;
          // خطأ الحذف يظهر في الشريط العلوي (خطأ رسالة عادية يظهر في المحادثة بس)
          if (event.type === "error" && deletingRef.current[id]) setLastError(event);
          setDeleting((d) => (d[id] ? without(d, id) : d));
        }
        if (event.type === "dir-listing") return setDirListing(event);
        if (event.type === "acp-agents") {
          // قائمة المحرّكات المشتركة (ENGINES) تتحدّث قبل الحالة، فكل مكان يقرأها يشوف الوكلاء المضافين
          setCustomEngines(event.agents);
          return setAcpAgents({ agents: event.agents, ...(event.error ? { error: event.error } : {}), ...(event.savedId ? { savedId: event.savedId } : {}), at: Date.now() });
        }
        if (event.type === "engines-status") {
          setChecking(false);
          return setEngines({ statuses: event.statuses, checkedAt: event.checkedAt, git: event.git });
        }
        if (event.type === "folder-info") return setFolderInfo(event.info);
        if (event.type === "native-folder") return setNativeFolder({ path: event.path, ...(event.error ? { error: event.error } : {}), at: Date.now() });
        if (event.type === "toolkit-file") return setToolkitFile({ file: event.file, ...(event.content ? { content: event.content } : {}), ...(event.error ? { error: event.error } : {}) });
        if (event.type === "apps") return setApps(event.apps);
        if (event.type === "toolkit-saved") return setToolkitSaved({ at: Date.now(), ...(event.file ? { file: event.file } : {}), ...(event.error ? { error: event.error } : {}) });
        if (event.type === "toolkit") return setToolkit({ items: event.items, ...(event.dir !== undefined ? { dir: event.dir } : {}) });
        if (event.type === "trust-list") return setTrustList({ entries: event.entries, ...(event.error ? { error: event.error } : {}) });
        if (event.type === "workspace-changes") return setChanges((c) => ({ ...c, [event.sessionId]: { files: event.files, error: event.error, at: Date.now() } }));
        if (event.type === "move-result") {
          // تعديلات المجلد القديم ما تخص المكان الجديد
          if (event.ok) setChanges((c) => (c[event.sessionId] ? without(c, event.sessionId) : c));
          moveWaiters.current.get(event.sessionId)?.(event.ok ? null : (event.message ?? tx("ما انتقلت المحادثة.", "The chat wasn’t moved.")));
          return;
        }
        if (event.type === "commands") {
          setCommands((c) => ({ ...c, [event.sessionId]: event.commands }));
          const waiting = commandWaiters.current.get(event.sessionId);
          commandWaiters.current.delete(event.sessionId);
          for (const w of waiting ?? []) w({ commands: event.commands, ...(event.error ? { error: event.error } : {}) });
          return;
        }
        if (event.type === "session-report") {
          if (reportWaiter.current?.key === `${event.sessionId}:${event.kind}:${event.lang}`) reportWaiter.current.done(event);
          return;
        }
        if (event.type === "usage-report") return setUsage((u) => ({ ...u, [event.sessionId]: event }));
        if (event.type === "usage-page") return setUsagePage(event);
        if (event.type === "engine-stats") {
          if (event.days === 30) setMonthStats(event);
          return setEngineStats(event);
        }
        if (event.type === "judge") {
          return setJudging((m) => ({ ...m, [`${event.scope}:${event.taskId}`]: { running: event.running, ...(event.error ? { error: event.error } : {}) } }));
        }
        if (event.type === "audit-log") return setAuditLog(event);
        if (event.type === "clone-progress")
          return setClones((c) => {
            const prev = c[event.cloneId];
            // سطر بلا نسبة (تحذير مثلاً) يحدّث السطر ويخلي آخر نسبة ومرحلة
            const keep = prev?.state === "running" ? prev : { percent: null, phase: "" };
            return { ...c, [event.cloneId]: { state: "running", percent: event.percent ?? keep.percent, phase: event.phase || keep.phase, line: event.line } };
          });
        if (event.type === "clone-staged") return setClones((c) => ({ ...c, [event.cloneId]: { state: "staged", ...(event.error ? { error: event.error } : {}) } }));
        if (event.type === "clone-done") return setClones((c) => ({ ...c, [event.cloneId]: { state: "done", path: event.path } }));
        if (event.type === "clone-failed") return setClones((c) => ({ ...c, [event.cloneId]: { state: "failed", error: event.error, ...(event.cancelled ? { cancelled: true } : {}) } }));
        if (event.type === "claude-auth") return setClaudeAuth({ info: event.info, ...(event.error ? { error: event.error } : {}), at: Date.now() });
        if (event.type === "codex-auth") return setCodexAuth({ info: event.info, ...(event.error ? { error: event.error } : {}) });
        if (event.type === "opencode-key") return setOpenCodeKey({ saved: event.saved, ...(event.error ? { error: event.error } : {}) });
        if (event.type === "updates") return setUpdates(event.info);
        if (event.type === "preferences") return setPreferences(event.prefs);
        if (event.type === "claude-key-test") return setKeyTest({ result: event.result, message: event.message });
        if (event.type === "workspace-confirm") return setConfirm(event);
        if (event.type === "workspace-result") return setResult(event);
        if (event.type === "shell-undo-confirm") return setUndoConfirm(event);
        if (event.type === "rewind-confirm") return setRewindConfirm(event);
        if (event.type === "pr-comment-result") {
          const { type: _t, sessionId: _s, id, ...result } = event;
          return setPrComments((m) => ({ ...m, [id]: { ...result, at: Date.now() } }));
        }
        if (event.type === "pr-failures") return setPrFailures((m) => ({ ...m, [event.sessionId]: event.failures }));
        if (event.type === "checks-config") {
          const { type: _t, sessionId, ...config } = event;
          return setChecksConfig((c) => ({ ...c, [sessionId]: { ...config, at: Date.now() } }));
        }
        if (event.type === "pr-draft") {
          const { type: _t, ...draft } = event;
          return setPrDrafts((m) => ({ ...m, [event.sessionId]: { ...draft, at: Date.now() } }));
        }
        if (event.type === "pr-result") {
          const { type: _t, ...result } = event;
          return setPrResults((m) => ({ ...m, [event.sessionId]: { ...result, at: Date.now() } }));
        }
        if (event.type === "app-control") return emitAppControl(event.action);
        if (event.type === "reminder") {
          // تطبيق سطح المكتب عرضه إشعار ويندوز، والجوال يوصله من الخادم
          if (!event.native && !isRemoteMode()) showNotification(event.title, event.detail ?? tx("تذكير", "Reminder"), `seework-reminder-${event.id}`, openTasks, false);
          return;
        }
        if (event.type === "schedules") {
          return setSchedules((m) => ({ ...m, [event.scope]: { dir: event.dir, schedules: event.schedules, ...(event.error ? { error: event.error } : {}) } }));
        }
        if (event.type === "tasks") {
          // لوحة «عام» تمر عبر أي جلسة، فما تصير لوحة مشروعها
          if (event.scope !== GENERAL_BOARD) setTaskScopes((m) => (m[event.sessionId] === event.scope ? m : { ...m, [event.sessionId]: event.scope }));
          return setTasks((m) => ({ ...m, [event.scope]: { dir: event.dir, tasks: event.tasks, ...(event.error ? { error: event.error } : {}), at: Date.now() } }));
        }
        if (event.type === "memory") {
          setMemoryScopes((m) => (m[event.sessionId] === event.scope ? m : { ...m, [event.sessionId]: event.scope }));
          return setMemory((m) => ({ ...m, [event.scope]: { dir: event.dir, entries: event.entries, ...(event.error ? { error: event.error } : {}), at: Date.now() } }));
        }
        if (event.type === "models") return event.models.length ? setModelsByEngine((m) => ({ ...m, [event.engine]: event.models })) : undefined;
        if (event.type === "sync") {
          requested.current.clear();
          const { deleted } = settleDeletes(unconfirmedDeletes.current, event.sessionIds);
          unconfirmedDeletes.current = {};
          // نفس تشغيل الخادم: الجلسات المحمّلة تكمّل من آخر seq بدل ما ينطلب سجلها كامل. تشغيل جديد: كله من جديد
          const same = !!event.epoch && event.epoch === epochRef.current;
          epochRef.current = event.epoch ?? null;
          const alive = new Set(event.sessionIds);
          if (!same) seqs.current.clear();
          const resume = same ? seqs.current.resumeList((id) => !!loadedRef.current[id] && alive.has(id)) : [];
          dispatch({ type: "event", event });
          if (resume.length) dispatch({ type: "keep-loaded", ids: resume.map((r) => r.sessionId) });
          // resume حتى لو فاضي: الخادم يبدأ البث الحي لهالاتصال بعده
          sendIfOpen(ws, { type: "resume", sessions: resume });
          // الصندوق بعد resume: نفس الخادم ينعاد كل شي بنفس المعرّف، وتشغيل جديد ينرسل اللي ما انرسل أبداً
          outbox.flush(ws, same, (id) => alive.has(id));
          // انحذفت فعلاً قبل الانقطاع: تختفي بدون «ضاعت بإعادة تشغيل الخادم»
          for (const sessionId of deleted) dispatch({ type: "forget", sessionId });
          return;
        }
        dispatch({ type: "event", event });
      };
    };
    void connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      liveness.stop();
      devTools?.();
      window.removeEventListener("online", wake);
      window.removeEventListener("offline", offline);
      document.removeEventListener("visibilitychange", wake);
      wsRef.current?.close();
    };
  }, []);

  /** false = ما انرسل (الجلسة منقطعة أو الاتصال مو مفتوح) */
  const send = useCallback((cmd: ClientCommand): boolean => {
    // الجلسة المنقطعة ما عاد لها وجود في الخادم؛ لا نرسل لها شي
    if ("sessionId" in cmd && lostRef.current[cmd.sessionId]) return false;
    // قرار (موافقة، رفض، جواب): يمر بالصندوق حتى لو الاتصال مقطوع، وينعاد بنفس المعرّف لين يأكّده الخادم
    if (cmd.type === "approve" || cmd.type === "reject" || cmd.type === "answer") {
      if (outbox.hasDecision(cmd.sessionId, cmd.id)) return false;
      const clientMsgId = newMsgId();
      outbox.add(wsRef.current, { id: clientMsgId, sessionId: cmd.sessionId, kind: cmd.type, cmd: { ...cmd, clientMsgId }, requestId: cmd.id });
      if (cmd.type !== "answer") dispatch({ type: "approval-submitted", sessionId: cmd.sessionId, id: cmd.id });
      return true;
    }
    if (!sendIfOpen(wsRef.current, cmd)) return false;
    if (cmd.type === "start-session") setLastError(null);
    if (cmd.type === "check-engines") setChecking(true);
    if (cmd.type === "inspect-folder") setFolderInfo(null);
    if (cmd.type === "place-clone") setClones((c) => ({ ...c, [cmd.cloneId]: { state: "placing" } }));
    if (cmd.type === "clone-repo") setClones((c) => ({ ...c, [cmd.cloneId]: { state: "running", percent: null, phase: tx("يبدأ الاستنساخ", "Starting clone"), line: "" } }));
    if (cmd.type === "get-usage-page") setUsagePage((p) => (p ? { ...p, pending: true } : p));
    return true;
  }, []);
  // المايك يشتغل على جهاز المستخدم بس
  useEffect(() => voiceRecorder.connect(connected && !isRemoteMode() ? send : null), [connected, send]);

  /**
   * رسالة المستخدم: ينحل بعد ما يأكّد الخادم استلامها، ويُرفض برسالة عربية غير كذا (والنص يبقى في المربع).
   * ما نضيفها للمحادثة محلياً: الخادم يرجّعها كحدث user-text بعد ما يحفظها
   */
  const sendPrompt = useCallback((sessionId: string, text: string, attachments: Attachment[]): Promise<void> => {
    if (lostRef.current[sessionId]) return Promise.reject(new Error(tx(NOT_SENT_MESSAGE, NOT_SENT_MESSAGE_EN)));
    if (queueOffline({ type: "prompt", sessionId, text, attachments })) return Promise.resolve();
    return prompts.current.send(wsRef.current, { type: "prompt", sessionId, text, attachments }).then(() => undefined);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** رسالة وقت الشغل ومعها مرفقات: مثل sendPrompt، بس تنتظر دورها */
  const queuePrompt = useCallback((sessionId: string, text: string, attachments: Attachment[]): Promise<void> => {
    if (lostRef.current[sessionId]) return Promise.reject(new Error(tx(NOT_SENT_MESSAGE, NOT_SENT_MESSAGE_EN)));
    if (queueOffline({ type: "prompt", sessionId, text, attachments, later: true })) return Promise.resolve();
    return prompts.current.send(wsRef.current, { type: "prompt", sessionId, text, attachments, later: true }).then(() => undefined);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * يبدأ جلسة ويرسل لها أول رسالة بأمر واحد (start-session مع prompt). ينحل بمعرّف الجلسة بعد ما يأكّد الخادم إن الرسالة انرسلت،
   * ويُرفض برسالة الخطأ لو ما انرسل الأمر أو فشل البدء أو الإرسال أو انقطع الاتصال قبل التأكيد
   */
  const startWithPrompt = useCallback((cmd: Omit<Extract<ClientCommand, { type: "start-session" }>, "clientId"> & { prompt: { text: string } }): Promise<string | undefined> => {
    return starts.current.send(wsRef.current, cmd).then((ack) => ack.sessionId);
  }, []);

  /** الاتصال مقطوع: الرسالة تنحفظ في الصندوق («تنتظر الاتصال») والمربع ينمسح. false = الاتصال مفتوح، أرسلها عادي */
  const queueOffline = (prompt: Omit<Extract<ClientCommand, { type: "prompt" }>, "clientId">): boolean => {
    if (wsRef.current?.readyState === WebSocket.OPEN) return false;
    const id = newMsgId();
    outbox.add(null, { id, sessionId: prompt.sessionId, kind: "prompt", cmd: { ...prompt, clientId: id, clientMsgId: id }, text: prompt.text, ...(prompt.attachments?.length ? { attachments: prompt.attachments } : {}) });
    return true;
  };

  /** يشيل عنصر من الصندوق («تراجع» لقرار ما انرسل، أو «رجّعها للمربع»/«إخفاء» لعنصر فشل) */
  const dropOutbox = useCallback((id: string): OutboxItem | undefined => {
    const item = outbox.remove(id);
    if (item?.requestId && item.kind !== "answer") dispatch({ type: "approval-unsubmitted", sessionId: item.sessionId, id: item.requestId });
    return item;
  }, [outbox]);

  /** يطلب سجل الجلسة مرة واحدة لكل اتصال */
  const loadHistory = useCallback(
    (sessionId: string) => {
      if (lostRef.current[sessionId] || requested.current.has(sessionId)) return;
      requested.current.add(sessionId);
      send({ type: "load-history", sessionId });
    },
    [send],
  );

  /** يطلب تقرير المحادثة. الطلب الأحدث بس هو اللي ينتظر الرد */
  const fetchReport = useCallback(
    (sessionId: string, kind: ReportKind, lang: ReportLang): Promise<SessionReport> =>
      new Promise((resolve, reject) => {
        if (lostRef.current[sessionId] || !send({ type: "export-session", sessionId, kind, lang })) return reject(new Error(tx("غير متصل بالخادم.", "Not connected to the server.")));
        const mine = {
          key: `${sessionId}:${kind}:${lang}`,
          done: (r: SessionReport) => {
            clearTimeout(timer);
            if (reportWaiter.current === mine) reportWaiter.current = null;
            resolve(r);
          },
        };
        const timer = setTimeout(() => {
          if (reportWaiter.current === mine) reportWaiter.current = null;
          reject(new Error(tx("الخادم ما رد بالتقرير.", "The server didn't reply with the report.")));
        }, 30_000);
        reportWaiter.current = mine;
      }),
    [send],
  );

  /**
   * يطلب أوامر المحرّك لهذي الجلسة (يشغّل المحرّك لو ما اشتغل بعد)؛ ينحل بالقائمة، ويُرفض لو ما ردّ الخادم أو فشل المحرّك وما عندنا قائمة.
   */
  const fetchCommands = useCallback(
    (sessionId: string): Promise<EngineCommand[]> =>
      new Promise((resolve, reject) => {
        if (lostRef.current[sessionId] || !send({ type: "get-commands", sessionId })) return reject(new Error(tx("غير متصل بالخادم.", "Not connected to the server.")));
        const timer = setTimeout(() => {
          const list = commandWaiters.current.get(sessionId)?.filter((w) => w !== waiter);
          if (list?.length) commandWaiters.current.set(sessionId, list);
          else commandWaiters.current.delete(sessionId);
          reject(new Error(tx("الخادم ما رد بقائمة الأوامر.", "The server didn't reply with the command list.")));
        }, 40_000);
        const waiter = (r: { commands: EngineCommand[]; error?: string }) => {
          clearTimeout(timer);
          if (r.error && !r.commands.length) reject(new Error(r.error));
          else resolve(r.commands);
        };
        commandWaiters.current.set(sessionId, [...(commandWaiters.current.get(sessionId) ?? []), waiter]);
      }),
    [send],
  );

  /**
   * الجلسة المنقطعة تنشال من الواجهة فقط؛ غيرها يحذفها الخادم (الوكيل والنسخة والملفات).
   * تختفي من القائمة فوراً (deleting)، وترجع لو الخادم طلب تأكيداً أو فشل الحذف
   */
  const deleteSession = useCallback(
    (sessionId: string, confirmFiles?: number) => {
      if (lostRef.current[sessionId]) return dispatch({ type: "forget", sessionId });
      if (!send({ type: "delete-session", sessionId, ...(confirmFiles !== undefined ? { confirmFiles } : {}) }))
        return setLastError({ message: tx("غير متصل بالخادم؛ ما انحذفت الجلسة. جرّب بعد ما يرجع الاتصال.", "Not connected to the server; the session wasn't deleted. Try again once the connection is back.") });
      setDeleting((d) => ({ ...d, [sessionId]: true }));
    },
    [send],
  );

  /** ينقل محادثة لمشروع ثاني. يرجع null لو تم، وإلا سبب المنع. report = السبب يطلع في الشريط العلوي بعد */
  const moveSession = useCallback(
    (sessionId: string, dir: string, report?: boolean) =>
      new Promise<string | null>((resolve) => {
        const done = (error: string | null) => {
          moveWaiters.current.delete(sessionId);
          if (error && report) setLastError({ message: error });
          resolve(error);
        };
        if (moveWaiters.current.has(sessionId)) return resolve(null);
        moveWaiters.current.set(sessionId, done);
        if (!send({ type: "move-session", sessionId, dir })) done(tx("غير متصل بالخادم؛ ما انتقلت المحادثة. جرّب بعد ما يرجع الاتصال.", "Not connected to the server; the chat wasn’t moved. Try again when the connection is back."));
      }),
    [send],
  );

  return {
    ...state,
    connected,
    connection,
    retryNow: () => retryNowRef.current(),
    /** «ربط من جديد» (الجهاز البعيد): المفتاح يروح والصفحة ترجع لشاشة الربط */
    relink: () => void forgetDevice().finally(() => location.reload()),
    lastError,
    dirListing,
    engines,
    checking,
    folderInfo,
    nativeFolder,
    trustList,
    changes,
    confirm,
    clearConfirm: () => setConfirm(null),
    result,
    clearResult: () => setResult(null),
    undoConfirm,
    models,
    modelsByEngine,
    clearUndoConfirm: () => setUndoConfirm(null),
    rewindConfirm,
    clearRewindConfirm: () => setRewindConfirm(null),
    memory,
    memoryScopes,
    checksConfig,
    prFailures,
    toolkit,
    toolkitFile,
    toolkitSaved,
    apps,
    prComments,
    tasks,
    schedules,
    taskScopes,
    prDrafts,
    prResults,
    send,
    sendPrompt,
    startWithPrompt,
    outbox: outboxItems,
    dropOutbox,
    queuePrompt,
    loadHistory,
    deleteSession,
    moveSession,
    deleting,
    commands,
    fetchCommands,
    fetchReport,
    usage,
    usagePage,
    engineStats,
    monthStats,
    judging,
    auditLog,
    clones,
    claudeAuth,
    openCodeKey,
    codexAuth,
    acpAgents,
    keyTest,
    clearKeyTest: () => setKeyTest(null),
    updates,
    preferences,
  };
}
