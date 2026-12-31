import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryEntry, ServerEvent } from "@seework/shared";
import { deleteMemory, readMemory, updateMemory } from "../src/projectMemory.js";
import { Session } from "../src/session.js";
import { writeSummary } from "../src/sessionSummary.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";
import { removeLater } from "./removeLater.js";

let dataDir: string;
let project: string;
beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-summary-data-"));
  project = mkdtempSync(path.join(os.tmpdir(), "seework-summary-proj-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
});
afterEach(() => removeLater(dataDir, project));

function setup() {
  const events: ServerEvent[] = [];
  const chat = new FakeAdapter();
  const s = new Session(project, (e) => events.push(e), "claude-code", chat, { store: new SessionStore(path.join(dataDir, "sessions")), workspace: { mode: "direct", originalDir: project, git: false } });
  const writers: FakeAdapter[] = [];
  const ctx = { broadcast: (e: ServerEvent) => events.push(e), createAdapter: () => (writers.push(new FakeAdapter()), writers.at(-1)!) } as never;
  const turn = async (ask: string, reply: string) => {
    await s.send(ask);
    chat.host.onText(reply);
    chat.host.onTurnDone({ isError: false });
  };
  const runs = () => events.filter((e): e is Extract<ServerEvent, { type: "summary-run" }> => e.type === "summary-run");
  const entry = (): MemoryEntry => readMemory(s.memory.scope).find((e) => e.kind === "summary")!;
  /** الوكيل يكتب ويخلص */
  const write = async (text: string) => {
    const n = runs().length;
    writeSummary(ctx, s);
    const w = writers.at(-1)!;
    await vi.waitFor(() => expect(w.sent).toHaveLength(1));
    if (text) w.host.onText(text);
    w.host.onTurnDone({ isError: false });
    await vi.waitFor(() => expect(runs()).toHaveLength(n + 2));
    return w;
  };
  return { s, ctx, turn, runs, entry, write, writers };
}

describe("الوكيل يكتب ملخص الجلسة", () => {
  it("يقرأ المحادثة ويكتب مكان الملخص التلقائي، ومحوّله للقراءة وينقفل", async () => {
    const { s, turn, entry, write, runs } = setup();
    await turn("أصلح الدخول", "أصلحته في src/login.ts");
    expect(entry().text).toContain("Goal: أصلح الدخول");
    const w = await write("انصلح الدخول. باقي اختباره على الجوال.");
    expect(w.sent[0]).toMatch(/<conversation>[\s\S]*User: أصلح الدخول[\s\S]*src\/login\.ts/);
    expect(w.options.planMode).toBe(true);
    expect(w.closed).toBe(true);
    expect(entry()).toMatchObject({ text: "انصلح الدخول. باقي اختباره على الجوال.", agent: { messages: 1 } });
    expect(readMemory(s.memory.scope)).toHaveLength(1);
    expect(runs().map((r) => [r.running, r.error])).toEqual([[true, undefined], [false, undefined]]);
    await s.close();
  });

  it("بعده: الأدوار الجديدة تنضاف تحته، والملخص السريع يستبدله، وتعديل المستخدم يبقى", async () => {
    const { s, turn, entry, write } = setup();
    await turn("أول", "تم");
    await write("ملخص الوكيل");
    s.saveSummary();
    expect(entry().text).toBe("ملخص الوكيل");
    await turn("ضيف زر", "ضفته");
    await turn("غيّر لونه", "صار أخضر");
    expect(entry().text).toMatch(/^ملخص الوكيل\n\nAfter that summary:\nFirst request: ضيف زر\nLast request: غيّر لونه/);
    expect(entry().text.match(/After that/g)).toHaveLength(1);
    s.saveSummary(true);
    expect(entry().text).toContain("Goal: أول");
    expect(entry().agent).toBeUndefined();
    await write("ثاني ملخص");
    updateMemory(s.memory.scope, project, entry().id, { text: "كتبته بيدي" });
    await turn("بعد", "تم");
    expect(entry().text).toBe("كتبته بيدي");
    await s.close();
  });

  it("المستخدم عدّل الملخص أو حذفه والوكيل يكتب: كلامه يبقى. ومحادثة تنقفل ما تبدأ ملخص", async () => {
    for (const change of ["edit", "delete"] as const) {
      const { s, ctx, turn, runs, entry, writers } = setup();
      await turn("أصلح الدخول", "تم");
      const { id } = entry();
      writeSummary(ctx, s);
      await vi.waitFor(() => expect(writers.at(-1)?.sent).toHaveLength(1));
      if (change === "edit") updateMemory(s.memory.scope, project, id, { text: "كلامي" });
      else deleteMemory(s.memory.scope, project, id);
      writers.at(-1)!.host.onText("ملخص الوكيل");
      writers.at(-1)!.host.onTurnDone({ isError: false });
      await vi.waitFor(() => expect(runs().at(-1)).toMatchObject({ running: false, error: expect.stringContaining("تغيّر الملخص") }));
      expect(entry()?.text).toBe(change === "edit" ? "كلامي" : undefined);
      deleteMemory(s.memory.scope, project, id);
      s.workspaceOp = "deleting";
      expect(() => writeSummary(ctx, s)).toThrow("العملية الحالية");
      s.workspaceOp = null;
      await s.close();
    }
  });

  it("فاضية أو شغّالة أو مرتين: يرفض، والرد الفاضي ما يمسح الموجود", async () => {
    const { s, ctx, turn, entry, write, runs, writers } = setup();
    expect(() => writeSummary(ctx, s)).toThrow("فارغة");
    await s.send("أول");
    expect(() => writeSummary(ctx, s)).toThrow("ينهي الوكيل دوره");
    (s as unknown as { adapter: FakeAdapter }).adapter.host.onTurnDone({ isError: false });
    await turn("ثاني", "تم");
    const before = entry().text;
    await write("");
    expect(runs().at(-1)!.error).toContain("لم يكتب الوكيل ملخصاً");
    expect(entry().text).toBe(before);
    writeSummary(ctx, s);
    expect(() => writeSummary(ctx, s)).toThrow("يكتب الملخص الآن");
    // إقفال المحادثة يلغيه وما يعلّق
    await s.close();
    expect(writers.at(-1)!.closed).toBe(true);
  });
});
