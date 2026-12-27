import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { toEnglish, type ServerEvent } from "@seework/shared";
import { LARGE_READS_PROMPT, partialCommand, partialRead } from "../src/fileReads.js";
import { PreferencesStore } from "../src/preferences.js";
import { Session } from "../src/session.js";
import { memoryText } from "../src/sessionWorkspace.js";
import { FakeAdapter } from "./fake-adapter.js";

let dir: string;
let dataDir: string;
const sessions: Session[] = [];
const savedData = process.env.SEEWORK_DATA_DIR;

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-reads-data-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  dir = mkdtempSync(path.join(os.tmpdir(), "seework-reads-"));
  mkdirSync(path.join(dir, "src"));
  writeFileSync(path.join(dir, "src", "big.html"), "x".repeat(100 * 1024));
  writeFileSync(path.join(dir, "small.txt"), "x".repeat(50 * 1024));
  writeFileSync(path.join(dir, "photo.PNG"), "x".repeat(100 * 1024));
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  if (savedData === undefined) delete process.env.SEEWORK_DATA_DIR;
  else process.env.SEEWORK_DATA_DIR = savedData;
  for (const d of [dir, dataDir]) rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
});

async function setup(warn = true) {
  const events: ServerEvent[] = [];
  const adapter = new FakeAdapter();
  const s = new Session(dir, (e) => events.push(e), "claude-code", adapter, { workspace: { mode: "direct", originalDir: dir, git: false }, warnLargeReads: () => warn });
  sessions.push(s);
  await s.send("اقرأ");
  let id = 0;
  const notices = () => events.flatMap((e) => (e.type === "notice" ? [e.text] : []));
  const read = async (file: string, result?: { failed?: boolean; exitCode?: number }) => {
    const call = `r${++id}`;
    adapter.host.onFileRead?.(call, file);
    adapter.host.onToolDone(call, result);
    await new Promise((r) => setTimeout(r, 40));
  };
  return { s, notices, read };
}

describe("تنبيه قراءة الملفات الكبيرة", () => {
  it("أول قراءة بالحجم، والثانية تكرار، وبعدها سكوت", async () => {
    const t = await setup();
    await t.read(path.join(dir, "src", "big.html"));
    expect(t.notices()).toHaveLength(1);
    expect(t.notices()[0]).toContain(`${path.join("src", "big.html")} (100 KB)`);
    await t.read("src/big.html");
    expect(t.notices()).toHaveLength(2);
    expect(t.notices()[1]).toContain("مرة ثانية");
    await t.read("src/big.html");
    expect(t.notices()).toHaveLength(2);
    for (const text of t.notices()) expect(toEnglish(text)).not.toMatch(/[\u0600-\u06ff]/);
  });

  it("ما ينبّه: ملف على الحد، صورة، مجلد، ملف غير موجود، قراءة فشلت", async () => {
    const t = await setup();
    for (const f of ["small.txt", "photo.PNG", "src", "nope.txt"]) await t.read(f);
    await t.read("src/big.html", { failed: true });
    await t.read("src/big.html", { exitCode: 1 });
    expect(t.notices()).toEqual([]);
  });

  it("الإعداد مطفّي: بدون تنبيه ولا توجيه للوكيل", async () => {
    const off = await setup(false);
    await off.read("src/big.html");
    expect(off.notices()).toEqual([]);
    expect(memoryText(off.s)).not.toContain(LARGE_READS_PROMPT);
    expect(memoryText((await setup()).s)).toContain(LARGE_READS_PROMPT);
  });

  it("قراءة جزء من الملف ما تنحسب", () => {
    expect(partialRead({ file_path: "a" })).toBe(false);
    expect(partialRead({ offset: 0, limit: 2000 })).toBe(false);
    expect(partialRead(undefined)).toBe(false);
    expect(partialRead({ offset: 200 })).toBe(true);
    expect(partialRead({ limit: "80" })).toBe(true);
    expect(partialCommand("Get-Content -LiteralPath a.txt")).toBe(false);
    expect(partialCommand("cat src/app.ts")).toBe(false);
    for (const c of ["sed -n '1,80p' a.ts", "head -50 a.ts", "Get-Content a.ts -TotalCount 40", "Get-Content a.ts | Select-Object -First 20"]) expect(partialCommand(c)).toBe(true);
  });

  it("الإعداد مفعّل من البداية ويقبل قيمة منطقية بس", () => {
    const file = path.join(dataDir, "p.json");
    const store = new PreferencesStore(file);
    expect(store.get().warnLargeReads).toBe(true);
    store.set("warnLargeReads", false);
    expect(new PreferencesStore(file).get().warnLargeReads).toBe(false);
    expect(() => store.set("warnLargeReads", 1)).toThrow();
  });
});
