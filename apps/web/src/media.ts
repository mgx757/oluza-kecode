import { STORED_MEDIA, fileType, isCodeFile, mediaType, type ClientCommand, type FileKind, type ServerEvent } from "@seework/shared";
import { interimReplies } from "./chatModel";
import { parseInline, parseMarkdown, type Inline, type MdBlock } from "./markdownModel";
import type { FeedItem } from "./useServer";

/* ===== أي صور وفيديوهات تخص الدور ===== */

export interface MediaRef {
  path: string;
  kind: FileKind;
  /** يتغيّر لو تغيّر الملف بعد ما انعرض (نفس المسار تولّد من جديد) */
  rev: string;
  /** مذكور في النص بس وما نعرف إنه موجود: لو ما انلقى ما يطلع شي */
  quiet?: true;
}

/**
 * مسار ملف على الجهاز من رابط في الرد، أو null. صورة على الإنترنت ترجع null وتبقى رابطاً: تحميلها لحالها
 * يخلي أي نص قرأه الوكيل يرسل بيانات من جهازك داخل عنوان الصورة
 */
export function localFile(href: string): string | null {
  let p = href.trim();
  if (/^[a-z][a-z0-9+.-]+:/i.test(p) && !/^file:/i.test(p)) return null;
  // «‎//host/x.png» رابط شبكة بدون بروتوكول
  if (/^[\\/]{2}/.test(p)) return null;
  p = p.replace(/[?#][^\\/]*$/, "");
  if (!/^file:/i.test(p)) {
    try { p = decodeURIComponent(p); } catch { /* ٪ من اسم الملف نفسه */ }
  }
  return fileType(p) ? p : null;
}

/** نفس الشي لصورة أو فيديو بس */
export function localMedia(href: string): string | null {
  const p = localFile(href);
  return p && mediaType(p) ? p : null;
}

/** صورة مكتوبة داخل الرد نفسه (data:)، بالأنواع اللي ما فيها سكربتات */
export const inlineImage = (href: string) => /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/.test(href);

const BARE = /(?:[A-Za-z]:)?[\p{L}\p{N}_.~@+\-\\/]*[\p{L}\p{N}_\-]\.(?:png|jpe?g|gif|webp|avif|bmp|svg|mp4|m4v|mov|webm|ogv|pdf|mp3|wav|m4a|ogg|flac|txt|md|csv|tsv|json|html?|xml|ya?ml|log|srt|vtt|ics|docx?|xlsx?|pptx?|od[tsp]|rtf|epub|psd|zip|rar|7z|tar|gz)(?![\p{L}\p{N}_\\/-]|\.\p{L})/giu;

export interface Mentions {
  /** صور ![]() تنعرض مكانها في الرد */
  embedded: string[];
  /** مسارات مذكورة: كود، رابط، أو اسم في الجملة */
  named: string[];
}

function scan(text: string): Mentions {
  const out: Mentions = { embedded: [], named: [] };
  const inline = (nodes: Inline[]) => {
    for (const n of nodes) {
      if (n.t === "a") {
        const p = localFile(n.href);
        if (p) (n.img && mediaType(p) ? out.embedded : out.named).push(p);
      } else if (n.t === "code") {
        const p = localFile(n.text);
        if (p && !/[<>|*?"]/.test(p)) out.named.push(p);
      } else if (n.t === "text") out.named.push(...(n.text.match(BARE) ?? []));
      else if ("kids" in n) inline(n.kids);
    }
  };
  const block = (b: MdBlock) => {
    if (b.t === "p" || b.t === "h") inline(parseInline(b.text));
    else if (b.t === "quote") b.blocks.forEach(block);
    else if (b.t === "list") b.items.forEach((it) => it.blocks.forEach(block));
    else if (b.t === "table") [b.head, ...b.rows].flat().forEach((c) => inline(parseInline(c)));
  };
  parseMarkdown(text).forEach(block);
  return out;
}

const scanned = new WeakMap<FeedItem, Mentions>();
/** الرد ما يتغيّر بعد ما يوصل، فينقرأ مرة وحدة مهما كبرت المحادثة */
export function mentionsOf(item: Extract<FeedItem, { kind: "assistant" }>): Mentions {
  let m = scanned.get(item);
  if (!m) scanned.set(item, (m = /\.\w{2,5}/.test(item.text) ? scan(item.text) : { embedded: [], named: [] }));
  return m;
}

/** نفس الملف بأي كتابة: نسبي أو كامل، وبأي شرطة */
function sameFileKey(p: string, cwd: string): string {
  const norm = (s: string) => s.replace(/^file:\/{2,3}/i, "").replace(/\\/g, "/").replace(/^\/([a-zA-Z])\//, "$1:/").replace(/^(?:\.\/)+/, "").toLowerCase();
  const base = `${norm(cwd).replace(/\/$/, "")}/`;
  const full = norm(p);
  return full.startsWith(base) ? full.slice(base.length) : full;
}

/** صور كل دور بمفتاح نهايته؛ open = الدور اللي لسا ما خلص */
export function turnMedia(feed: readonly FeedItem[], cwd: string): { turns: Map<string, MediaRef[]>; open: MediaRef[] } {
  const turns = new Map<string, MediaRef[]>();
  // كلام انطوى مع الخطوات: صورته ما عادت ظاهرة فيه، فتطلع تحت الرد
  const folded = interimReplies(feed);
  let found = new Map<string, MediaRef>();
  let embedded = new Set<string>();
  /** ملفات نصية تغيّرت في الدور: ما تطلع إلا لو الوكيل ذكرها في رده، عشان تعديل الكود ما يملا المحادثة */
  let written = new Map<string, MediaRef>();
  const add = (path: string, rev: string, from: "engine" | "changed" | "named") => {
    const type = fileType(path);
    if (!type) return;
    const id = sameFileKey(path, cwd);
    if (type.kind === "text") {
      if (from === "changed") written.set(id, { path, kind: type.kind, rev, quiet: true });
      const ready = from === "named" && written.get(id);
      if (ready) found.set(id, ready);
      return;
    }
    // ذكره في الرد بعد ما ولّده ما يغيّر شي؛ وتوليده مرة ثانية يحدّثه
    if (from === "named" && found.has(id)) return;
    found.set(id, { path, kind: type.kind, rev, ...(from === "engine" ? {} : { quiet: true as const }) });
  };
  const take = () => [...found].filter(([id]) => !embedded.has(id)).map(([, m]) => m);
  const reset = () => {
    found = new Map();
    embedded = new Set();
    written = new Map();
  };
  for (const it of feed) {
    if (it.kind === "user") { if (!it.steered) reset(); }
    else if (it.kind === "media") add(it.path, it.key, "engine");
    else if (it.kind === "edit" && it.state === "approved") {
      for (const f of [it.edit, ...(it.edit.more ?? [])]) if (f.tool !== "Delete") add(f.movePath ?? f.filePath, it.key, "changed");
    } else if (it.kind === "shell") {
      for (const f of it.files) if (f.status !== "deleted") add(f.path, it.key, "changed");
    } else if (it.kind === "assistant" && !it.sub) {
      const m = mentionsOf(it);
      for (const p of m.embedded) {
        if (folded.has(it.key)) add(p, it.key, "named");
        else embedded.add(sameFileKey(p, cwd));
      }
      for (const p of m.named) add(p, it.key, "named");
    } else if (it.kind === "turn") {
      const list = take();
      if (list.length) turns.set(it.key, list);
      reset();
    }
  }
  return { turns, open: take() };
}

/**
 * إصدار الصور المكتوبة داخل كل رد: آخر خطوة قبله. نفس المسار لو تولّد من جديد بعدها ينقرأ من جديد،
 * والرد وهو ينكتب له نفس إصدار الرد لما يكتمل، فالصورة ما تتحمّل مرتين
 */
export function replyRevs(feed: readonly FeedItem[]): { of: Map<string, string>; live: string } {
  const of = new Map<string, string>();
  let live = "start";
  for (const it of feed) {
    if (it.kind === "assistant") of.set(it.key, live);
    else if (it.kind !== "thinking" && it.kind !== "turn") live = it.key;
  }
  return { of, live };
}

/** يحفظ ملفاً جاهزاً في مجلد التنزيلات */
export function saveFile(url: string, name: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
}

export const mediaName = (path: string) => (path.startsWith(STORED_MEDIA) ? "" : path.split(/[\\/]/).pop() ?? path);

/** «src/cart.ts» أو «src/cart.ts:42» داخل كود الرد: ملف نعرضه لو ضغطه المستخدم. اسم بدون امتداد كود يبقى نصاً */
export function codeFile(text: string): { path: string; line?: number } | null {
  const m = /^((?:[A-Za-z]:)?[\p{L}\p{N}_.~@+()[\]\-\\/]{1,300}?)(?::(\d{1,6})(?:[:-]\d{1,6})?)?$/u.exec(text.trim());
  if (!m || /^[\\/]{2}/.test(m[1]!) || !(isCodeFile(m[1]!) || fileType(m[1]!)?.kind === "text")) return null;
  return { path: m[1]!, ...(m[2] ? { line: Number(m[2]) } : {}) };
}

/* ===== التحميل ===== */

/** فيديو أكبر من كذا ينتظر ضغطة: ممكن يكون الجهاز جوالاً على بيانات */
export const AUTO_VIDEO_BYTES = 20 * 1024 * 1024;
/** غير الصور والفيديو: أكبر من كذا ينتظر ضغطة */
export const AUTO_FILE_BYTES = 4 * 1024 * 1024;
/** صور ما عادت ظاهرة تبقى جاهزة لحد هذا الحجم */
const IDLE_BYTES = 64 * 1024 * 1024;
const PARALLEL = 3;
const REPLY_MS = 20_000;

export type MediaState =
  | { state: "loading"; percent: number }
  /** فيديو أو ملف كبير ينتظر ضغطة */
  | { state: "held"; size: number }
  | { state: "ready"; url: string; size: number }
  | { state: "missing" | "failed" }
  | { state: "large"; size: number };

type Send = (cmd: ClientCommand) => boolean | void;

interface Entry {
  key: string;
  sessionId: string;
  path: string;
  now: MediaState;
  refs: number;
  parts: BlobPart[];
  got: number;
  fileRev?: string;
  restarts: number;
  /** المستخدم ضغط تشغيل */
  wanted: boolean;
  send: Send;
}

/** حلقة بدل Uint8Array.from: أسرع بكثير على جزء حجمه ميجا */
function decode(base64: string): Uint8Array<ArrayBuffer> {
  const text = atob(base64);
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

/** يطلب الملفات بأجزاء ويحوّلها لروابط blob. رد الخادم فيه المسار، فالملف الواحد له طلب واحد في نفس الوقت */
export class MediaStore {
  private entries = new Map<string, Entry>();
  private active = new Map<string, { entry: Entry; timer: ReturnType<typeof setTimeout> }>();
  private queue: Entry[] = [];
  private listeners = new Set<() => void>();

  constructor(private idleBytes = IDLE_BYTES) {}

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  get(key: string): MediaState | undefined {
    return this.entries.get(key)?.now;
  }
  static key = (sessionId: string, path: string, rev: string) => `${sessionId}|${rev}|${path}`;

  /** عنصر ظهر على الشاشة ويبي الملف. ترجع دالة لما يختفي */
  use(send: Send, sessionId: string, path: string, rev: string): () => void {
    const key = MediaStore.key(sessionId, path, rev);
    let e = this.entries.get(key);
    if (!e) {
      e = { key, sessionId, path, now: { state: "loading", percent: 0 }, refs: 0, parts: [], got: 0, restarts: 0, wanted: false, send };
      this.entries.set(key, e);
      this.enqueue(e);
    }
    e.refs++;
    e.send = send;
    const held = e;
    return () => {
      held.refs--;
      this.trim();
    };
  }

  /** ضغطة: يشغّل فيديو كبير، أو يعيد محاولة فشلت */
  want(key: string) {
    const e = this.entries.get(key);
    if (!e || (e.now.state !== "held" && e.now.state !== "failed")) return;
    e.wanted = true;
    if (e.now.state === "failed") this.restart(e);
    this.set(e, { state: "loading", percent: 0 });
    this.enqueue(e);
  }

  handle(event: ServerEvent): boolean {
    if (event.type !== "media-chunk") return false;
    const slot = `${event.sessionId}|${event.path}`;
    const job = this.active.get(slot);
    if (!job) return true;
    const { entry: e } = job;
    const c = event.chunk;
    if ("error" in c) this.finish(e, c.error === "large" ? { state: "large", size: c.size ?? 0 } : { state: "missing" });
    else if (c.offset !== e.got) return true;
    else if (e.fileRev && e.fileRev !== c.rev) {
      // الملف انكتب من جديد وهو ينقرأ
      if (++e.restarts > 3) this.finish(e, { state: "failed" });
      else {
        this.restart(e);
        this.ask(e);
      }
    } else {
      const bytes = decode(c.data);
      e.fileRev = c.rev;
      e.parts.push(bytes);
      e.got += bytes.length;
      if (e.got >= c.size) {
        const url = URL.createObjectURL(new Blob(e.parts, { type: c.mime }));
        e.parts = [];
        this.finish(e, { state: "ready", url, size: c.size });
      } else if (!bytes.length) this.finish(e, { state: "failed" });
      else if (!e.wanted && !c.mime.startsWith("image/") && c.size > (c.mime.startsWith("video/") ? AUTO_VIDEO_BYTES : AUTO_FILE_BYTES)) this.finish(e, { state: "held", size: c.size });
      else {
        this.set(e, { state: "loading", percent: Math.floor((e.got / c.size) * 100) });
        this.ask(e);
      }
    }
    return true;
  }

  private restart(e: Entry) {
    e.parts = [];
    e.got = 0;
    delete e.fileRev;
  }
  private set(e: Entry, now: MediaState) {
    e.now = now;
    for (const fn of this.listeners) fn();
  }
  private enqueue(e: Entry) {
    this.queue.push(e);
    this.pump();
  }
  private pump() {
    for (let i = 0; i < this.queue.length && this.active.size < PARALLEL; ) {
      const e = this.queue[i]!;
      if (this.active.has(`${e.sessionId}|${e.path}`)) i++;
      else {
        this.queue.splice(i, 1);
        this.ask(e);
      }
    }
  }
  private ask(e: Entry) {
    const slot = `${e.sessionId}|${e.path}`;
    const before = this.active.get(slot);
    if (before) clearTimeout(before.timer);
    // العنصر راح من الشاشة قبل ما يكتمل: ما نكمّل تحميله
    const gone = before && e.refs <= 0;
    this.active.set(slot, { entry: e, timer: setTimeout(() => this.finish(e, { state: "failed" }), REPLY_MS) });
    if (gone || e.send({ type: "read-media", sessionId: e.sessionId, path: e.path, offset: e.got }) === false) this.finish(e, { state: "failed" });
  }
  private finish(e: Entry, now: MediaState) {
    const slot = `${e.sessionId}|${e.path}`;
    clearTimeout(this.active.get(slot)?.timer);
    this.active.delete(slot);
    this.set(e, now);
    this.trim();
    this.pump();
  }
  /** يحرّر اللي ما عاد ظاهراً: الفاشل ينطلب من جديد لما يظهر، والجاهز يبقى لحد idleBytes (الأقدم يروح أول) */
  private trim() {
    let idle = 0;
    for (const e of [...this.entries.values()].reverse()) {
      if (e.refs > 0 || e.now.state === "loading") continue;
      if (e.now.state === "ready" && (idle += e.now.size) <= this.idleBytes) continue;
      if (e.now.state === "ready") URL.revokeObjectURL(e.now.url);
      this.entries.delete(e.key);
    }
  }
}

export const mediaStore = new MediaStore();
