import { ASK_TOOL, type AgentPlanStep, type TaskSchedule, type MemoryProposalKind, EDIT_TOOLS, type AskQuestion, type ChangedFile, type Engine, type CheckRun, type ReviewScope, type DelegationMode, type DelegationSource, PendingEdit, PendingTool, ServerEvent, SessionInfo } from "@seework/shared";
import { composerText as tx } from "./composerLocale";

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
  | { kind: "memory-proposal"; key: string; id: string; memoryKind: MemoryProposalKind; text: string; reason?: string; general?: true; chat?: true; action?: "edit" | "delete"; before?: string; state: "pending" | "accepted" | "dismissed" }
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
export const DELETE_UNCONFIRMED_MESSAGE = "انقطع الاتصال قبل أن يؤكد الخادم حذف الجلسة، فأُعيدت إلى القائمة. إذا بقيت بعد عودة الاتصال، فاحذفها مرة أخرى.";

/**
 * بعد إعادة الاتصال (sync): الجلسات اللي طلبنا حذفها وما وصل تأكيدها. اللي غابت عن الخادم انحذفت فعلاً
 * (ننساها بدل ما تنعرض «ضاعت»)، واللي رجعت ما انحذفت وتبقى في القائمة.
 */
export function settleDeletes(unconfirmed: Record<string, true>, sessionIds: readonly string[]): { deleted: string[]; kept: string[] } {
  const alive = new Set(sessionIds);
  const ids = Object.keys(unconfirmed);
  return { deleted: ids.filter((id) => !alive.has(id)), kept: ids.filter((id) => alive.has(id)) };
}

export function without<T>(rec: Record<string, T>, id: string): Record<string, T> {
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
      return push(state, e.sessionId, { kind: "memory-proposal", key: `mem-${e.id}`, id: e.id, memoryKind: e.kind, text: e.text, ...(e.reason ? { reason: e.reason } : {}), ...(e.general ? { general: true as const } : {}), ...(e.chat ? { chat: true as const } : {}), ...(e.action ? { action: e.action } : {}), ...(e.before !== undefined ? { before: e.before } : {}), state: "pending" });
    case "memory-proposal-resolved": {
      const feed = (state.feeds[e.sessionId] ?? []).map((it) =>
        it.kind === "memory-proposal" && it.id === e.id ? { ...it, state: e.accepted ? ("accepted" as const) : ("dismissed" as const) } : it,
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
    case "instructions":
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
    case "automations":
    case "links":
    case "safety":
    case "arch-map":
    case "app-control":
    case "reminder":
    case "judge":
    case "team-plan":
    case "summary-run":
    case "task-queue":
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
    case "providers":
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
    case "run-errors":
    case "page-tests":
    case "page-test-draft":
    case "browser-state":
    case "browser-frame":
    case "browser-log":
    case "browser-compare":
    case "browser-element":
    case "browser-source":
    case "browser-visual":
    case "issues":
    case "git-overview":
    case "git-files":
    case "session-files":
    case "git-pulls":
    case "git-runs":
    case "git-deploys":
    case "fix-run":
    case "import-chats":
    case "terminal-opened":
    case "terminal-output":
    case "terminal-exit":
    case "terminal-error":
    // إعداد المحرّكات خارج الـ reducer (engineSetupStore)
    case "engine-setup-error":
    case "engine-setup-done":
    case "engine-login":
    // الإعادة بعد الانقطاع يتابعها الاتصال نفسه (serverClient)، مو الـ reducer
    case "resumed":
    case "resync":
    case "ping":
    case "ack":
      return state;
  }
}
