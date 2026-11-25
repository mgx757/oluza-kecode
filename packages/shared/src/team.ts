/**
 * «الفريق»: دردشة نصية بين الناس (ما فيها أي وكيل). الواجهة تتكلم مع الخادم المحلي فقط، والخادم يتكلم مع
 * مصدر البيانات عبر TeamBackend (تجريبي في الذاكرة الحين، وSupabase لاحقاً) بدون أي تغيير هنا أو في الواجهة.
 */

/** Crockford base32 بدون 0/1 (وبدون I وL وO وU أصلاً) */
export const TEAM_ID_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
export const TEAM_ID_PREFIX = "OS-";
/** عدد خانات المعرّف بعد OS- (بدون الشرطة) */
export const TEAM_ID_LENGTH = 8;
export const TEAM_ID_PATTERN = new RegExp(`^OS-[${TEAM_ID_ALPHABET}]{4}-[${TEAM_ID_ALPHABET}]{4}$`);
export const TEAM_BODY_MAX = 4_000;
export const TEAM_TITLE_MAX = 60;
export const TEAM_ROOM_MAX_MEMBERS = 50;
/** حدود الدقيقة: الرسائل، والطلبات والغرف (تمنع تخمين المعرّفات) */
export const TEAM_SEND_LIMIT_PER_MIN = 20;
export const TEAM_REQUEST_LIMIT_PER_MIN = 10;

export interface TeamProfile {
  /** OS-XXXX-XXXX */
  publicId: string;
  name: string;
  avatar?: string;
}

export type TeamRequestStatus = "pending" | "accepted" | "declined" | "blocked";

export interface TeamRequest {
  id: string;
  from: TeamProfile;
  to: TeamProfile;
  status: TeamRequestStatus;
  createdAt: number;
}

export interface TeamMessage {
  id: string;
  conversationId: string;
  /** publicId المرسل */
  senderId: string;
  /** نص عادي فقط: لا Markdown ولا HTML */
  body: string;
  /** معرّف الرسالة المردود عليها (في نفس المحادثة) */
  replyTo?: string;
  createdAt: number;
  /** من الخادم دائماً sent؛ sending وfailed في الواجهة فقط */
  status: "sending" | "sent" | "failed";
}

export interface TeamConversation {
  id: string;
  kind: "dm" | "room";
  title: string;
  members: TeamProfile[];
  unread: number;
  last?: TeamMessage;
}

/** الحالة العامة بدون رسائل (الرسائل صفحات لكل محادثة) */
export interface TeamSnapshot {
  me: TeamProfile;
  conversations: TeamConversation[];
  requests: TeamRequest[];
  /** بيانات تجريبية (للتنويه في رأس الصفحة) */
  demo: boolean;
}

/** صفحة رسائل (الأقدم أولاً)؛ before = الرسالة اللي طُلب ما قبلها (بدونها = أحدث صفحة)، more = فيه أقدم */
export interface TeamPage {
  conversationId: string;
  before?: string;
  messages: TeamMessage[];
  more: boolean;
}

export type TeamRespondAction = "accept" | "decline" | "block";

export type TeamCommand =
  /** بدون conversationId = الحالة العامة، ومعه = صفحة رسائل المحادثة */
  | { type: "team-state"; conversationId?: string; before?: string }
  /** clientId يربط الرد بالرسالة المحلية ويمنع التكرار عند إعادة المحاولة */
  | { type: "team-send"; conversationId: string; body: string; replyTo?: string; clientId: string }
  /** طلب إضافة بالمعرّف الكامل (مطابقة تامة فقط) */
  | { type: "team-request"; publicId: string; reqId: string }
  | { type: "team-respond"; requestId: string; action: TeamRespondAction; reqId: string }
  | { type: "team-read"; conversationId: string }
  | { type: "team-create-room"; title: string; members: string[]; reqId: string };

export type TeamEvent =
  | { type: "team-state"; state?: TeamSnapshot; page?: TeamPage }
  | { type: "team-message"; message: TeamMessage; clientId?: string }
  | { type: "team-request"; request: TeamRequest; reqId?: string }
  | { type: "team-conversation"; conversation: TeamConversation; reqId?: string }
  /** سبب رفض أمر (للطالب فقط) */
  | { type: "team-error"; command: TeamCommand["type"]; message: string; clientId?: string; reqId?: string; conversationId?: string };

export const isTeamId = (v: unknown): v is string => typeof v === "string" && TEAM_ID_PATTERN.test(v);

/** الخانات الصالحة من نص مكتوب أو ملصوق (مع OS- أو بدونها)، بحد 8 */
export function teamIdChars(raw: string): string {
  const s = raw.toUpperCase().replace(/^[^0-9A-Z]*OS[\s-]*/, "");
  return [...s].filter((c) => TEAM_ID_ALPHABET.includes(c)).slice(0, TEAM_ID_LENGTH).join("");
}

/**
 * نص آمن للعرض: بدون رموز تحكم (غير السطر الجديد والتاب) ولا رموز قلب الاتجاه اللي تخفي حقيقة الروابط والأسماء.
 * الرفض والطول يُفحصان بعده؛ الواجهة والخادم يستخدمونه نفسه.
 */
export const cleanTeamText = (s: string): string =>
  s
    .replace(/\r\n?/g, "\n")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, "")
    .trim();

/** نص الرسالة بعد التنظيف، أو سبب الرفض */
export function checkTeamBody(raw: unknown): { ok: true; body: string } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: "نص الرسالة غير صالح." };
  const body = cleanTeamText(raw);
  const len = [...body].length;
  if (!len) return { ok: false, error: "الرسالة فاضية." };
  if (len > TEAM_BODY_MAX) return { ok: false, error: `الرسالة أطول من ${TEAM_BODY_MAX} حرف.` };
  return { ok: true, body };
}
