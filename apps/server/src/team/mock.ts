import { randomUUID } from "node:crypto";
import type { TeamConversation, TeamMessage, TeamPage, TeamProfile, TeamRequest, TeamRespondAction, TeamSnapshot } from "@seework/shared";
import { TeamError, type TeamBackend, type TeamBackendEvent } from "./backend.js";

const PAGE = 40;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const ME: TeamProfile = { publicId: "OS-7K3P-Q9XM", name: "صالح" };
const NOURA: TeamProfile = { publicId: "OS-M4TN-8RWD", name: "نورة" };
const FAHAD: TeamProfile = { publicId: "OS-2HVC-6JYK", name: "فهد" };
const REEM: TeamProfile = { publicId: "OS-B9XQ-5ZGE", name: "ريم" };
/** في الدليل فقط: لتجربة «إضافة بالمعرّف» */
const YOUSEF: TeamProfile = { publicId: "OS-R6FD-3WNT", name: "يوسف" };

const REPLIES = [
  "تمام، أشوفها الحين وأرد عليك.",
  "وصلت. أجرّبها عندي وأعطيك خبر.",
  "إيه صحيح، خلّها كذا.",
  "ممكن توضّح أكثر؟ أي ملف تقصد؟",
  "حلو، ادمجها وأنا أراجع بعدك.",
  "عندي نفس المشكلة، أظن السبب في useServer.ts:512",
  "خلصت تقريباً، باقي آخر تعديل.",
];

type Conv = Omit<TeamConversation, "last"> & { messages: TeamMessage[] };

/** بيانات تجريبية في الذاكرة: ترجع لأصلها مع كل تشغيل للخادم */
export class MockTeamBackend implements TeamBackend {
  private readonly directory = new Map([ME, NOURA, FAHAD, REEM, YOUSEF].map((p) => [p.publicId, p]));
  private readonly convs = new Map<string, Conv>();
  private readonly requests = new Map<string, TeamRequest>();
  private readonly byClientId = new Map<string, TeamMessage>();
  private readonly listeners = new Set<(e: TeamBackendEvent) => void>();
  private readonly timers = new Set<NodeJS.Timeout>();
  private sentInDm = 0;

  constructor(now = Date.now()) {
    const seed = (id: string, kind: Conv["kind"], title: string, members: TeamProfile[], unread: number, lines: [from: TeamProfile, ago: number, body: string, replyTo?: number][]) =>
      this.convs.set(id, {
        id,
        kind,
        title,
        members,
        unread,
        messages: lines.map(([from, ago, body, replyTo], i) => ({ id: `${id}-${i}`, conversationId: id, senderId: from.publicId, body, ...(replyTo !== undefined ? { replyTo: `${id}-${replyTo}` } : {}), createdAt: now - ago, status: "sent" })),
      });
    seed("dm-noura", "dm", NOURA.name, [ME, NOURA], 2, [
      [NOURA, DAY + 5 * HOUR, "صباح الخير، رفعت فرع إصلاح الشريط الجانبي"],
      [ME, DAY + 5 * HOUR - 4 * MIN, "صباح النور، أراجعه بعد الظهر"],
      [NOURA, DAY + 5 * HOUR - 5 * MIN, "المشكلة كانت في apps/web/src/Parallel.tsx:141 الشريط ما ينطوي لما تنفتح لوحة الكود"],
      [ME, DAY + 2 * HOUR, "راجعته، ممتاز. بس غيّري اسم المتغيّر لشي أوضح", 2],
      [NOURA, DAY + 2 * HOUR - 6 * MIN, "تمام عدّلته ودمجت"],
      [NOURA, 50 * MIN, "صالح عدّلت App.tsx؟"],
      [NOURA, 49 * MIN, "عندي تعارض في نفس المكان، قبل ما أدمج أبغى أتأكد إنه تعديلك"],
    ]);
    seed("dm-fahad", "dm", FAHAD.name, [ME, FAHAD], 0, [
      [FAHAD, 2 * DAY, "جرّبت الخادم على لينكس؟"],
      [ME, 2 * DAY - 8 * MIN, "لسا، بجرّبه اليوم"],
      [FAHAD, 3 * HOUR, "typecheck يفشل عندي على الفرع الجديد: apps/server/src/server.ts:602"],
      [ME, 3 * HOUR - 3 * MIN, "اسحب آخر نسخة، صلّحته قبل شوي"],
      [FAHAD, 3 * HOUR - 9 * MIN, "اشتغل، شكراً"],
      [ME, 3 * HOUR - 10 * MIN, "التفاصيل هنا لو احتجتها https://github.com/websockets/ws/blob/master/doc/ws.md"],
    ]);
    seed("room-kecode", "room", "oluza-kecode", [ME, NOURA, FAHAD], 1, [
      [FAHAD, DAY + 6 * HOUR, "نقفل تغيير الاسم اليوم؟ باقي ملف README وأسماء متغيرات البيئة"],
      [NOURA, DAY + 6 * HOUR - 7 * MIN, "أنا أخلص README"],
      [ME, DAY + 6 * HOUR - 12 * MIN, "وأنا على المتغيرات. @فهد شيّك على سكربت التشغيل scripts/dev.mjs:24"],
      [FAHAD, DAY + 6 * HOUR - 15 * MIN, "أبشر", 2],
      [NOURA, 4 * HOUR, "خلصت README وانرفع"],
      [FAHAD, 35 * MIN, "@صالح السكربت تمام، ناقص بس مراجعتك قبل الدمج"],
    ]);
    const req: TeamRequest = { id: "req-reem", from: REEM, to: ME, status: "pending", createdAt: now - 2 * HOUR };
    this.requests.set(req.id, req);
  }

  async state(): Promise<TeamSnapshot> {
    return { me: ME, conversations: [...this.convs.values()].map(view), requests: [...this.requests.values()].filter((r) => r.status === "pending"), demo: true };
  }

  async history(conversationId: string, before?: string): Promise<TeamPage> {
    const { messages } = this.conv(conversationId);
    const end = before === undefined ? messages.length : messages.findIndex((m) => m.id === before);
    if (end < 0) throw new TeamError("الرسالة غير موجودة.");
    const start = Math.max(0, end - PAGE);
    return { conversationId, ...(before !== undefined ? { before } : {}), messages: messages.slice(start, end), more: start > 0 };
  }

  async send(input: { conversationId: string; body: string; replyTo?: string; clientId: string }) {
    const c = this.conv(input.conversationId);
    const key = `${c.id}:${input.clientId}`;
    const dup = this.byClientId.get(key);
    if (dup) return { message: dup, conversation: view(c) };
    if (input.replyTo !== undefined && !c.messages.some((m) => m.id === input.replyTo)) throw new TeamError("الرسالة المردود عليها غير موجودة.");
    const message = this.push(c, ME.publicId, input.body, input.replyTo);
    this.byClientId.set(key, message);
    if (c.kind === "dm") this.maybeReply(c, message);
    return { message, conversation: view(c) };
  }

  async request(publicId: string): Promise<TeamRequest> {
    if (publicId === ME.publicId) throw new TeamError("هذا معرّفك أنت.");
    const to = this.directory.get(publicId);
    if (!to) throw new TeamError("ما فيه أحد بهذا المعرّف. تأكد منه وجرّب مرة ثانية.");
    if (this.dmWith(publicId)) throw new TeamError(`${to.name} موجود في محادثاتك الخاصة.`);
    const mine = [...this.requests.values()].filter((r) => r.from.publicId === publicId || r.to.publicId === publicId);
    if (mine.some((r) => r.status === "blocked")) throw new TeamError("حظرت هذا المعرّف.");
    if (mine.some((r) => r.status === "pending" && r.from.publicId === publicId)) throw new TeamError(`${to.name} أرسل لك طلباً. اقبله من الطلبات.`);
    if (mine.some((r) => r.status === "pending")) throw new TeamError("أرسلت له طلباً من قبل، بانتظار رده.");
    const r: TeamRequest = { id: randomUUID(), from: ME, to, status: "pending", createdAt: Date.now() };
    this.requests.set(r.id, r);
    return r;
  }

  async respond(requestId: string, action: TeamRespondAction) {
    const r = this.requests.get(requestId);
    if (!r || r.to.publicId !== ME.publicId) throw new TeamError("الطلب غير موجود.");
    if (r.status !== "pending") throw new TeamError("رددت على هذا الطلب من قبل.");
    const request: TeamRequest = { ...r, status: action === "accept" ? "accepted" : action === "decline" ? "declined" : "blocked" };
    this.requests.set(r.id, request);
    if (action !== "accept") return { request };
    const c = this.dmWith(r.from.publicId) ?? this.add({ id: randomUUID(), kind: "dm", title: r.from.name, members: [ME, r.from], unread: 0, messages: [] });
    return { request, conversation: view(c) };
  }

  async read(conversationId: string): Promise<TeamConversation> {
    const c = this.conv(conversationId);
    c.unread = 0;
    return view(c);
  }

  async createRoom(title: string, members: string[]): Promise<TeamConversation> {
    const people = members.map((id) => {
      const p = this.dmWith(id) && this.directory.get(id);
      if (!p) throw new TeamError("الأعضاء لازم يكونون من محادثاتك الخاصة.");
      return p;
    });
    return view(this.add({ id: randomUUID(), kind: "room", title, members: [ME, ...people], unread: 0, messages: [] }));
  }

  subscribe(fn: (e: TeamBackendEvent) => void) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  close() {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.listeners.clear();
  }

  private conv(id: string): Conv {
    const c = this.convs.get(id);
    if (!c) throw new TeamError("المحادثة غير موجودة.");
    return c;
  }

  private dmWith(publicId: string): Conv | undefined {
    return [...this.convs.values()].find((c) => c.kind === "dm" && c.members.some((m) => m.publicId === publicId && publicId !== ME.publicId));
  }

  private add(c: Conv): Conv {
    this.convs.set(c.id, c);
    return c;
  }

  private push(c: Conv, senderId: string, body: string, replyTo?: string): TeamMessage {
    const m: TeamMessage = { id: randomUUID(), conversationId: c.id, senderId, body, ...(replyTo !== undefined ? { replyTo } : {}), createdAt: Date.now(), status: "sent" };
    c.messages.push(m);
    return m;
  }

  /** رد وهمي بعد 2–4 ثواني: على كل سؤال، وعلى رسالة من كل رسالتين غير ذلك */
  private maybeReply(c: Conv, mine: TeamMessage) {
    const n = this.sentInDm++;
    if (!/[؟?]/.test(mine.body) && n % 2) return;
    const other = c.members.find((m) => m.publicId !== ME.publicId)!;
    const t = setTimeout(
      () => {
        this.timers.delete(t);
        const message = this.push(c, other.publicId, REPLIES[n % REPLIES.length]!, n % 3 === 2 ? mine.id : undefined);
        c.unread++;
        for (const fn of this.listeners) {
          fn({ kind: "message", message });
          fn({ kind: "conversation", conversation: view(c) });
        }
      },
      2000 + Math.random() * 2000,
    );
    t.unref();
    this.timers.add(t);
  }
}

function view(c: Conv): TeamConversation {
  const last = c.messages[c.messages.length - 1];
  return { id: c.id, kind: c.kind, title: c.title, members: c.members, unread: c.unread, ...(last ? { last } : {}) };
}
