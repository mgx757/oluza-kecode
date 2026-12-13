/**
 * الوصول البعيد (3.3): أنواع الأوامر والأحداث، وجدول تصنيف إلزامي لكل أمر، ورمز التحقق عند الإقران، والحدود.
 * أي أمر جديد في ClientCommand بدون تصنيف هنا يكسر الـ typecheck، وأي نوع ما له تصنيف وقت التشغيل ممنوع من البعيد.
 */
import type { ClientCommand } from "./index.js";

/** المنفذ الافتراضي للمستمع البعيد (KECODE_REMOTE_PORT يغيّره). برا منافذ ويندوز المؤقتة (49152+) وبعيد عن 4317/4318 (OTLP) */
export const REMOTE_DEFAULT_PORT = 47317;

/** بادئة البروتوكول الفرعي اللي يحمل إثبات الجهاز: kecode.dev.<deviceId>.<challenge>.<signature> (كلها base64url) */
export const WS_DEVICE_PREFIX = "kecode.dev.";

/** مسارات HTTP على المستمع البعيد */
export const REMOTE_API = {
  pair: "/api/pair",
  challenge: "/api/challenge",
} as const;

/** مسار الـ WebSocket على المستمع البعيد */
export const REMOTE_WS_PATH = "/ws";

/** حدود الوصول البعيد (الاختبارات تصغّرها عبر خيارات الخادم) */
export const REMOTE_LIMITS = {
  /** حد رسالة WS الواحدة من جهاز بعيد */
  maxPayload: 4 * 1024 * 1024,
  /** مجموع المرفقات في الأمر الواحد بعد فك base64 */
  maxAttachmentBytes: 3 * 1024 * 1024,
  /** عدد المرفقات في الأمر الواحد */
  maxAttachments: 4,
  /** معدل الأوامر لكل جهاز (مشترك بين اتصالاته): رصيد يتعبّى بهالمعدل في الثانية */
  commandsPerSec: 20,
  /** أقصى دفعة */
  commandBurst: 40,
  /** تجاوز مستمر بهالمدة يقطع الاتصال */
  floodDisconnectMs: 10_000,
  /** الاتصالات المفتوحة لكل جهاز */
  maxConnectionsPerDevice: 4,
  /** challenges مفتوحة لكل عنوان */
  challengesPerIp: 8,
  /** challenges مفتوحة إجمالاً */
  challengesTotal: 256,
  /** صلاحية الـ challenge */
  challengeTtlMs: 60_000,
  /** صلاحية رمز الإقران */
  pairTtlMs: 120_000,
  /** محاولات إقران فاشلة قبل القفل (لكل الأجهزة) */
  pairFailMax: 5,
  /** محاولات فاشلة من عنوان واحد قبل قفله */
  pairFailPerIpMax: 3,
  /** نافذة عدّ المحاولات الفاشلة */
  pairFailWindowMs: 10 * 60_000,
  /** مدة القفل */
  pairLockMs: 15 * 60_000,
  /** مهلة انتظار قرار الكمبيوتر على طلب إقران */
  pairDecisionTtlMs: 5 * 60_000,
} as const;

export type RemoteLimits = { -readonly [K in keyof typeof REMOTE_LIMITS]: number };

/** أكواد إغلاق الـ WebSocket للأجهزة البعيدة */
export const REMOTE_CLOSE = {
  /** انسحبت صلاحية الجهاز: الواجهة تحذف مفتاحها وما تعيد الاتصال */
  revoked: 4403,
  /** انطفى الوصول البعيد */
  disabled: 4410,
  /** سيل أوامر فوق الحد */
  flood: 4429,
} as const;

/** رسالة رفض الأوامر المحلية بس (الواجهة تعرضها كما هي) */
export const LOCAL_ONLY_ERROR = "هذا يتغيّر من الكمبيوتر نفسه بس، مو من جهاز بعيد.";

// ── التصنيف ──

type CommandType = ClientCommand["type"];
type CommandOf<K extends CommandType> = ClientCommand & { type: K };

/**
 * remote = مسموح من جهاز بعيد. local-only = من الكمبيوتر نفسه بس.
 * conditional = الدالة تقرر لكل أمر؛ تستلم بيانات غير موثوقة (أي شكل)، فترجع true للقيم الآمنة المعروفة بس.
 */
export type CommandAccess<C> = "remote" | "local-only" | { conditional: (cmd: C) => boolean };

const isBool = (v: unknown): v is boolean => typeof v === "boolean";
/** وضع موافقة أقل من «الوصول الكامل» */
const safeMode = (v: unknown) => v === "ask" || v === "partial";

/**
 * جدول إلزامي: mapped type على كل أنواع الأوامر. نسيان أمر = خطأ typecheck، ومفتاح زايد = خطأ.
 * المبدأ: أي شي يغيّر الوضع الأمني الدائم (الثقة، الوصول الكامل، التفويض، المحرّكات وأوامرها، مفاتيح Claude،
 * أوامر تنحفظ وتشتغل لاحقاً، الطرفية، الوصول البعيد نفسه) = local-only. شغل الجلسات العادي = remote.
 */
export const COMMAND_ACCESS: { [K in CommandType]: CommandAccess<CommandOf<K>> } = {
  // الجلسات: بدون «الوصول الكامل» وبدون قرار ثقة (الثقة توافق على خوادم MCP وإعدادات المشروع = تنفيذ كود)
  "start-session": { conditional: (c) => (c.approvalMode === undefined || safeMode(c.approvalMode)) && c.trust === undefined },
  "list-trust": "remote",
  "set-trust": "local-only",
  "forget-trust": "local-only",
  "restart-engine": "remote",
  "switch-engine": "remote",
  // تخفيض وضع الموافقة مسموح، و«الوصول الكامل» من الكمبيوتر بس
  "set-approval-mode": { conditional: (c) => safeMode(c.mode) },
  "set-plan-mode": "remote",
  "execute-plan": "remote",
  "cancel-plan": "remote",
  "edit-plan": "remote",
  "set-model": "remote",
  "get-models": "remote",
  "get-effort-options": "remote",
  "set-effort": "remote",
  "get-commands": "remote",
  "get-usage-page": "remote",
  "clone-repo": "remote",
  "cancel-clone": "remote",
  "get-usage": "remote",
  "clear-session": "remote",
  // إعداد المشروع (ملفات تنسخ للنسخة، وفحص الدمج) يحدد وش يمر بدون مراجعة
  "set-project-config": "local-only",
  "install-packages": "remote",
  "stop-install": "remote",
  "get-checks": "remote",
  // أوامر تنحفظ وتشتغل لاحقاً (وتلقائياً مع auto)
  "set-checks": "local-only",
  "run-checks": "remote",
  "stop-checks": "remote",
  "review-changes": "remote",
  "cancel-review": "remote",
  // الخادم نفسه يرفض لو التفويض مطفّي؛ وتشغيله من الكمبيوتر بس (set-preference تحت)
  delegate: "remote",
  "cancel-delegation": "remote",
  "queue-add": "remote",
  "queue-update": "remote",
  "queue-remove": "remote",
  "queue-clear": "remote",
  "queue-resume": "remote",
  "prepare-pr": "remote",
  "create-pr": "remote",
  "get-tasks": "remote",
  "plan-to-tasks": "remote",
  "add-tasks": "remote",
  "update-task": "remote",
  "delete-task": "remote",
  "inspect-folder": "remote",
  "get-changes": "remote",
  "merge-workspace": "remote",
  "undo-shell": "remote",
  "rewind-files": "remote",
  "get-memory": "remote",
  "add-memory": "remote",
  "update-memory": "remote",
  "delete-memory": "remote",
  "save-summary": "remote",
  prompt: "remote",
  "list-dir": "remote",
  // نافذة أصلية تنفتح على شاشة الكمبيوتر
  "pick-folder-native": "local-only",
  approve: "remote",
  reject: "remote",
  answer: "remote",
  interrupt: "remote",
  "load-history": "remote",
  resume: "remote",
  "delete-session": "remote",
  // إدارة المحرّكات
  "check-engines": "local-only",
  "engine-setup": "local-only",
  "acp-agent-save": "local-only",
  "acp-agent-delete": "local-only",
  "get-updates": "remote",
  "check-updates": "remote",
  "skip-update": "local-only",
  "set-update-auto": "local-only",
  // التفويض يطفى من البعيد بس، ما يشتغل
  "set-preference": { conditional: (c) => (c.key === "handoff" && isBool(c.value)) || (c.key === "allowAgentDelegation" && c.value === false) || (c.key === "delegationTimeoutMin" && typeof c.value === "number") },
  // الطرفية = صدفة مباشرة على الكمبيوتر
  "terminal-open": "local-only",
  "terminal-input": "local-only",
  "terminal-resize": "local-only",
  "terminal-close": "local-only",
  "set-claude-auth": "local-only",
  "save-claude-key": "local-only",
  "delete-claude-key": "local-only",
  "test-claude-key": "local-only",
  "client-log": "remote",
  pong: "remote",
  // الوصول البعيد نفسه
  "remote-get": "local-only",
  "remote-enable": "local-only",
  "remote-disable": "local-only",
  "remote-pair-start": "local-only",
  "remote-pair-cancel": "local-only",
  "remote-pair-decide": "local-only",
  "remote-device-revoke": "local-only",
  "remote-device-rename": "local-only",
};

/**
 * هل يُنفَّذ هذا الأمر من جهاز بعيد؟ الممنوع هو الافتراضي: شكل غلط، أو نوع ما له تصنيف، أو local-only،
 * أو دالة conditional رجّعت غير true أو رمت = false.
 */
export function remoteAllowed(cmd: unknown): boolean {
  if (!cmd || typeof cmd !== "object") return false;
  const type = (cmd as { type?: unknown }).type;
  if (typeof type !== "string" || !Object.hasOwn(COMMAND_ACCESS, type)) return false;
  const access = COMMAND_ACCESS[type as CommandType] as CommandAccess<unknown>;
  if (access === "remote") return true;
  if (access === "local-only" || typeof access !== "object" || access === null || typeof access.conditional !== "function") return false;
  try {
    return access.conditional(cmd) === true;
  } catch {
    return false;
  }
}

// ── الأوامر والأحداث ──

/** أوامر إدارة الوصول البعيد (كلها local-only) */
export type RemoteCommand =
  /** الحالة الكاملة؛ الرد remote-status للطالب */
  | { type: "remote-get" }
  /** يفعّل الوصول البعيد (يجيب الشهادة ويفتح المستمع)؛ الرد remote-status يُبث للمحليين */
  | { type: "remote-enable" }
  /** يقفل المستمع ويقطع كل الاتصالات البعيدة فوراً */
  | { type: "remote-disable" }
  /** رمز إقران جديد (يلغي أي رمز أو طلب سابق)؛ الرد remote-pairing */
  | { type: "remote-pair-start" }
  | { type: "remote-pair-cancel" }
  /** قرار الكمبيوتر على طلب الإقران المعلّق */
  | { type: "remote-pair-decide"; requestId: string; approve: boolean }
  /** يسحب صلاحية الجهاز ويقطع اتصالاته فوراً */
  | { type: "remote-device-revoke"; deviceId: string }
  | { type: "remote-device-rename"; deviceId: string; name: string };

/** سبب عدم تشغيل الوصول البعيد */
export type RemoteProblem = "tailscale-missing" | "tailscale-stopped" | "https-disabled" | "cert-failed" | "no-web-build" | "port-busy" | "failed";

export interface RemoteDeviceInfo {
  id: string;
  name: string;
  /** نوع الجهاز والمتصفح كما وصل وقت الإقران (مثل Android · Chrome) */
  kind: string;
  createdAt: number;
  lastSeenAt?: number;
  lastAddress?: string;
  /** عدد اتصالاته المفتوحة الحين */
  online: number;
}

export interface RemoteStatus {
  enabled: boolean;
  /** off = مطفّي، starting = يجيب الشهادة ويفتح المنفذ، on = يسمع، error = مفعّل بس ما قدر يشتغل */
  state: "off" | "starting" | "on" | "error";
  port: number;
  /** الرابط للجوال (https://<اسم الجهاز في tailnet>:<المنفذ>) لما يكون شغّال */
  url?: string;
  problem?: RemoteProblem;
  message?: string;
  certExpiresAt?: number;
  devices: RemoteDeviceInfo[];
  /** مجموع الاتصالات البعيدة المفتوحة */
  connected: number;
}

/** طلب إقران ينتظر قرار الكمبيوتر */
export interface PairRequestInfo {
  id: string;
  kind: string;
  address: string;
  /** رمز التحقق (6 أرقام) المحسوب من المفتاح اللي وصل */
  code: string;
  at: number;
}

/** حالة الإقران للكمبيوتر */
export interface PairingInfo {
  /** الرابط الكامل للـ QR (السر في الـ fragment). غائب بعد ما ينحرق السر */
  url?: string;
  expiresAt?: number;
  request?: PairRequestInfo;
  /** race = محاولتين بنفس الرمز؛ locked = قفل بعد محاولات فاشلة؛ expired؛ approved؛ rejected */
  outcome?: "race" | "locked" | "expired" | "approved" | "rejected";
  lockedUntil?: number;
}

/** أحداث الوصول البعيد (تنرسل للاتصالات المحلية بس) */
export type RemoteEvent =
  | { type: "remote-status"; status: RemoteStatus; error?: string }
  | { type: "remote-pairing"; pairing: PairingInfo | null };

// ── التشفير المشترك (WebCrypto: نفس الكود في المتصفح وNode) ──

const enc = new TextEncoder();

/** base64url بدون حشو */
export function toBase64Url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(text: string): Uint8Array | null {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/**
 * رمز التحقق (6 أرقام) اللي يطلع على الشاشتين: SHA-256 للسر ومفتاح الجهاز العام (SPKI بـ base64url).
 * الجوال يحسبه من مفتاحه، والكمبيوتر من المفتاح اللي وصله: التطابق = المفتاح اللي بنوافق عليه هو مفتاح الجوال.
 */
export async function pairingCode(secret: string, spki: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(`kecode-pair-v1\n${secret}\n${spki}`)));
  const n = ((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3]) >>> 0;
  return String(n % 1_000_000).padStart(6, "0");
}

/** النص اللي يوقّعه الجهاز لكل اتصال: مربوط بالـ challenge والـ Host ومعرّف الجهاز */
export const authMessage = (challenge: string, host: string, deviceId: string) => `kecode-auth-v1\n${challenge}\n${host}\n${deviceId}`;

/** ترجمات رسائل الوصول البعيد (تنضاف لكتالوج toEnglish) */
export const REMOTE_CATALOG: readonly (readonly [string, string])[] = [
  [LOCAL_ONLY_ERROR, "This can only be changed on the computer itself, not from a remote device."],
];

/** أوامر الوصول البعيد (يتعالجون في وحدة remote بالخادم) */
export const isRemoteCommand = (c: ClientCommand): c is Extract<ClientCommand, RemoteCommand> => typeof c.type === "string" && c.type.startsWith("remote-");
