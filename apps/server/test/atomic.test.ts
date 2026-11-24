import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { RENAME_DELAYS_MS, RENAME_RETRIES, atomicWriteFileSync, type AtomicIo } from "../src/atomic.js";

const errno = (code: string) => Object.assign(new Error(`${code}: عملية مرفوضة`), { code });

/** io وهمي يسجّل الترتيب، ويرفض rename بالرموز المعطاة (واحد لكل محاولة) */
function fakeIo(renameFailures: string[] = []) {
  const calls: string[] = [];
  const sleeps: number[] = [];
  const failures = [...renameFailures];
  const io: AtomicIo = {
    open: (f) => (calls.push(`open:${path.basename(f)}`), 7),
    write: (_fd, data) => void calls.push(`write:${data.toString()}`),
    fsync: () => void calls.push("fsync"),
    close: () => void calls.push("close"),
    rename: (from, to) => {
      const code = failures.shift();
      calls.push(`rename:${path.basename(from)}->${path.basename(to)}${code ? `:${code}` : ""}`);
      if (code) throw errno(code);
    },
    remove: (f) => void calls.push(`remove:${path.basename(f)}`),
    sleep: (ms) => void sleeps.push(ms),
  };
  return { io, calls, sleeps };
}

describe("atomicWriteFileSync", () => {
  it("الترتيب: كتابة المؤقت ثم fsync ثم إغلاق ثم rename", () => {
    const { io, calls } = fakeIo();
    atomicWriteFileSync("C:\\d\\s.json", "{}", io);
    expect(calls).toEqual([`open:s.json.${process.pid}.tmp`, "write:{}", "fsync", "close", `rename:s.json.${process.pid}.tmp->s.json`]);
  });

  it("EPERM أو EBUSY: يعيد المحاولة بفاصل متزايد وينجح بدون رمي", () => {
    const { io, calls, sleeps } = fakeIo(["EPERM", "EBUSY", "EPERM"]);
    atomicWriteFileSync("s.json", "{}", io);
    expect(calls.filter((c) => c.startsWith("rename")).length).toBe(4);
    expect(sleeps).toEqual(RENAME_DELAYS_MS.slice(0, 3));
    expect(sleeps).toEqual([...sleeps].sort((a, b) => a - b));
    // الكتابة والـ fsync مرة وحدة فقط، والمؤقت ما انحذف
    expect(calls.filter((c) => c === "fsync").length).toBe(1);
    expect(calls.some((c) => c.startsWith("remove"))).toBe(false);
  });

  it("5 إعادات بعد أول فشل (6 محاولات كلها): النجاح في السادسة يمر", () => {
    const { io, calls } = fakeIo(Array(RENAME_RETRIES).fill("EBUSY"));
    atomicWriteFileSync("s.json", "{}", io);
    expect(calls.filter((c) => c.startsWith("rename")).length).toBe(RENAME_RETRIES + 1);
  });

  it("بعد الإعادات الخمس يعلن الفشل: يرمي الخطأ الأصلي وينظّف المؤقت", () => {
    const { io, calls, sleeps } = fakeIo(Array(RENAME_RETRIES + 5).fill("EPERM"));
    expect(() => atomicWriteFileSync("s.json", "{}", io)).toThrow(/EPERM/);
    expect(calls.filter((c) => c.startsWith("rename")).length).toBe(RENAME_RETRIES + 1);
    expect(sleeps.length).toBe(RENAME_RETRIES);
    expect(calls.at(-1)).toBe(`remove:s.json.${process.pid}.tmp`);
  });

  it("خطأ غير EPERM/EBUSY (مثل ENOSPC) يرمي فوراً بدون إعادة", () => {
    const { io, calls, sleeps } = fakeIo(["ENOSPC"]);
    expect(() => atomicWriteFileSync("s.json", "{}", io)).toThrow(/ENOSPC/);
    expect(sleeps).toEqual([]);
    expect(calls.filter((c) => c.startsWith("rename")).length).toBe(1);
  });

  it("فشل الكتابة نفسها: ما نوصل لـ rename، والمؤقت ينحذف، والأصل ما ينلمس", () => {
    const { io, calls } = fakeIo();
    io.fsync = () => {
      throw errno("EIO");
    };
    expect(() => atomicWriteFileSync("s.json", "{}", io)).toThrow(/EIO/);
    expect(calls.some((c) => c.startsWith("rename"))).toBe(false);
    expect(calls).toContain("close");
    expect(calls.at(-1)).toBe(`remove:s.json.${process.pid}.tmp`);
  });
});

describe("atomicWriteFileSync على القرص الحقيقي", () => {
  it("يكتب الملف كاملاً ويستبدل القديم، وما يبقى ملف مؤقت", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "seework-atomic-"));
    const file = path.join(dir, "s.json");
    writeFileSync(file, "قديم");
    atomicWriteFileSync(file, JSON.stringify({ a: "جديد ✓" }));
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ a: "جديد ✓" });
    expect(readdirSync(dir)).toEqual(["s.json"]);
    expect(existsSync(`${file}.${process.pid}.tmp`)).toBe(false);
  });
});

describe("النسخة الاحتياطية للبيانات الوصفية (SessionWriter)", () => {
  it("تنكتب لما تتغير الحقول الثابتة فقط، لا مع كل دور", async () => {
    const { SessionStore } = await import("../src/store.js");
    const { emptyUsage } = await import("@seework/shared");
    const dir = mkdtempSync(path.join(os.tmpdir(), "seework-bak-"));
    const id = "11111111-2222-3333-4444-555555555555";
    const w = new SessionStore(dir).writer(id);
    const meta = { v: 1, id, engine: "claude-code" as const, cwd: "C:\p", createdAt: 1, lastActivity: 1, usage: emptyUsage(), status: "idle" as const };
    const bak = () => JSON.parse(readFileSync(path.join(dir, `${id}.json.bak`), "utf8"));

    w.writeMeta(meta);
    expect(bak().usage.costUsd).toBe(emptyUsage().costUsd);
    w.writeMeta({ ...meta, lastActivity: 9, usage: { ...emptyUsage(), costUsd: 5 } });
    // الحقول المتغيرة كل دور (التكلفة والنشاط) ما تلمس النسخة الاحتياطية
    expect(bak().lastActivity).toBe(1);
    expect(JSON.parse(readFileSync(path.join(dir, `${id}.json`), "utf8")).lastActivity).toBe(9);
    w.writeMeta({ ...meta, lastActivity: 10, model: "opus" });
    expect(bak().model).toBe("opus");
  });
});
