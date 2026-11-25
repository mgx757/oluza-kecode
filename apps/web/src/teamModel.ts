import type { TeamConversation, TeamEvent, TeamMessage, TeamProfile, TeamRequest, TeamSnapshot } from "@seework/shared";
import { sameDay } from "./chatsModel";

/** رسالة كتبتها وما تأكّدت من الخادم بعد (أو فشلت) */
export interface Outgoing {
  clientId: string;
  conversationId: string;
  body: string;
  replyTo?: string;
  createdAt: number;
  status: "sending" | "failed";
  error?: string;
}

export interface TeamState {
  snapshot: TeamSnapshot | null;
  messages: Record<string, TeamMessage[]>;
  /** فيه رسائل أقدم ما انجابت */
  more: Record<string, boolean>;
  /** وصلت أحدث صفحة في هذا الاتصال */
  loaded: Record<string, true>;
  loadError: Record<string, string>;
  outbox: Outgoing[];
}

export const emptyTeam = (): TeamState => ({ snapshot: null, messages: {}, more: {}, loaded: {}, loadError: {}, outbox: [] });

const byTime = (a: TeamMessage, b: TeamMessage) => a.createdAt - b.createdAt;
function merge(a: TeamMessage[], b: TeamMessage[]): TeamMessage[] {
  const m = new Map(a.map((x) => [x.id, x]));
  for (const x of b) m.set(x.id, x);
  return [...m.values()].sort(byTime);
}

export function applyTeam(s: TeamState, e: TeamEvent): TeamState {
  switch (e.type) {
    case "team-state": {
      // حالة جديدة = اتصال جديد: الرسائل تنجاب من جديد لما تنفتح محادثتها
      let next = e.state ? { ...s, snapshot: e.state, messages: {}, more: {}, loaded: {}, loadError: {} } : s;
      const p = e.page;
      if (p) {
        const { [p.conversationId]: _gone, ...loadError } = next.loadError;
        next = {
          ...next,
          messages: { ...next.messages, [p.conversationId]: merge(next.messages[p.conversationId] ?? [], p.messages) },
          more: { ...next.more, [p.conversationId]: p.more },
          loaded: { ...next.loaded, [p.conversationId]: true },
          loadError,
        };
      }
      return next;
    }
    case "team-message": {
      const id = e.message.conversationId;
      return { ...s, messages: { ...s.messages, [id]: merge(s.messages[id] ?? [], [e.message]) }, outbox: e.clientId ? s.outbox.filter((o) => o.clientId !== e.clientId) : s.outbox };
    }
    case "team-conversation": {
      if (!s.snapshot) return s;
      const rest = s.snapshot.conversations.filter((c) => c.id !== e.conversation.id);
      return { ...s, snapshot: { ...s.snapshot, conversations: [...rest, e.conversation] } };
    }
    case "team-request": {
      if (!s.snapshot) return s;
      const rest = s.snapshot.requests.filter((r) => r.id !== e.request.id);
      return { ...s, snapshot: { ...s.snapshot, requests: e.request.status === "pending" ? [...rest, e.request] : rest } };
    }
    case "team-error": {
      if (e.clientId) return failOutgoing(s, (o) => o.clientId === e.clientId, e.message);
      if (e.command === "team-state" && e.conversationId) return { ...s, loadError: { ...s.loadError, [e.conversationId]: e.message } };
      return s;
    }
  }
}

export function failOutgoing(s: TeamState, match: (o: Outgoing) => boolean, error: string): TeamState {
  return { ...s, outbox: s.outbox.map((o) => (o.status === "sending" && match(o) ? { ...o, status: "failed", error } : o)) };
}

export const incomingRequests = (s: TeamSnapshot): TeamRequest[] => s.requests.filter((r) => r.status === "pending" && r.to.publicId === s.me.publicId);
export const outgoingRequests = (s: TeamSnapshot): TeamRequest[] => s.requests.filter((r) => r.status === "pending" && r.from.publicId === s.me.publicId);

/** رقم القائمة: الرسائل غير المقروءة والطلبات الواردة */
export const teamUnread = (s: TeamSnapshot | null): number => (s ? s.conversations.reduce((n, c) => n + c.unread, 0) + incomingRequests(s).length : 0);

/** أصحاب المحادثات الخاصة (اللي تقدر تضيفهم لغرفة) */
export const contactsOf = (s: TeamSnapshot): TeamProfile[] => s.conversations.filter((c) => c.kind === "dm").flatMap((c) => c.members.filter((m) => m.publicId !== s.me.publicId));

export const sortConversations = (list: TeamConversation[]): TeamConversation[] => [...list].sort((a, b) => (b.last?.createdAt ?? Number.MAX_SAFE_INTEGER) - (a.last?.createdAt ?? Number.MAX_SAFE_INTEGER));

// ---------------------------------------------------------------- عرض الرسائل

/** رسائل نفس المرسل المتقاربة (5 دقائق) مجموعة وحدة */
const GROUP_MS = 5 * 60_000;

export interface MessageRow {
  key: string;
  message: TeamMessage;
  /** رسالة محلية ما تأكّدت */
  out?: Outgoing;
  /** بداية يوم جديد */
  newDay: boolean;
  /** بداية مجموعة (يظهر الاسم والوقت) */
  first: boolean;
}

export function messageRows(messages: TeamMessage[], outbox: Outgoing[], meId: string): MessageRow[] {
  const all: { key: string; message: TeamMessage; out?: Outgoing }[] = [
    ...messages.map((message) => ({ key: message.id, message })),
    ...outbox.map((out) => ({ key: out.clientId, out, message: { id: out.clientId, conversationId: out.conversationId, senderId: meId, body: out.body, ...(out.replyTo ? { replyTo: out.replyTo } : {}), createdAt: out.createdAt, status: out.status } satisfies TeamMessage })),
  ];
  return all.map((r, i) => {
    const prev = all[i - 1]?.message;
    const newDay = !prev || !sameDay(prev.createdAt, r.message.createdAt);
    return { ...r, newDay, first: newDay || prev!.senderId !== r.message.senderId || r.message.createdAt - prev!.createdAt > GROUP_MS };
  });
}

export type Token = { t: "text"; v: string } | { t: "url"; href: string; host: string; rest: string } | { t: "file"; v: string } | { t: "mention"; v: string; me: boolean };

const URL_OR_FILE = /(https?:\/\/[^\s<>"«»]+)|((?<![\w.@~/\\:-])(?:[A-Za-z]:[\\/])?(?:[\w.@~-]+[\\/])*[\w.@-]+\.[A-Za-z][A-Za-z0-9]{0,7}:\d+(?::\d+)?)(?![\w])/g;
/** مضيف ومنفذ (example.com:8080) مو ملف وسطر */
const HOST_PORT = /^[^\\/]+\.(?:com|net|org|io|dev|app|sa|local):\d+$/i;

/** الرابط كما يفسّره المتصفح فعلاً: النطاق الحقيقي بدون اسم مستخدم مضلّل (https://bank.com@evil.com) */
function parseUrl(raw: string): Extract<Token, { t: "url" }> | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.username = "";
    u.password = "";
    const rest = `${u.pathname}${u.search}${u.hash}`;
    return { t: "url", href: u.href, host: u.host, rest: rest === "/" ? "" : rest };
  } catch {
    return null;
  }
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** يقطّع نص الرسالة العادي إلى نص وروابط وملفات ومنشن (ما فيه Markdown ولا HTML) */
export function tokenize(body: string, members: TeamProfile[], meId: string): Token[] {
  const out: Token[] = [];
  const names = [...members].filter((m) => m.name).sort((a, b) => b.name.length - a.name.length);
  const mention = names.length ? new RegExp(`(?<![\\p{L}\\p{N}_])@(${names.map((m) => escapeRe(m.name)).join("|")})(?![\\p{L}\\p{N}_])`, "gu") : null;
  const text = (v: string) => {
    if (!v) return;
    let at = 0;
    if (mention)
      for (const m of v.matchAll(mention)) {
        if (m.index > at) out.push({ t: "text", v: v.slice(at, m.index) });
        out.push({ t: "mention", v: m[0], me: names.some((n) => n.publicId === meId && n.name === m[1]) });
        at = m.index + m[0].length;
      }
    if (at < v.length) out.push({ t: "text", v: v.slice(at) });
  };
  let at = 0;
  for (const m of body.matchAll(URL_OR_FILE)) {
    // علامات الترقيم آخر الرابط من الجملة، مو منه
    const raw = m[1] ? m[1].replace(/[.,;:!?،؛؟)\]}'*_]+$/, "") : m[2]!;
    const token: Token | null = m[1] ? parseUrl(raw) : HOST_PORT.test(raw) ? null : { t: "file", v: raw };
    if (!token) continue;
    text(body.slice(at, m.index));
    out.push(token);
    at = m.index + raw.length;
  }
  text(body.slice(at));
  return out;
}

// ---------------------------------------------------------------- تحذير الأسرار

const SECRETS: { re: RegExp; label: string }[] = [
  { re: /-----BEGIN [A-Z0-9 ]*KEY/, label: "مفتاح خاص" },
  { re: /\bgh[pousr]_[A-Za-z0-9]{10,}|\bgithub_pat_\w{10,}/, label: "رمز GitHub" },
  { re: /\bAKIA[0-9A-Z]{12,}/, label: "مفتاح AWS" },
  { re: /\bsk-[A-Za-z0-9_-]{8,}/, label: "مفتاح API" },
  // أسطر .env: اسم حسّاس بأي قيمة، أو اسم كبير بقيمة طويلة
  { re: /^\s*(?:export\s+)?[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASS|PWD|CREDENTIAL|DSN|DATABASE_URL)[A-Z0-9_]*\s*=\s*\S+/im, label: "قيمة من ملف بيئة (KEY=…)" },
  { re: /^\s*(?:export\s+)?[A-Z][A-Z0-9_]{2,}\s*=\s*\S{12,}/m, label: "قيمة من ملف بيئة (KEY=…)" },
];

/** وصف السر المحتمل في النص، أو null */
export const secretIn = (text: string): string | null => SECRETS.find((s) => s.re.test(text))?.label ?? null;
