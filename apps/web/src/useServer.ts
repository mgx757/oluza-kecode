import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { applyGithubEvent, emptyGithub, type GithubState } from "./githubModel";
import { setClientLogSink, reportClientError } from "./clientLog";
import { COMMAND_BAR_DEFAULT_MODEL, type CommandBarEvent, ASK_TOOL, DEV_TOKEN_PATH, EDIT_TOOLS, FALLBACK_MODELS_BY_ENGINE, type EngineCommand, type ModelChoice, WS_PROTOCOL, WS_TOKEN_PREFIX, type AskQuestion, type ProjectSchedule, type BrainApplied, type BrainBudget, type BrainDoc, type BrainImport, type SettingValue, type Engine, type EngineUsage, type Attachment, type ChangedFile, type CheckCommand, type ClaudeAuthInfo, type ClaudeKeyTest, type ClientCommand, type ActivityFilter, type Overview, type SkillDetail, type SkillEntry, type SkillRoot, EngineStatus, type FolderInfo, type GitStatus, type OnboardingEvent, type ProjectEntry, type Task, type TaskList, PendingEdit, PendingTool, ServerEvent, SessionInfo } from "@seework/shared";
import { applyLive, applyPage, applySettings, emptyActivity, type ActivityRow, type ActivityState } from "./activityModel";
import { applyBellLive, applyBellPage, BELL_MAX } from "./notificationsModel";
import { terminalStore } from "./terminals";
import { fsStore } from "./fsStore";
import { useTeam } from "./useTeam";
import { projectKey } from "./sidebarModel";
import { NOT_SENT_MESSAGE, PromptTracker, sendIfOpen } from "./promptAck";

export interface EnginesInfo {
  statuses: EngineStatus[];
  checkedAt: number;
  git?: GitStatus;
}

/** آخر رد على get-changes لكل جلسة */
/** آخر رد brain من الخادم: العامة، ووثائق المشروع (path)، والمطبّق؛ error لرفض آخر حفظ */
export interface BrainState {
  path?: string;
  global: BrainDoc[];
  project: BrainDoc[];
  applied: BrainApplied[];
  budget?: BrainBudget;
  /** نص الحقن كما يشوفه الوكيل */
  injection?: string;
  /** عدد وثائق المشاريع اللي طُلبت */
  counts?: Record<string, number>;
  /** CLAUDE.md / AGENTS.md في جذر المشروع (للاستيراد) */
  imports?: BrainImport[];
  error?: string;
  at: number;
}

export interface ChangesInfo {
  files: ChangedFile[];
  error?: string;
  at: number;
}

export type WorkspaceConfirm = Extract<ServerEvent, { type: "workspace-confirm" }>;
export type PrResult = Extract<ServerEvent, { type: "pr-result" }>;
export type UndoConfirm = Extract<ServerEvent, { type: "shell-undo-confirm" }>;
/** رد /usage: اليوم والأسبوع (كل الجلسات) وحدود الخطة لو متوفرة */
export type UsageReport = Extract<ServerEvent, { type: "usage-report" }>;

export type DirListing = Extract<ServerEvent, { type: "dir-listing" }>;
export type NativeFolder = Extract<ServerEvent, { type: "native-folder" }>;

const WS_URL = (import.meta.env.VITE_SEEWORK_WS ?? import.meta.env.VITE_KECODE_WS) ?? "ws://127.0.0.1:4317";

/**
 * رمز الاتصال: في Electron تمرره العملية الرئيسية عبر preload (window.seework.token)،
 * وفي وضع التطوير نجيبه من middleware حق Vite. نجيبه من جديد مع كل محاولة اتصال
 * لأن إعادة تشغيل الخادم تغيّر الرمز.
 */
async function fetchToken(): Promise<string> {
  const injected = (window as { seework?: { token?: string } }).seework?.token;
  if (injected) return injected;
  const res = await fetch(DEV_TOKEN_PATH, { cache: "no-store" });
  if (!res.ok) throw new Error(`تعذّر جلب رمز الاتصال (${res.status})`);
  return ((await res.json()) as { token: string }).token;
}

export type FeedItem = (
  /** missing = الملف ما عاد موجوداً على القرص (تعرضه الواجهة "المرفق غير متوفر") */
  | { kind: "user"; key: string; text: string; files?: { name: string; missing?: boolean }[] }
  | { kind: "assistant"; key: string; text: string }
  | { kind: "tool"; key: string; tool: string; summary: string }
  /** auto = وافق عليه وضع «محمي» تلقائياً */
  /** done = انتهى تنفيذ التعديل الموافق عليه (حي فقط؛ السجل المحفوظ ما فيه) */
  | { kind: "edit"; key: string; edit: PendingEdit; state: Decision; auto?: true; done?: true }
  | { kind: "request"; key: string; request: PendingTool; state: Decision; auto?: true }
  /** سؤال من الوكيل (AskUserQuestion)؛ state = approved بعد الإجابة، وanswers = الجواب (نص السؤال ← الجواب) */
  | { kind: "question"; key: string; questions: AskQuestion[]; state: Decision; answers?: Record<string, string> }
  /** نتيجة لقطتي أمر shell (key = معرّف طلب الموافقة)؛ undo = نتيجة زر التراجع */
  | { kind: "shell"; key: string; command: string; note: Extract<ServerEvent, { type: "shell-changes" }>["note"]; files: ChangedFile[]; message?: string; undo?: { ok: boolean; message?: string } }
  /** نتيجة أمر shell: رمز الخروج (null = غير معروف) والمدة وآخر جزء من المخرجات */
  | { kind: "command"; key: string; tool: string; command: string; exitCode: number | null; failed?: boolean; durationMs: number; output: string; truncated?: boolean }
  /** نتيجة «تثبيت الحزم» (المخرجات مقطوعة) */
  | { kind: "install"; key: string; command: string; ok: boolean; code?: number; output: string; message?: string }
  /** models = النماذج اللي اشتغلت فعلاً في هذا الدور */
  | { kind: "turn"; key: string; costUsd?: number; models?: string[] }
  | { kind: "error"; key: string; text: string }
  | { kind: "notice"; key: string; text: string }
) & {
  /** وقت وصول العنصر للواجهة (الأحداث الحيّة فقط؛ السجل المحفوظ ما فيه أوقات) */
  at?: number;
};

/** cancelled = أُلغي الطلب من المحرّك أو بانتهاء الجلسة (لا أن المستخدم رفضه)؛ restart = أُلغي لأن الخادم أُعيد تشغيله */
export type Decision = "pending" | "approved" | "rejected" | "cancelled" | "restart";

export interface State {
  sessions: Record<string, SessionInfo>;
  feeds: Record<string, FeedItem[]>;
  /** جلسات ما رجعت من الخادم بعد إعادة تشغيله (ملفها انحذف أو تالف): نعرضها منقطعة ونعطّل الإرسال فيها */
  lost: Record<string, true>;
  /** جلسات وصل سجلها من الخادم (history)؛ غيرها نطلب سجلها لما تنفتح */
  loaded: Record<string, true>;
  /** وصلت قائمة الجلسات كاملة من الخادم (أول sync)؛ قبلها أي جلسة في الرابط ممكن تكون للحين ما وصلت */
  synced: boolean;
}

export const LOST_MESSAGE = "انقطعت الجلسة بسبب إعادة تشغيل الخادم";

export const emptyState = (): State => ({ sessions: {}, feeds: {}, lost: {}, loaded: {}, synced: false });

/** forget = إزالة جلسة منقطعة من الواجهة فقط (ما لها وجود في الخادم أصلاً) */
export type Action = { type: "event"; event: ServerEvent } | { type: "forget"; sessionId: string };

let seq = 0;
const key = () => `k${++seq}`;

/** بطاقة تنتظر قرار المستخدم (موافقة أو جواب) */
const isDecisionItem = (it: FeedItem): it is Extract<FeedItem, { kind: "edit" | "request" | "question" }> => it.kind === "edit" || it.kind === "request" || it.kind === "question";

function push(state: State, sessionId: string, item: FeedItem): State {
  return { ...state, feeds: { ...state.feeds, [sessionId]: [...(state.feeds[sessionId] ?? []), { ...item, at: Date.now() }] } };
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
  return { ...state, sessions: without(state.sessions, id), feeds: without(state.feeds, id), lost: without(state.lost, id), loaded: without(state.loaded, id) };
}

export function reducer(state: State, action: Action): State {
  if (action.type === "forget") return remove(state, action.sessionId);

  const e = action.event;
  switch (e.type) {
    case "session":
      if (state.lost[e.session.id]) return state;
      return { ...state, sessions: { ...state.sessions, [e.session.id]: e.session } };
    case "user-text":
      return push(state, e.sessionId, { kind: "user", key: key(), text: e.text, files: e.files?.map((f) => ({ name: f.name, ...(f.missing ? { missing: true } : {}) })) });
    case "notice":
      return push(state, e.sessionId, { kind: "notice", key: key(), text: e.text });
    case "history": {
      // نبني المحادثة من السجل المحفوظ بنفس المنطق، بدون لمس بيانات الجلسة (التكلفة الحالية تجي من حدث session)
      let replay = emptyState();
      for (const ev of e.events) replay = reducer(replay, { type: "event", event: ev });
      // السجل ما فيه أوقات: وقت الإعادة مو وقت الرسالة، فنشيله
      const replayed = (replay.feeds[e.sessionId] ?? []).map(({ at: _at, ...it }) => it as FeedItem);
      return { ...state, feeds: { ...state.feeds, [e.sessionId]: replayed }, loaded: { ...state.loaded, [e.sessionId]: true } };
    }
    case "session-deleted":
      return remove(state, e.sessionId);
    case "assistant-text":
      return push(state, e.sessionId, { kind: "assistant", key: key(), text: e.text });
    case "tool-use":
      // أدوات التعديل تظهر كبطاقة diff مستقلة، والسؤال كبطاقة سؤال، فلا نكررها
      if ((EDIT_TOOLS as readonly string[]).includes(e.tool) || e.tool === ASK_TOOL) return state;
      return push(state, e.sessionId, { kind: "tool", key: key(), tool: e.tool, summary: e.summary });
    case "edit-request":
      return push(state, e.sessionId, { kind: "edit", key: e.edit.id, edit: e.edit, state: "pending" });
    case "tool-request":
      return push(state, e.sessionId, { kind: "request", key: e.request.id, request: e.request, state: "pending" });
    case "question-request":
      return push(state, e.sessionId, { kind: "question", key: e.id, questions: e.questions, state: "pending" });
    case "shell-changes":
      // مفتاح مختلف عن بطاقة الطلب نفسها (نفس المعرّف)
      return push(state, e.sessionId, { kind: "shell", key: `shell-${e.id}`, command: e.command, note: e.note, files: e.files, ...(e.message ? { message: e.message } : {}) });
    case "shell-undone": {
      const feed = (state.feeds[e.sessionId] ?? []).map((it) => (it.kind === "shell" && it.key === `shell-${e.id}` ? { ...it, undo: { ok: e.ok, message: e.message } } : it));
      return { ...state, feeds: { ...state.feeds, [e.sessionId]: feed } };
    }
    case "command-result":
      return push(state, e.sessionId, { kind: "command", key: `cmd-${e.id}`, tool: e.tool, command: e.command, exitCode: e.exitCode, ...(e.failed ? { failed: true as const } : {}), durationMs: e.durationMs, output: e.output, ...(e.truncated ? { truncated: true as const } : {}) });
    case "install-result":
      return push(state, e.sessionId, { kind: "install", key: key(), command: e.command, ok: e.ok, ...(e.code !== undefined ? { code: e.code } : {}), output: e.output, ...(e.message ? { message: e.message } : {}) });
    case "approval-resolved": {
      const feed = (state.feeds[e.sessionId] ?? []).map((it) =>
        isDecisionItem(it) && it.key === e.id
          ? { ...it, state: (e.restart ? "restart" : e.cancelled ? "cancelled" : e.approved ? "approved" : "rejected") as Decision, ...(it.kind === "question" && e.answers ? { answers: e.answers } : {}), ...(e.auto && it.kind !== "question" ? { auto: true as const } : {}) }
          : it,
      );
      return { ...state, feeds: { ...state.feeds, [e.sessionId]: feed } };
    }
    case "edit-done": {
      const feed = (state.feeds[e.sessionId] ?? []).map((it) => (it.kind === "edit" && it.key === e.id ? { ...it, done: true as const } : it));
      return { ...state, feeds: { ...state.feeds, [e.sessionId]: feed } };
    }
    case "turn-done": {
      const s = state.sessions[e.sessionId];
      const next = s ? { ...state, sessions: { ...state.sessions, [e.sessionId]: { ...s, usage: e.usage } } } : state;
      return push(next, e.sessionId, { kind: "turn", key: key(), costUsd: e.turnCostUsd, ...(e.models?.length ? { models: e.models } : {}) });
    }
    case "error":
      return e.sessionId ? push(state, e.sessionId, { kind: "error", key: key(), text: e.message }) : state;
    case "sync": {
      // الجلسات التي تعرفها الواجهة وما رجعت من الخادم: الخادم أُعيد تشغيله وضاعت
      const alive = new Set(e.sessionIds);
      const gone = Object.keys(state.sessions).filter((id) => !alive.has(id) && !state.lost[id]);
      // اتصال جديد: ممكن فاتتنا أحداث وقت الانقطاع، فنعيد طلب سجل أي جلسة تنفتح
      if (!gone.length) return { ...state, loaded: {}, synced: true };
      let next: State = { ...state, loaded: {}, synced: true, lost: { ...state.lost }, sessions: { ...state.sessions }, feeds: { ...state.feeds } };
      for (const id of gone) {
        next.lost[id] = true;
        // نوقف مؤشر "يعمل…" ونقفل الموافقات المعلّقة (ما عاد في أحد ينتظر قرارها)
        next.sessions[id] = { ...state.sessions[id], status: "idle" };
        const feed = (state.feeds[id] ?? []).map((it) => (isDecisionItem(it) && it.state === "pending" ? { ...it, state: "cancelled" as Decision } : it));
        next.feeds[id] = [...feed, { kind: "error", key: key(), text: LOST_MESSAGE }];
      }
      return next;
    }
    case "dir-listing":
    case "native-folder":
    case "engines-status":
    case "folder-info":
    case "brain":
    case "activity-page":
    case "activity-event":
    case "activity-export":
    case "activity-settings":
    case "tasks":
    case "schedule":
    case "task-attention":
    case "plan":
    case "projects":
    case "onboarding":
    case "github-status":
    case "github-repos":
    case "github-clone":
    case "github-remote":
    case "github-browse":
    case "github-managed":
    case "github-link":
    case "workspace-changes":
    case "review":
    case "review-checks":
    case "review-patch":
    case "merge-plan":
    case "merge-result":
    case "workspace-confirm":
    case "pr-result":
    case "shell-undo-confirm":
    case "models":
    case "prompt-ack":
    case "commands":
    case "usage-report":
    case "claude-auth":
    case "claude-key-test":
    case "command-bar":
    case "command-bar-settings":
    case "overview":
    case "engine-usage":
    case "plan-usage":
    case "settings":
    case "diagnostics":
    case "skills":
    case "skill-detail":
    case "skill-folder":
    // الطرفيات خارج الـ reducer (terminalStore)
    case "terminal-opened":
    case "terminal-output":
    case "terminal-exit":
    case "terminal-error":
    // ملفات مساحة العمل خارج الـ reducer (fsStore)
    case "fs-list":
    case "fs-file":
    case "fs-saved":
    case "fs-status":
    // الفريق خارج الـ reducer (useTeam)
    case "team-state":
    case "team-message":
    case "team-request":
    case "team-conversation":
    case "team-error":
      return state;
  }
}

export function useServer() {
  const [state, dispatch] = useReducer(reducer, undefined, emptyState);
  const [connected, setConnected] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [dirListing, setDirListing] = useState<DirListing | null>(null);
  /** آخر رد على نافذة اختيار المجلد الأصلية */
  const [nativeFolder, setNativeFolder] = useState<NativeFolder | null>(null);
  const [engines, setEngines] = useState<EnginesInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [folderInfo, setFolderInfo] = useState<FolderInfo | null>(null);
  const [brain, setBrain] = useState<BrainState | null>(null);
  const [activity, setActivity] = useState<ActivityState>(emptyActivity);
  /** مصدر جرس التنبيهات: آخر 100 حدث من سجل النشاط + الأحداث الحية (مستقل عن مرشّحات صفحة النشاط) */
  const [bell, setBell] = useState<{ rows: ActivityRow[]; projects: Record<string, { name: string; dir: string }> }>({ rows: [], projects: {} });
  const reconnectRef = useRef<() => void>(() => {});
  /** المرشّحات الحالية للصفحة المفتوحة (للحدث الحي)؛ والصفحة تضيف الصفوف بدل استبدالها لما يكون الطلب «المزيد» */
  const activityFilterRef = useRef<ActivityFilter>({});
  const activityAppendRef = useRef(new Set<string>());
  /** تنزيل التصدير: reqId → اسم الملف؛ الرد ينزل ملفاً بدل ما يدخل الحالة */
  const [activityExport, setActivityExport] = useState<Extract<ServerEvent, { type: "activity-export" }> | null>(null);
  /** آخر مهام لكل مشروع (بمفتاح مسار المشروع)؛ error = سبب رفض آخر أمر مهام */
  const [tasks, setTasks] = useState<Record<string, TasksState>>({});
  /** جدول كل مشروع (بمفتاح المشروع)؛ null = ما فيه جدول */
  const [schedules, setSchedules] = useState<Record<string, ScheduleState>>({});
  /** آخر مهمة مجدولة وقفت على موافقة (n يزيد مع كل حدث عشان التنبيه ينفّذ مرة لكل حدث) */
  const [attention, setAttention] = useState<TaskAttention | null>(null);
  /** آخر حالة لكل طلب «إنشاء خطة» (بمعرّف الخطة) */
  const [plans, setPlans] = useState<Record<string, PlanEvent>>({});
  /** سجل المشاريع (يتحدّث حياً من الخادم) */
  const [projects, setProjects] = useState<ProjectEntry[]>([]);
  const [github, setGithub] = useState<GithubState>(emptyGithub);
  /** الإعداد الأول: آخر حالة من الخادم ووقت وصولها (الخطأ يخص آخر أمر أُرسل قبله) */
  const [onboarding, setOnboarding] = useState<{ ev: OnboardingEvent; at: number } | null>(null);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [changes, setChanges] = useState<Record<string, ChangesInfo>>({});
  /** آخر مراجعة لكل جلسة (at = وقت الوصول، للتحميل) */
  const [reviews, setReviews] = useState<Record<string, ReviewState>>({});
  /** فحوص كل مشروع (بمفتاحه) */
  const [reviewChecks, setReviewChecks] = useState<Record<string, ReviewChecksState>>({});
  /** لوحة الدمج لكل جلسة: آخر خطة، وآخر نتيجة أمر دمج، وآخر نتيجة PR (at = وقت الوصول) */
  const [merges, setMerges] = useState<Record<string, MergeUiState>>({});
  const [reviewPatch, setReviewPatch] = useState<(Extract<ServerEvent, { type: "review-patch" }> & { at: number }) | null>(null);
  /** جلسات طلبنا حذفها وننتظر الخادم: تختفي من القائمة فوراً وترجع لو فشل الحذف أو طلب تأكيداً */
  const [deleting, setDeleting] = useState<Record<string, true>>({});
  /** آخر طلب تأكيد ثاني من الخادم (حذف جلسة نسختها فيها تغييرات ما اندمجت) */
  const [confirm, setConfirm] = useState<WorkspaceConfirm | null>(null);
  /** تأكيد التراجع عن أمر shell (فيه الملفات اللي تغيّرت بعد الأمر) */
  const [undoConfirm, setUndoConfirm] = useState<UndoConfirm | null>(null);
  /** اسم مستخدم النظام (من رسالة sync الأولى) */
  const [username, setUsername] = useState<string | undefined>();
  /** مجلد الدردشات المنفصلة (من رسالة sync) */
  const [chatsDir, setChatsDir] = useState<string | undefined>();
  /** أوامر المحرّك وسكلزه لكل جلسة (تتجدد كل ما انفتحت القائمة، ويدفعها المحرّك لو تغيّرت) */
  const [commands, setCommands] = useState<Record<string, EngineCommand[]>>({});
  /** آخر تقرير /usage لكل جلسة */
  const [usage, setUsage] = useState<Record<string, UsageReport>>({});
  /** إعداد Claude من الخادم (بدون المفتاح نفسه)، وسبب رفض آخر أمر إعداد */
  const [claudeAuth, setClaudeAuth] = useState<{ info: ClaudeAuthInfo; error?: string; at: number } | null>(null);
  /** نتيجة آخر «اختبار المفتاح» */
  const [keyTest, setKeyTest] = useState<{ result: ClaudeKeyTest; message: string } | null>(null);
  /** نتائج شريط الأوامر بمعرّف الطلب، ونموذجه */
  const [commandBar, setCommandBar] = useState<Record<string, CommandBarEvent>>({});
  const [commandBarModel, setCommandBarModel] = useState<string>(COMMAND_BAR_DEFAULT_MODEL);
  /** النظرة العامة: آخر تجميع من الخادم (يتجدّد حياً بعد اشتراك الصفحة) */
  const [overview, setOverview] = useState<Overview | null>(null);
  const [engineUsage, setEngineUsage] = useState<EngineUsageState | null>(null);
  const [planUsage, setPlanUsage] = useState<PlanUsageState | null>(null);
  const [settings, setSettings] = useState<SettingsState | null>(null);
  const [diagnostics, setDiagnostics] = useState<{ content: string; at: number } | null>(null);
  /** المهارات (قراءة فقط): القائمة، والتفاصيل المطلوبة، ونتيجة آخر «فتح المجلد» */
  const [skills, setSkills] = useState<{ skills: SkillEntry[]; roots: SkillRoot[]; at: number } | null>(null);
  const [skillDetails, setSkillDetails] = useState<Record<string, SkillDetail>>({});
  const [skillFolder, setSkillFolder] = useState<{ id: string; ok: boolean; error?: string } | null>(null);
  /** طلبات brain-get من شريط الأوامر تنتظر ردها (بالترتيب) */
  const brainWaiters = useRef<{ path?: string; fn: (b: { global: BrainDoc[]; project: BrainDoc[] }) => void }[]>([]);
  /** طلبات get-commands اللي تنتظر ردها */
  const commandWaiters = useRef(new Map<string, ((r: { commands: EngineCommand[]; error?: string }) => void)[]>());
  /** قائمة نماذج كل محرّك منه؛ قبل ما تنعرف: القائمة الاحتياطية */
  const [modelsByEngine, setModelsByEngine] = useState<Record<Engine, ModelChoice[]>>(FALLBACK_MODELS_BY_ENGINE);
  const wsRef = useRef<WebSocket | null>(null);
  const team = useTeam(useCallback((cmd: ClientCommand) => sendIfOpen(wsRef.current, cmd), []));
  const teamRef = useRef(team);
  teamRef.current = team;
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

  useEffect(() => {
    let stopped = false;
    let retry: ReturnType<typeof setTimeout>;
    let tokenFailing = false;
    let connecting = false;
    const connect = async () => {
      if (connecting) return;
      connecting = true;
      try {
        await connectOnce();
      } finally {
        connecting = false;
      }
    };
    const connectOnce = async () => {
      let token: string;
      try {
        token = await fetchToken();
      } catch (err) {
        // الخادم يعيد التشغيل أو لسا ما كتب الرمز؛ نحاول مرة ثانية. نبلّغ عن أول فشل في كل سلسلة فقط
        if (!tokenFailing) reportClientError("fetch-token", err, { level: "warn" });
        tokenFailing = true;
        if (!stopped) retry = setTimeout(connect, 1500);
        return;
      }
      tokenFailing = false;
      if (stopped) return;
      // الرمز في Sec-WebSocket-Protocol مو في الرابط، لأن الروابط تنحفظ في السجلات
      const ws = new WebSocket(WS_URL, [WS_PROTOCOL, WS_TOKEN_PREFIX + token]);
      wsRef.current = ws;
      ws.onopen = () => {
        setConnected(true);
        ws.send(JSON.stringify({ type: "activity-get", reqId: `bell-${Date.now()}` } satisfies ClientCommand));
        ws.send(JSON.stringify({ type: "settings-get" } satisfies ClientCommand));
        ws.send(JSON.stringify({ type: "team-state" } satisfies ClientCommand));
        setClientLogSink((cmd) => ws.send(JSON.stringify(cmd)));
        fsStore.setSender((cmd) => sendIfOpen(ws, cmd));
      };
      ws.onclose = () => {
        setConnected(false);
        setClientLogSink(null);
        fsStore.setSender(null);
        fsStore.disconnected();
        prompts.current.disconnected();
        teamRef.current.disconnected();
        // حذف ما وصل تأكيده: الجلسة ترجع للقائمة الحين، والـ sync الجاي يحسم هل انحذفت فعلاً
        if (Object.keys(deletingRef.current).length) {
          unconfirmedDeletes.current = { ...unconfirmedDeletes.current, ...deletingRef.current };
          setDeleting({});
          setLastError(DELETE_UNCONFIRMED_MESSAGE);
        }
        if (!stopped) retry = setTimeout(connect, 1500);
      };
      ws.onmessage = (m) => {
        const event = JSON.parse(m.data) as ServerEvent;
        // أحداث الطرفية (والمخرجات كثيرة) تروح لمخزنها مباشرة بدون الـ reducer
        if (terminalStore.handle(event)) return;
        // ردود ملفات مساحة العمل: للطلب المعلّق بنفس reqId
        if (fsStore.handle(event)) return;
        if (teamRef.current.handle(event)) return;
        // تأكيد أو رفض رسالة ننتظرها: الرفض ينعرض في مربع الكتابة جنب النص، مو في المحادثة
        if (prompts.current.handle(event)) return;
        if (event.type === "error" && !event.sessionId) setLastError(event.message);
        // الحذف ما تم (خطأ أو طلب تأكيد): ترجع الجلسة للقائمة. وبعد الحذف ما عاد فيه شي ننتظره
        if ((event.type === "error" || event.type === "workspace-confirm" || event.type === "session-deleted") && event.sessionId) {
          const id = event.sessionId;
          // خطأ الحذف يظهر في الشريط العلوي (خطأ رسالة عادية يظهر في المحادثة بس)
          if (event.type === "error" && deletingRef.current[id]) setLastError(event.message);
          setDeleting((d) => (d[id] ? without(d, id) : d));
        }
        if (event.type === "dir-listing") return setDirListing(event);
        if (event.type === "native-folder") return setNativeFolder(event);
        if (event.type === "engines-status") {
          setChecking(false);
          return setEngines({ statuses: event.statuses, checkedAt: event.checkedAt, git: event.git });
        }
        if (event.type === "folder-info") return setFolderInfo(event.info);
        if (event.type === "activity-page" && event.reqId.startsWith("bell-")) {
          setBell((b) => applyBellPage(b, event, event.reqId.endsWith("-more")));
          // صفحة ثانية لتكتمل المئة
          if (event.next && !event.reqId.endsWith("-more") && event.events.length < BELL_MAX) ws.send(JSON.stringify({ type: "activity-get", reqId: `${event.reqId}-more`, cursor: event.next } satisfies ClientCommand));
          return;
        }
        if (event.type === "activity-page") return setActivity((a) => applyPage(a, event, activityAppendRef.current.delete(event.reqId)));
        if (event.type === "activity-event") {
          setBell((b) => applyBellLive(b, event.rec));
          return setActivity((a) => applyLive(a, event.rec, activityFilterRef.current));
        }
        if (event.type === "activity-settings") return setActivity((a) => applySettings(a, event));
        if (event.type === "activity-export") return setActivityExport(event);
        if (event.type === "command-bar") return setCommandBar((m) => ({ ...m, [event.reqId]: event }));
        if (event.type === "command-bar-settings") return setCommandBarModel(event.model);
        if (event.type === "overview") return setOverview(event.overview);
        if (event.type === "settings") return setSettings((prev) => ({ values: event.values, shells: event.shells, dataDir: event.dataDir, logsDir: event.logsDir, ...(event.fresh ? { fresh: true } : {}), ...(event.error ? { error: event.error, key: event.key } : {}), at: Date.now(), savedKeys: prev ? changedKeys(prev.values, event.values) : [] }));
        if (event.type === "diagnostics") return setDiagnostics({ content: event.content, at: Date.now() });
        if (event.type === "engine-usage") return setEngineUsage({ days: event.days, engines: event.engines, at: Date.now() });
        if (event.type === "plan-usage") return setPlanUsage({ plan: event.plan, ...(event.error ? { error: event.error } : {}), at: event.at });
        if (event.type === "skills") return setSkills({ skills: event.skills, roots: event.roots, at: event.at });
        if (event.type === "skill-detail") {
          const d = event.detail ?? { id: event.id, body: "", frontmatter: [], files: [], path: "", file: "", error: event.error ?? "تعذّر قراءة المهارة." };
          return setSkillDetails((m) => ({ ...m, [event.id]: d }));
        }
        if (event.type === "skill-folder") return setSkillFolder({ id: event.id, ok: event.ok, error: event.error });
        if (event.type === "brain") {
          // نفس المسار اللي طلبناه (العامة: بدون مسار)؛ ردود صفحة العقل لمشروع ثاني ما تخص الانتظار
          const i = brainWaiters.current.findIndex((w) => (w.path ?? "") === (event.path ?? ""));
          if (i >= 0) brainWaiters.current.splice(i, 1)[0].fn({ global: event.global, project: event.project });
        }
        if (event.type === "brain") return setBrain((prev) => ({ path: event.path, global: event.global, project: event.project, applied: event.applied, budget: event.budget, injection: event.injection, counts: event.counts ?? prev?.counts, imports: event.imports, error: event.error, at: Date.now() }));
        if (event.type === "onboarding") return setOnboarding({ ev: event, at: Date.now() });
        if (event.type === "github-status" || event.type === "github-repos" || event.type === "github-clone" || event.type === "github-remote" || event.type === "github-browse" || event.type === "github-managed" || event.type === "github-link") return setGithub((g) => applyGithubEvent(g, event));
        if (event.type === "projects") {
          setProjects(event.projects);
          return setProjectsError(event.error ?? null);
        }
        if (event.type === "tasks") return setTasks((t) => ({ ...t, [projectKey(event.path)]: { lists: event.lists, tasks: event.tasks, concurrency: event.concurrency, active: event.active, queued: event.queued, error: event.error, at: Date.now() } }));
        if (event.type === "schedule") return setSchedules((m) => ({ ...m, [projectKey(event.path)]: { schedule: event.schedule, error: event.error, at: Date.now() } }));
        if (event.type === "task-attention") return setAttention((a) => ({ path: event.path, taskId: event.taskId, title: event.title, sessionId: event.sessionId, n: (a?.n ?? 0) + 1 }));
        if (event.type === "plan") return setPlans((p) => ({ ...p, [event.planId]: event }));
        if (event.type === "workspace-changes") return setChanges((c) => ({ ...c, [event.sessionId]: { files: event.files, error: event.error, at: Date.now() } }));
        if (event.type === "review") return setReviews((r) => ({ ...r, [event.sessionId]: { ...event, at: Date.now() } }));
        if (event.type === "review-checks") return setReviewChecks((m) => ({ ...m, [projectKey(event.path)]: { checks: event.checks, error: event.error, at: Date.now() } }));
        if (event.type === "review-patch") return setReviewPatch({ ...event, at: Date.now() });
        if (event.type === "merge-plan") return setMerges((m) => ({ ...m, [event.sessionId]: { ...m[event.sessionId], plan: { ...event, at: Date.now() } } }));
        if (event.type === "merge-result") return setMerges((m) => ({ ...m, [event.sessionId]: { ...m[event.sessionId], result: { ...event, at: Date.now() } } }));
        if (event.type === "commands") {
          setCommands((c) => ({ ...c, [event.sessionId]: event.commands }));
          const waiting = commandWaiters.current.get(event.sessionId);
          commandWaiters.current.delete(event.sessionId);
          for (const w of waiting ?? []) w({ commands: event.commands, ...(event.error ? { error: event.error } : {}) });
          return;
        }
        if (event.type === "usage-report") return setUsage((u) => ({ ...u, [event.sessionId]: event }));
        if (event.type === "claude-auth") return setClaudeAuth({ info: event.info, ...(event.error ? { error: event.error } : {}), at: Date.now() });
        if (event.type === "claude-key-test") return setKeyTest({ result: event.result, message: event.message });
        if (event.type === "workspace-confirm") return setConfirm(event);
        if (event.type === "pr-result") {
          setMerges((m) => ({ ...m, [event.sessionId]: { ...m[event.sessionId], pr: { ...event, at: Date.now() } } }));
          return;
        }
        if (event.type === "shell-undo-confirm") return setUndoConfirm(event);
        if (event.type === "models") return event.models.length ? setModelsByEngine((m) => ({ ...m, [event.engine]: event.models })) : undefined;
        if (event.type === "sync") {
          requested.current.clear();
          if (event.username) setUsername(event.username);
          setChatsDir(event.chatsDir);
          const { deleted } = settleDeletes(unconfirmedDeletes.current, event.sessionIds);
          unconfirmedDeletes.current = {};
          dispatch({ type: "event", event });
          // انحذفت فعلاً قبل الانقطاع: تختفي بدون «ضاعت بإعادة تشغيل الخادم»
          for (const sessionId of deleted) dispatch({ type: "forget", sessionId });
          return;
        }
        dispatch({ type: "event", event });
      };
    };
    reconnectRef.current = () => {
      // «إعادة الاتصال»: نلغي مهلة الانتظار ونحاول فوراً (لو ما فيه اتصال مفتوح)
      if (wsRef.current?.readyState === WebSocket.OPEN) return;
      clearTimeout(retry);
      void connect();
    };
    void connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      wsRef.current?.close();
    };
  }, []);

  /** false = ما انرسل (الجلسة منقطعة أو الاتصال مو مفتوح) */
  const send = useCallback((cmd: ClientCommand): boolean => {
    // الجلسة المنقطعة ما عاد لها وجود في الخادم؛ لا نرسل لها شي
    if ("sessionId" in cmd && cmd.sessionId && lostRef.current[cmd.sessionId]) return false;
    if (!sendIfOpen(wsRef.current, cmd)) return false;
    if (cmd.type === "start-session") setLastError(null);
    if (cmd.type === "check-engines") setChecking(true);
    if (cmd.type === "inspect-folder") setFolderInfo(null);
    return true;
  }, []);

  /**
   * رسالة المستخدم: ينحل بعد ما يأكّد الخادم استلامها، ويُرفض برسالة عربية غير كذا (والنص يبقى في المربع).
   * ما نضيفها للمحادثة محلياً: الخادم يرجّعها كحدث user-text بعد ما يحفظها
   */
  const sendPrompt = useCallback((sessionId: string, text: string, attachments: Attachment[]): Promise<void> => {
    if (lostRef.current[sessionId]) return Promise.reject(new Error(NOT_SENT_MESSAGE));
    return prompts.current.send(wsRef.current, { type: "prompt", sessionId, text, attachments });
  }, []);

  /** يطلب سجل الجلسة مرة واحدة لكل اتصال */
  const loadHistory = useCallback(
    (sessionId: string) => {
      if (lostRef.current[sessionId] || requested.current.has(sessionId)) return;
      requested.current.add(sessionId);
      send({ type: "load-history", sessionId });
    },
    [send],
  );

  /**
   * يطلب أوامر المحرّك لهذي الجلسة (يشغّل المحرّك لو ما اشتغل بعد)؛ ينحل بالقائمة، ويُرفض لو ما ردّ الخادم أو فشل المحرّك وما عندنا قائمة.
   */
  const fetchCommands = useCallback(
    (sessionId: string): Promise<EngineCommand[]> =>
      new Promise((resolve, reject) => {
        if (lostRef.current[sessionId] || !send({ type: "get-commands", sessionId })) return reject(new Error("غير متصل بالخادم."));
        const timer = setTimeout(() => {
          const list = commandWaiters.current.get(sessionId)?.filter((w) => w !== waiter);
          if (list?.length) commandWaiters.current.set(sessionId, list);
          else commandWaiters.current.delete(sessionId);
          reject(new Error("الخادم ما رد بقائمة الأوامر."));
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

  /** وثائق العقل الحالية (لإضافة وثيقة من شريط الأوامر بدون ما نستبدل الموجود) */
  const fetchBrain = useCallback(
    (path?: string): Promise<{ global: BrainDoc[]; project: BrainDoc[] }> =>
      new Promise((resolve, reject) => {
        if (!send({ type: "brain-get", ...(path ? { path } : {}) })) return reject(new Error("غير متصل بالخادم."));
        const timer = setTimeout(() => {
          brainWaiters.current = brainWaiters.current.filter((w) => w !== waiter);
          reject(new Error("الخادم ما رد بوثائق العقل."));
        }, 15_000);
        const waiter = {
          ...(path ? { path } : {}),
          fn: (b: { global: BrainDoc[]; project: BrainDoc[] }) => {
            clearTimeout(timer);
            resolve(b);
          },
        };
        brainWaiters.current.push(waiter);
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
      if (!send({ type: "delete-session", sessionId, ...(confirmFiles !== undefined ? { confirmFiles } : {}) })) return setLastError("غير متصل بالخادم؛ ما انحذفت الجلسة. جرّب بعد ما يرجع الاتصال.");
      setDeleting((d) => ({ ...d, [sessionId]: true }));
    },
    [send],
  );

  return {
    ...state,
    connected,
    lastError,
    dirListing,
    nativeFolder,
    engines,
    checking,
    folderInfo,
    brain,
    activity,
    bell,
    reconnect: () => reconnectRef.current(),
    setActivity,
    activityFilterRef,
    activityAppendRef,
    activityExport,
    clearActivityExport: () => setActivityExport(null),
    tasks,
    schedules,
    attention,
    plans,
    projects,
    projectsError,
    github,
    onboarding,
    changes,
    reviews,
    reviewChecks,
    reviewPatch,
    merges,
    confirm,
    clearConfirm: () => setConfirm(null),
    undoConfirm,
    username,
    chatsDir,
    modelsByEngine,
    engineUsage,
    planUsage,
    settings,
    diagnostics,
    clearUndoConfirm: () => setUndoConfirm(null),
    send,
    sendPrompt,
    loadHistory,
    deleteSession,
    deleting,
    commands,
    fetchCommands,
    usage,
    claudeAuth,
    commandBar,
    commandBarModel,
    overview,
    skills,
    skillDetails,
    skillFolder,
    fetchBrain,
    keyTest,
    clearKeyTest: () => setKeyTest(null),
    team,
  };
}

/** الإعدادات من الخادم؛ savedKeys = المفاتيح اللي تغيّرت في آخر بث (لـ «تم الحفظ») */
export interface SettingsState {
  values: Record<string, SettingValue>;
  shells: string[];
  dataDir: string;
  logsDir: string;
  fresh?: boolean;
  error?: string;
  key?: string;
  at: number;
  savedKeys: string[];
}
const changedKeys = (a: Record<string, SettingValue>, b: Record<string, SettingValue>) => Object.keys(b).filter((k) => a[k] !== b[k]);

/** آخر رد plan-usage (خط استهلاك الاشتراك في الشريط العلوي)؛ plan = null لما ما تنطبق أو تعذّرت */
export type PlanUsageState = Omit<Extract<ServerEvent, { type: "plan-usage" }>, "type">;

/** آخر رد engine-usage (صفحة الوكلاء) */
export interface EngineUsageState {
  days: number;
  engines: Partial<Record<Engine, EngineUsage>>;
  at: number;
}

export interface MergeUiState {
  plan?: Extract<ServerEvent, { type: "merge-plan" }> & { at: number };
  result?: Extract<ServerEvent, { type: "merge-result" }> & { at: number };
  pr?: PrResult & { at: number };
}

export type ReviewState = Extract<ServerEvent, { type: "review" }> & { at: number };
export interface ReviewChecksState {
  checks: CheckCommand[];
  error?: string;
  at: number;
}

/** حالة طلب «إنشاء خطة» كما وصلت من الخادم */
export type PlanEvent = Extract<ServerEvent, { type: "plan" }>;

/** مهام مشروع من الخادم */
export interface ScheduleState {
  schedule: ProjectSchedule | null;
  /** سبب رفض آخر حفظ */
  error?: string;
  at: number;
}

/** مهمة مجدولة وقفت تنتظر موافقة */
export interface TaskAttention {
  path: string;
  taskId: string;
  title: string;
  sessionId: string;
  n: number;
}

export interface TasksState {
  lists: TaskList[];
  tasks: Task[];
  concurrency: number;
  /** على مستوى الخادم: المهام اللي تشغل مكاناً، واللي في الطابور (لمعاينة التشغيل) */
  active?: number;
  queued?: number;
  error?: string;
  at: number;
}
