import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * محادثات OpenCode من قاعدته (opencode.db)، قراءة بس. إصداره 2 يحفظها في session_v2 وsession_message (وأجزاء الرد يا داخل
 * الرسالة أو في session_part)، وقبله في session وmessage وpart. الجديد فيه القديم بعد الترقية، فنقرا القديم لو ما فيه غيره.
 */
export interface OpenCodeChat {
  id: string;
  title: string;
  cwd: string;
  at: number;
  bytes: number;
}
export type OpenCodeLine = { ts: number } & ({ who: "user" | "agent"; text: string } | { tool: string; input: unknown });

type Row = Record<string, unknown>;
interface Db {
  prepare(sql: string): { all(...args: string[]): Row[] };
  close(): void;
}

export const OPENCODE_ID = /^ses_[A-Za-z0-9]{8,64}$/;
/** نسخ SeeWork ومحادثاته السريعة: محادثاتها منه هو */
const OURS = /[\\/](?:worktrees|chats)[\\/][0-9a-f]{8}(?:[\\/]|$)/i;

const dbFile = () => path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "opencode", "opencode.db");

/** يفتحها للقراءة، ويقفلها بعد. ما فيه قاعدة أو Node قديم بدون sqlite: قائمة فاضية */
function withDb<T>(empty: T, read: (db: Db, v2: boolean) => T): T {
  const file = dbFile();
  if (!existsSync(file)) return empty;
  let sqlite: { DatabaseSync: new (file: string, o: { readOnly: true }) => Db } | undefined;
  try {
    sqlite = (process as unknown as { getBuiltinModule?: (id: string) => never }).getBuiltinModule?.("node:sqlite");
  } catch {
    /* مو موجود */
  }
  if (!sqlite) return empty;
  const db = new sqlite.DatabaseSync(file, { readOnly: true });
  try {
    const tables = new Set(db.prepare("select name from sqlite_master where type = 'table'").all().map((r) => r.name));
    if (tables.has("session_v2") && tables.has("session_message")) return read(db, true);
    return tables.has("session") && tables.has("message") && tables.has("part") ? read(db, false) : empty;
  } finally {
    db.close();
  }
}

const json = (v: unknown): Row => {
  try {
    const j = JSON.parse(String(v)) as unknown;
    return j && typeof j === "object" ? (j as Row) : {};
  } catch {
    return {};
  }
};
const num = (v: unknown) => (typeof v === "number" ? v : 0);

/** المحادثات الأصلية (بدون الوكلاء الفرعيين والمؤرشفة ومحادثات SeeWork) */
export function openCodeChats(): OpenCodeChat[] {
  return withDb<OpenCodeChat[]>([], (db, v2) => {
    const [sessions, messages] = v2 ? ["session_v2", "session_message"] : ["session", "message"];
    return db
      .prepare(`select s.id, s.title, s.directory, s.time_updated, (select sum(length(m.data)) from ${messages} m where m.session_id = s.id) as bytes from ${sessions} s where s.parent_id is null and s.time_archived is null`)
      .all()
      .filter((r) => OPENCODE_ID.test(String(r.id)) && typeof r.directory === "string" && r.directory && !OURS.test(r.directory) && num(r.bytes) > 0)
      .map((r) => ({ id: String(r.id), title: typeof r.title === "string" && !/^New session - /.test(r.title) ? r.title : "", cwd: path.normalize(String(r.directory)), at: num(r.time_updated), bytes: num(r.bytes) }));
  });
}

/** كلام المحادثة وأدواتها بالترتيب، بدون التفكير والمخرجات. first = أول رسالة من المستخدم بس (للعنوان) */
export function openCodeLines(id: string, first = false): OpenCodeLine[] {
  if (!OPENCODE_ID.test(id)) return [];
  return withDb<OpenCodeLine[]>([], (db, v2) => {
    const out: OpenCodeLine[] = [];
    const block = (ts: number, b: Row) => {
      if (b.type === "text" && typeof b.text === "string" && !b.synthetic) out.push({ ts, who: "agent", text: b.text });
      else if (b.type === "tool") out.push({ ts, tool: String(b.name ?? b.tool ?? "tool"), input: (b.state as Row | undefined)?.input });
    };
    if (v2) {
      const rows = db.prepare(`select id, type, time_created, data from session_message where session_id = ? and type in ('user', 'assistant') order by seq${first ? " limit 1" : ""}`).all(id);
      const parts = new Map<unknown, Row[]>();
      if (!first) for (const p of db.prepare("select message_id, data from session_part where session_id = ? order by message_id, ordinal").all(id)) parts.set(p.message_id, [...(parts.get(p.message_id) ?? []), json(p.data)]);
      for (const r of rows) {
        const data = json(r.data);
        const ts = num(r.time_created);
        if (r.type === "user") out.push({ ts, who: "user", text: String(data.text ?? "") });
        else for (const b of Array.isArray(data.content) && data.content.length ? (data.content as Row[]) : (parts.get(r.id) ?? [])) block(ts, b);
      }
      return out;
    }
    const parts = new Map<unknown, Row[]>();
    for (const p of db.prepare("select message_id, data from part where session_id = ? order by message_id, id").all(id)) parts.set(p.message_id, [...(parts.get(p.message_id) ?? []), json(p.data)]);
    for (const r of db.prepare("select id, time_created, data from message where session_id = ? order by time_created, id").all(id)) {
      const ts = num(r.time_created);
      const mine = parts.get(r.id) ?? [];
      if (json(r.data).role === "user") {
        out.push({ ts, who: "user", text: mine.filter((p) => p.type === "text" && !p.synthetic).map((p) => String(p.text ?? "")).join("\n\n") });
        if (first) break;
      } else for (const p of mine) block(ts, p);
    }
    return out;
  });
}
