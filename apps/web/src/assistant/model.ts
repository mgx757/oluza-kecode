import type { SessionInfo } from "@seework/shared";
import { isPendingApproval } from "../chatModel";
import { composerText as tx } from "../composerLocale";
import type { FeedItem } from "../feedState";
import type { Mood } from "./orb";

/** محادثة المساعد كما تعرضها نافذته الصغيرة: كلام وخطوات وقرارات. الباقي (تفكير، فروقات، فحوص) في المحادثة الكاملة */
export type BotRow =
  | { who: "me" | "bot" | "error"; key: string; text: string }
  | { who: "steps"; key: string; items: string[]; done: boolean }
  | { who: "ask"; key: string; item: Extract<FeedItem, { kind: "request" }> }
  /** سؤال أو تعديل ملف أو تفويض: قراره يحتاج المحادثة الكاملة */
  | { who: "full"; key: string; what: "question" | "edit" | "delegation" };

const APP_TOOLS: Record<string, () => string> = {
  seework_app: () => tx("يتحكم في التطبيق", "Working in the app"),
  add_tasks: () => tx("يضيف إلى المهام", "Adding to your tasks"),
  schedule_task: () => tx("يجدول مهمة", "Scheduling a task"),
  set_reminder: () => tx("يضبط تذكيرًا", "Setting a reminder"),
  list_projects: () => tx("يقرأ المشاريع", "Reading your projects"),
};
/** اسم الأداة يوصل بأكثر من شكل حسب المحرّك: mcp__seework__add_tasks وseework_add_tasks، أو MCP ومعه seework/add_tasks */
export function stepText(tool: string, detail: string): string {
  const name = tool === "MCP" ? detail : tool;
  const own = Object.keys(APP_TOOLS).find((k) => name === k || name.endsWith(`_${k}`) || name.endsWith(`/${k}`) || name.endsWith(`.${k}`));
  if (own) return APP_TOOLS[own]!();
  return detail ? `${tool}: ${detail}` : tool;
}

export function botRows(feed: readonly FeedItem[], running: boolean): BotRow[] {
  const rows: BotRow[] = [];
  const step = (key: string, text: string) => {
    const last = rows.at(-1);
    if (last?.who !== "steps") return void rows.push({ who: "steps", key, items: [text], done: true });
    // نفس الخطوة ورا بعضها سطر واحد
    if (last.items.at(-1) !== text) last.items.push(text);
  };
  for (const it of feed) {
    if (it.sub) continue;
    if (it.kind === "user") rows.push({ who: "me", key: it.key, text: it.text });
    else if (it.kind === "assistant" && it.text.trim()) rows.push({ who: "bot", key: it.key, text: it.text });
    else if (it.kind === "error") rows.push({ who: "error", key: it.key, text: it.text });
    else if (it.kind === "tool") step(it.key, stepText(it.tool, it.summary));
    else if (it.kind === "tasks-added") step(it.key, it.schedule ? tx(`جُدولت: ${it.schedule.title}`, `Scheduled: ${it.schedule.title}`) : tx(`أُضيفت: ${it.tasks.map((t) => t.title).join("، ")}`, `Added: ${it.tasks.map((t) => t.title).join(", ")}`));
    else if (it.kind === "request") {
      // الموافَق عليه تلقائياً خطوة عادية، واللي قرره المستخدم يبقى بطاقة بجوابه
      if (it.auto) step(it.key, stepText(it.request.tool, typeof it.request.input.command === "string" ? it.request.input.command : ""));
      else rows.push({ who: "ask", key: it.key, item: it });
    } else if (it.kind === "edit") {
      if (isPendingApproval(it)) rows.push({ who: "full", key: it.key, what: "edit" });
      else step(it.key, tx(`تعديل ${it.edit.filePath}`, `Edit ${it.edit.filePath}`));
    } else if (it.kind === "question" && it.state === "pending") rows.push({ who: "full", key: it.key, what: "question" });
    else if (it.kind === "delegation-request" && it.state === "pending" && !it.submitted) rows.push({ who: "full", key: it.key, what: "delegation" });
  }
  const last = rows.at(-1);
  if (running && last?.who === "steps") last.done = false;
  return rows;
}

const waiting = (it: FeedItem) => (it.kind === "edit" || it.kind === "request" || it.kind === "question" || it.kind === "delegation-request") && it.state === "pending" && !("submitted" in it && it.submitted);

/** دوره ما خلص: يشتغل أو واقف على قرار المستخدم */
export const working = (status: SessionInfo["status"] | undefined): boolean => status === "running" || status === "awaiting-approval" || status === "awaiting-answer";

/** حالة المساعد من محادثته؛ null = ما فيه شغل، والملامح بيده */
export function botMood(session: Pick<SessionInfo, "status" | "turnFailed"> | undefined, feed: readonly FeedItem[]): Mood | null {
  if (!session) return null;
  if (feed.some(waiting)) return "alert";
  const last = feed.filter((it) => !it.sub && it.kind !== "turn").at(-1);
  if (!working(session.status)) return session.turnFailed || last?.kind === "error" ? "error" : null;
  return last && (last.kind === "tool" || last.kind === "request" || last.kind === "edit") ? "work" : "think";
}

export const moodLabel = (m: Mood): string => ({
  idle: tx("جاهز", "Ready"),
  listen: tx("يستمع إليك", "Listening"),
  think: tx("يفكر", "Thinking"),
  work: tx("يعمل", "Working"),
  happy: tx("انتهى", "Done"),
  alert: tx("ينتظر قرارك", "Waiting for you"),
  error: tx("واجه مشكلة", "Hit a problem"),
  sleep: tx("نائم", "Asleep"),
})[m];

export const suggestions = (): { icon: "checklist" | "forum" | "history" | "notifications"; text: string }[] => [
  { icon: "checklist", text: tx("ما المهام المفتوحة عندي؟", "What tasks do I have open?") },
  { icon: "history", text: tx("اعرض آخر محادثاتي وحالتها", "Show my latest chats and their status") },
  { icon: "notifications", text: tx("ذكّرني بعد ساعة بأخذ استراحة", "Remind me in an hour to take a break") },
  { icon: "forum", text: tx("ماذا يمكنك أن تفعل في SeeWork؟", "What can you do in SeeWork?") },
];

/** مزحة قصيرة على الشاشة. الكلام ما يلمّح لمشكلة حقيقية ولا يطلب فعلاً */
export const jokes = (): string[] => [
  tx("ما زلت هنا. لم أتحرك. تقريبًا.", "Still here. Haven’t moved. Mostly."),
  tx("لو كانت لي يدان لأعددت لك قهوة.", "If I had hands, I’d make you coffee."),
  tx("عددت وحدات البكسل في شاشتك، ثم نسيت الرقم.", "I counted every pixel on your screen. Then I lost count."),
  tx("أتدرب على النظر إليك بذكاء. هل نجحت؟", "I’m practising my clever look. Is it working?"),
  tx("سؤال مهم: هل الفاصلة المنقوطة تشعر بالوحدة؟", "Serious question: do semicolons get lonely?"),
  tx("حاولت أن أروي نكتة عن UDP، لكن ربما لن تصلك.", "I know a UDP joke, but you might not get it."),
  tx("أنت تعمل، وأنا أطفو. فريق رائع.", "You work, I float. Great team."),
];

export type Prank = "line" | "peek" | "cross" | "chase";
/** وقت المزحة الجاية: من دقيقتين إلى خمس */
export const nextPrank = (random = Math.random()): number => (2 + random * 3) * 60_000;
/** ما يمزح والمستخدم يكتب، أو فيه نافذة مفتوحة، أو الصفحة مو قدامه */
export function mayPrank(doc: Pick<Document, "visibilityState" | "activeElement" | "querySelector">): boolean {
  if (doc.visibilityState !== "visible" || doc.querySelector('[role="dialog"], [role="alertdialog"]')) return false;
  const el = doc.activeElement as HTMLElement | null;
  return !el || !(el.matches("input, textarea, select") || el.isContentEditable);
}
