import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { AUDIT_WHY, type AuditEntry, type AuditWhy, type Engine } from "@seework/shared";
import { userDataDir } from "./datadir.js";
import { clip, redactSecrets } from "./log.js";
import type { Session } from "./session.js";
import { sessionsDir } from "./store.js";

/**
 * سجل السماح التلقائي: سطر لكل أداة سمح لها SeeWork بدون ما يسأل المستخدم
 * (<مجلد البيانات>/audit.jsonl). مستقل عن سجلات الجلسات، فحذف المحادثة ما يشيل أثرها.
 * ما يشمل اللي المحرّك يسويه بدون ما يطلب من SeeWork (مثل قراءة الملفات).
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 90;
const MAX_WHAT = 600;
/** أكبر من كذا: ننظّف القديم؛ ولو كله جديد نبقي آخر MAX_ENTRIES */
const PRUNE_BYTES = 2 * 1024 * 1024;
const MAX_ENTRIES = 50_000;
export const AUDIT_PAGE = 100;
const MAX_LIMIT = 2000;

const auditFile = () => path.join(userDataDir(), "audit.jsonl");

function readAll(): AuditEntry[] {
  let text: string;
  try {
    text = readFileSync(auditFile(), "utf8");
  } catch {
    return [];
  }
  return text.split("\n").flatMap((line) => {
    try {
      const e = JSON.parse(line) as AuditEntry;
      return typeof e?.at === "number" && typeof e.engine === "string" && typeof e.tool === "string" && typeof e.what === "string" && AUDIT_WHY.includes(e.why) ? [e] : [];
    } catch {
      return []; // سطر فاضي أو انقطع وسط الكتابة
    }
  });
}

/** عند بدء الخادم */
export function pruneAudit(now = Date.now()) {
  try {
    if (statSync(auditFile()).size < PRUNE_BYTES) return;
    const keep = readAll().filter((e) => e.at >= now - KEEP_DAYS * DAY_MS).slice(-MAX_ENTRIES);
    const tmp = `${auditFile()}.tmp`;
    writeFileSync(tmp, keep.map((e) => `${JSON.stringify(e)}\n`).join(""));
    renameSync(tmp, auditFile());
  } catch {
    // ما فيه ملف بعد، أو تعذّر التنظيف: نعيده في التشغيل الجاي
  }
}

/** وش سوّت الأداة، بنص يفهمه المستخدم: الأمر، أو الملفات، أو المدخلات */
export function describeUse(input: Record<string, unknown>, files?: readonly string[]): string {
  if (files?.length) return files.join("\n");
  if (typeof input.command === "string" && input.command) return input.command;
  if (Array.isArray(input.steps)) return [input.url, ...input.steps].map(String).join("\n");
  for (const k of ["file_path", "notebook_path", "path", "url"]) if (typeof input[k] === "string" && input[k]) return input[k] as string;
  return Object.keys(input).length ? JSON.stringify(input) : "";
}

export function recordAudit(s: Session, e: { tool: string; what: string; why: AuditWhy; engine?: Engine; sub?: boolean }) {
  // جلسة بدون تخزين (أو بمجلد غير مجلد البيانات) ما تدخل السجل
  if (s.store?.dir !== sessionsDir()) return;
  const entry: AuditEntry = {
    at: Date.now(), engine: e.engine ?? s.engine, tool: e.tool, what: clip(redactSecrets(e.what), MAX_WHAT), why: e.why, sessionId: s.id,
    ...(s.memory.dir ? { dir: s.memory.dir } : {}),
    ...(e.sub ? { sub: true as const } : {}),
  };
  try {
    mkdirSync(userDataDir(), { recursive: true });
    appendFileSync(auditFile(), `${JSON.stringify(entry)}\n`);
  } catch (err) {
    s.log.warn("تعذّر الحفظ في سجل السماح التلقائي", { err });
  }
}

/** الأحدث أول؛ total = كل اللي يطابق البحث */
export function auditLog(query: unknown, limit: unknown, now = Date.now()): { entries: AuditEntry[]; total: number; query: string } {
  const q = typeof query === "string" ? query.trim().slice(0, 200) : "";
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = readAll().filter((e) => {
    if (e.at < now - KEEP_DAYS * DAY_MS) return false;
    const text = `${e.engine} ${e.tool} ${e.what} ${e.dir ?? ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  const n = typeof limit === "number" && Number.isInteger(limit) ? Math.min(MAX_LIMIT, Math.max(1, limit)) : AUDIT_PAGE;
  return { entries: hits.slice(-n).reverse(), total: hits.length, query: q };
}
