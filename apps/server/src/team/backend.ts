import type { TeamConversation, TeamMessage, TeamPage, TeamProfile, TeamRequest, TeamRespondAction, TeamSnapshot } from "@seework/shared";

/** ما يصل من الطرف الثاني (أو من جهاز آخر لنفس الحساب) بدون أمر منا */
export type TeamBackendEvent =
  | { kind: "message"; message: TeamMessage }
  | { kind: "conversation"; conversation: TeamConversation }
  | { kind: "request"; request: TeamRequest };

/** رفض معروف السبب: رسالته تُعرض للمستخدم كما هي */
export class TeamError extends Error {}

/**
 * مصدر بيانات الفريق. المدخلات وصلت بعد التحقق من شكلها في TeamService، والمصدر يتحقق من الصلاحيات والوجود
 * (عضوية المحادثة، حالة الطلب…) ويرمي TeamError بسبب عربي.
 */
export interface TeamBackend {
  state(): Promise<TeamSnapshot>;
  /** أحدث صفحة، أو ما قبل before */
  history(conversationId: string, before?: string): Promise<TeamPage>;
  /** نفس clientId مرتين يرجّع نفس الرسالة (إعادة محاولة آمنة) */
  send(input: { conversationId: string; body: string; replyTo?: string; clientId: string }): Promise<{ message: TeamMessage; conversation: TeamConversation }>;
  /** مطابقة تامة للمعرّف؛ ما يكشف عن صاحبه إلا الاسم والصورة */
  request(publicId: string): Promise<TeamRequest>;
  /** القبول يرجّع المحادثة الخاصة الجديدة */
  respond(requestId: string, action: TeamRespondAction): Promise<{ request: TeamRequest; conversation?: TeamConversation }>;
  read(conversationId: string): Promise<TeamConversation>;
  createRoom(title: string, members: TeamProfile["publicId"][]): Promise<TeamConversation>;
  subscribe(fn: (e: TeamBackendEvent) => void): () => void;
  close(): void;
}
