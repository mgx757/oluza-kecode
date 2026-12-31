import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { emptyUsage, MAX_IMPORT_CHATS, type ClientCommand } from "@seework/shared";
import { IMPORT_ENGINES, readImportable } from "./chatImport.js";
import { locateRepo } from "./snapshot.js";
import { scope } from "./log.js";
import { scratchDir } from "./datadir.js";
import type { ServerCtx } from "./serverContext.js";
import type { SessionMeta } from "./store.js";

const log = scope("server");
type Ctx = Pick<ServerCtx, "sessions" | "store" | "restore" | "broadcast">;

/** معرّفات محادثات المحرّكات اللي عند SeeWork: ما تنستورد مرتين */
export const knownChats = (ctx: Pick<Ctx, "sessions">): Set<string> =>
  new Set([...ctx.sessions.values()].flatMap((s) => [s.importedFrom, s.engineSessionId, ...Object.values(s.otherEngines).map((o) => o?.engineSessionId)].filter((x): x is string => !!x)));

/** يحفظ المحادثات كجلسات عادية على مجلداتها (أو سريعة لو مجلدها مو موجود)، بوضع «جزئي». الأصل ما ينكتب فيه */
export async function importChats(ctx: Ctx, cmd: Extract<ClientCommand, { type: "import-chats" }>): Promise<{ done: { sessionId: string; title: string }[]; failed: number; error?: string }> {
  const list: unknown = cmd.chats;
  if (!Array.isArray(list) || !list.length || list.length > MAX_IMPORT_CHATS) throw new Error(`اختر من محادثة إلى ${MAX_IMPORT_CHATS}.`);
  const done: { sessionId: string; title: string }[] = [];
  let failed = 0;
  let error: string | undefined;
  for (const c of cmd.chats) {
    try {
      if (!IMPORT_ENGINES.includes(c?.engine)) throw new Error("يتم الاستيراد من Claude وCodex وOpenCode فقط.");
      if (knownChats(ctx).has(c.id)) throw new Error("المحادثة موجودة في SeeWork من قبل.");
      const chat = await readImportable(c.engine, c.id);
      const id = randomUUID();
      const events = chat.events(id);
      const base = { v: 1, id, engine: c.engine, createdAt: chat.createdAt, lastActivity: chat.lastActivity, usage: emptyUsage(), importedFrom: c.id, status: "idle" as const };
      let meta: SessionMeta;
      if (existsSync(chat.cwd)) {
        const git = !!(await locateRepo(chat.cwd).catch(() => null));
        // OpenCode يكمّل على محادثته الأصلية نفسها لو عطيناه معرّفها: نبدأ جديدة وسياق القديمة يوصل مع أول رسالة
        const resume = c.engine === "opencode" ? { handoffPending: { from: c.engine, to: c.engine, until: events.length, required: true as const } } : { engineSessionId: c.id };
        meta = { ...base, cwd: chat.cwd, ...resume, workspace: { mode: "direct", originalDir: chat.cwd, git } };
      } else {
        // مجلدها انتقل أو انحذف: محادثة سريعة، والمحرّك ياخذ سياقها مع أول رسالة (مثل نقل محادثة لمشروع ثاني)
        const dir = path.join(scratchDir(), id.slice(0, 8));
        mkdirSync(dir, { recursive: true });
        meta = { ...base, cwd: dir, workspace: { mode: "direct", originalDir: dir, git: false, scratch: true }, handoffPending: { from: c.engine, to: c.engine, until: events.length, required: true as const }, movedAt: events.length };
      }
      const w = ctx.store.writer(id);
      for (const e of events) w.append(e.event, e.ts);
      w.writeMeta(meta);
      const s = ctx.restore(meta);
      if (!s) {
        ctx.store.remove(id);
        throw new Error("تعذّر فتح المحادثة بعد حفظها.");
      }
      ctx.broadcast({ type: "session", session: s.info() });
      done.push({ sessionId: id, title: chat.title });
    } catch (err) {
      failed++;
      error ??= (err as Error).message;
      log.warn("تعذّر استيراد محادثة", { err });
    }
  }
  log.info("استُوردت محادثات", { data: { done: done.length, failed } });
  return { done, failed, ...(error ? { error } : {}) };
}
