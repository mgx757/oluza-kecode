import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HistoryEvent, ServerEvent } from "@seework/shared";
import { Logger, setLogger } from "../src/log.js";
import { ReplayPool } from "../src/replay.js";
import { Session } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let projectDir: string;
const open: Session[] = [];

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-seq-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "seework-seq-proj-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: path.join(dataDir, "logs"), level: "debug", console: false }));
});
afterEach(async () => {
  for (const s of open.splice(0)) await s.close();
  setLogger(null);
  for (const d of [dataDir, projectDir]) rmSync(d, { recursive: true, force: true });
});

const store = () => new SessionStore(path.join(dataDir, "sessions"));
const note = (s: Session, text: string) => s.publish({ type: "notice", sessionId: s.id, text });
function make(opts: { store?: SessionStore; replay?: ReplayPool; restore?: ReturnType<SessionStore["listMeta"]>[number] } = {}) {
  const live: ServerEvent[] = [];
  const s = new Session(projectDir, (e) => live.push(e), "claude-code", new FakeAdapter(), opts);
  open.push(s);
  return { s, live };
}
const seqs = (events: readonly { seq?: number }[]) => events.map((e) => e.seq);

describe("seq لأحداث الجلسة", () => {
  it("كل حدث محفوظ له seq متزايد، ينبث معه وينحفظ معه، وlastSeq في الملف الوصفي والسجل", () => {
    const st = store();
    const { s, live } = make({ store: st });
    for (const t of ["a", "b", "c"]) note(s, t);
    const notices = live.filter((e): e is Extract<ServerEvent, { type: "notice" }> & { seq?: number } => e.type === "notice");
    expect(seqs(notices)).toEqual([1, 2, 3]);
    expect(seqs(st.readEvents(s.id))).toEqual([1, 2, 3]);
    expect(s.lastSeq).toBe(3);
    expect(st.listMeta().find((m) => m.id === s.id)?.lastSeq).toBe(3);
    // أحداث الحالة الحية (session) بدون seq
    expect(live.some((e) => e.type === "session" && "seq" in e)).toBe(false);
  });

  it("الخادم انطفى بعد كتابة السطر وقبل حفظ الملف الوصفي: lastSeq = الأكبر، وما يتكرر seq", () => {
    const st = store();
    const { s } = make({ store: st });
    for (const t of ["a", "b", "c"]) note(s, t);
    const id = s.id;
    const jsonl = path.join(dataDir, "sessions", `${id}.jsonl`);
    // سطران انكتبا والملف الوصفي بقى على 3
    appendFileSync(jsonl, JSON.stringify({ ts: Date.now(), type: "notice", text: "d", seq: 4 }) + "\n" + JSON.stringify({ ts: Date.now(), type: "notice", text: "e", seq: 5 }) + "\n");
    expect(st.listMeta().find((m) => m.id === id)?.lastSeq).toBe(3);
    expect(st.lastSeqOnDisk(id)).toBe(5);
    open.splice(0);
    const meta = st.listMeta().find((m) => m.id === id)!;
    const { s: back } = make({ store: st, restore: meta });
    expect(back.lastSeq).toBe(5);
    note(back, "f");
    expect(seqs(st.readEvents(id))).toEqual([1, 2, 3, 4, 5, 6]);
    expect(seqs(back.eventsSince(3)!)).toEqual([4, 5, 6]);
  });

  it("سطر أخير تالف في الذيل: lastSeq من السطر اللي قبله", () => {
    const st = store();
    const { s } = make({ store: st });
    for (const t of ["a", "b"]) note(s, t);
    appendFileSync(path.join(dataDir, "sessions", `${s.id}.jsonl`), '{"ts":1,"type":"notice","te');
    expect(st.lastSeqOnDisk(s.id)).toBe(2);
  });

  it("سجل قديم بدون seq: الأحداث تترقّم بترتيبها، والجلسة المستعادة تكمّل بعدها", () => {
    const st = store();
    const { s } = make({ store: st });
    note(s, "x");
    const id = s.id;
    open.splice(0);
    const jsonl = path.join(dataDir, "sessions", `${id}.jsonl`);
    writeFileSync(jsonl, ["a", "b", "c"].map((text) => JSON.stringify({ ts: 1, type: "notice", text })).join("\n") + "\n");
    const metaFile = path.join(dataDir, "sessions", `${id}.json`);
    const meta = JSON.parse(readFileSync(metaFile, "utf8")) as Record<string, unknown>;
    delete meta.lastSeq;
    writeFileSync(metaFile, JSON.stringify(meta));
    expect(seqs(st.readEvents(id))).toEqual([1, 2, 3]);
    const { s: back } = make({ store: st, restore: st.listMeta().find((m) => m.id === id)! });
    expect(back.lastSeq).toBe(3);
    note(back, "d");
    expect(seqs(st.readEvents(id))).toEqual([1, 2, 3, 4]);
  });

  it("eventsSince: من الذاكرة، ومن القرص لما ما تكفي الذاكرة، وnull لو فيه فجوة ما تنسد", () => {
    const st = store();
    const replay = new ReplayPool({ perSessionEvents: 3, perSessionBytes: 1e9, totalBytes: 1e9 });
    const { s } = make({ store: st, replay });
    for (let i = 1; i <= 8; i++) note(s, `n${i}`);
    expect(replay.size(s.id)).toBe(3);
    expect(seqs(s.eventsSince(6)!)).toEqual([7, 8]);
    expect(seqs(s.eventsSince(2)!)).toEqual([3, 4, 5, 6, 7, 8]);
    expect(s.eventsSince(8)).toEqual([]);
    // سطر في النص تلف: الفجوة ما تنسد من القرص
    const jsonl = path.join(dataDir, "sessions", `${s.id}.jsonl`);
    const lines = readFileSync(jsonl, "utf8").split("\n");
    lines[3] = "{broken";
    writeFileSync(jsonl, lines.join("\n"));
    expect(s.eventsSince(2)).toBeNull();
    expect(seqs(s.eventsSince(5)!)).toEqual([6, 7, 8]);
  });

  it("جلسة بدون مخزن على القرص: الإعادة من الذاكرة", () => {
    const { s } = make({ replay: new ReplayPool({ perSessionEvents: 1, perSessionBytes: 1e9, totalBytes: 1e9 }) });
    for (const t of ["a", "b", "c"]) note(s, t);
    expect(seqs(s.eventsSince(0)!)).toEqual([1, 2, 3]);
  });
});

describe("مخزن الإعادة (ReplayPool)", () => {
  const ev = (seq: number, text = "x".repeat(100)): HistoryEvent => ({ type: "notice", sessionId: "s", text, seq });

  it("حد الجلسة بالعدد والحجم", () => {
    const p = new ReplayPool({ perSessionEvents: 5, perSessionBytes: 1e9, totalBytes: 1e9 });
    for (let i = 1; i <= 9; i++) p.add("a", ev(i));
    expect(seqs(p.since("a", 0) ?? [])).toEqual([]);
    expect(p.since("a", 0)).toBeNull();
    expect(seqs(p.since("a", 4)!)).toEqual([5, 6, 7, 8, 9]);
    const bytes = new ReplayPool({ perSessionEvents: 100, perSessionBytes: 400, totalBytes: 1e9 });
    for (let i = 1; i <= 9; i++) bytes.add("a", ev(i));
    expect(bytes.size("a")).toBeLessThanOrEqual(3);
    expect(bytes.totalBytes).toBeLessThanOrEqual(400);
  });

  it("الحد الإجمالي يطرد أول الجلسات اللي ما لها عميل مفتوح، والمفتوحة تبقى", () => {
    const one = JSON.stringify(ev(1)).length;
    const p = new ReplayPool({ perSessionEvents: 100, perSessionBytes: 1e9, totalBytes: one * 10 });
    p.setWatched((id) => id === "watched");
    for (let i = 1; i <= 4; i++) p.add("watched", ev(i));
    for (let i = 1; i <= 4; i++) p.add("idle", ev(i));
    for (let i = 1; i <= 4; i++) p.add("new", ev(i));
    // 12 حدث فوق حد 10: الجلسة اللي ما لها عميل («idle») طلعت كلها، والمفتوحة كاملة
    expect(p.size("idle")).toBe(0);
    expect(p.since("idle", 0)).toBeNull();
    expect(p.size("watched")).toBe(4);
    expect(p.size("new")).toBe(4);
    expect(p.totalBytes).toBeLessThanOrEqual(one * 10);
    // ما بقى غير جلسات مفتوحة أو الحالية: يطلع أقدم أحداث المفتوحة
    p.setWatched(() => true);
    for (let i = 5; i <= 9; i++) p.add("new", ev(i));
    expect(p.totalBytes).toBeLessThanOrEqual(one * 10);
    expect(p.size("new")).toBe(9);
    expect(p.size("watched")).toBe(1);
  });
});
