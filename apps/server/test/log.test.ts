import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ServerEvent } from "@seework/shared";
import { CONTENT_PREVIEW_CHARS, Logger, dayString, formatLine, logFileName, pruneOldLogs, redactSecrets, scope, setLogger, type LogRecord } from "../src/log.js";
import { Session } from "../src/session.js";
import { FakeAdapter } from "./fake-adapter.js";
import { removeDir } from "./tmp-helper.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "seework-log-"));
});
afterEach(async () => {
  setLogger(null);
  await removeDir(dir);
});

/** كل سجلات ملفات المجلد كنص وككائنات */
function readLogs(d: string) {
  // الترتيب بحسب (اليوم، رقم الملف) لا أبجدياً: seework-…01.1.log يأتي بعد seework-…01.log
  const key = (n: string) => n.replace(/\.log$/, "").replace(/^seework-/, "").replace(/^(\d{4}-\d{2}-\d{2})$/, "$1.0");
  const text = readdirSync(d)
    .sort((a, b) => key(a).localeCompare(key(b), "en", { numeric: true }))
    .map((n) => readFileSync(path.join(d, n), "utf8"))
    .join("");
  const records = text
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as LogRecord);
  return { text, records };
}

describe("التنقية redactSecrets", () => {
  const token = "a3f9c1d2e4b5a6978877665544332211a3f9c1d2e4b5a6978877665544332211";

  it("تمسح رمز الاتصال (hex طويل) وبادئة seework.token", () => {
    const out = redactSecrets(`connect with ${token} and seework.token.${token}`);
    expect(out).not.toContain(token);
    expect(out).toContain("[مخفي]");
  });

  it("تمسح مفاتيح sk-... وبقية المفاتيح المعروفة", () => {
    const sk = "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
    for (const secret of [sk, "sk-proj-abcdefgh12345678", "ghp_" + "a1B2c3D4".repeat(4), "AKIAABCDEFGHIJKLMNOP", "xoxb-1234567890-abcdefghij"]) {
      expect(redactSecrets(`key is ${secret} ok`)).not.toContain(secret);
    }
  });

  it("تمسح Bearer وقيم password/token/api_key في نص أو JSON", () => {
    const out = redactSecrets('Authorization: Bearer abc.def-ghi123 {"password":"hunter2","api_key":"zzz"} token=abc123');
    expect(out).not.toMatch(/abc\.def-ghi123|hunter2|zzz|abc123/);
  });

  it("تمسح ترويسة Sec-WebSocket-Protocol كاملة", () => {
    const out = redactSecrets("headers: Sec-WebSocket-Protocol: seework.v1, seework.token.XYZ\nnext");
    expect(out).not.toContain("XYZ");
    expect(out).not.toContain("seework.v1");
    expect(out).toContain("next");
  });

  it("تمسح القيم الطويلة العشوائية (base64 / hex / JWT)", () => {
    const rnd = "Zm9vYmFyMTIzNDU2Nzg5MGFiY2RlZmdoaWprbG1ub3A";
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123_-xyz";
    expect(redactSecrets(`v=${rnd}`)).not.toContain(rnd);
    expect(redactSecrets(`jwt ${jwt}`)).not.toContain("eyJhbGci");
  });

  it("تمسح أي سر مسجّل حرفياً حتى لو لا يشبه رمزاً", () => {
    expect(redactSecrets("خطأ مع secret-value-123 هنا", ["secret-value-123"])).not.toContain("secret-value-123");
  });

  it("لا تمسح النص العادي ولا UUID ولا المسارات", () => {
    const txt = "فشل فتح D:\\myprojects2\\oluza-seework\\apps\\server\\src\\log.ts في الجلسة 3bf0296b-027b-437e-9f5b-510405d8e76d بعد 12 ثانية";
    expect(redactSecrets(txt)).toBe(txt);
  });
});

describe("مستويات الخصوصية", () => {
  const userText = "كلمة سرية لا تُكتب: ابنِ لي نظام الدفع";

  function runSession(level: "info" | "debug") {
    setLogger(new Logger({ dir, level, console: false }));
    const adapter = new FakeAdapter();
    const events: ServerEvent[] = [];
    const s = new Session(process.cwd(), (e) => events.push(e), "claude-code", adapter);
    return { s, adapter };
  }

  it("في info لا يظهر نص المستخدم ولا ردّ المحرّك، ويظهر الطول", async () => {
    const { s, adapter } = runSession("info");
    await s.send(userText);
    adapter.host.onText("ردّ المحرّك السري: " + userText);
    const { text, records } = readLogs(dir);
    expect(text).not.toContain("نظام الدفع");
    expect(text).not.toContain("ردّ المحرّك السري");
    expect(records.find((r) => r.msg === "رسالة من المستخدم")?.data).toMatchObject({ chars: userText.length });
  });

  it("في debug النص موجود لكنه مقطوع لـ 200 حرف", async () => {
    const { s, adapter } = runSession("debug");
    const long = "س".repeat(500);
    await s.send(userText);
    await s.send(long);
    adapter.host.onText("ردّ: " + long);
    const { records } = readLogs(dir);
    const previews = records.filter((r) => r.data && "preview" in r.data).map((r) => String(r.data!.preview));
    expect(previews).toHaveLength(3);
    expect(previews[0]).toContain("نظام الدفع");
    for (const p of previews) expect(p.length).toBeLessThanOrEqual(CONTENT_PREVIEW_CHARS);
    expect(records.filter((r) => r.data && "preview" in r.data)[1].data?.chars).toBe(500);
  });

  it("الموافقة: اسم الأداة والقرار فقط، بدون الأمر ولا سبب الرفض", async () => {
    const { s, adapter } = runSession("debug");
    const p = adapter.host.requestApproval({ kind: "tool", tool: "Bash", input: { command: "curl evil SECRETCMD" }, signal: new AbortController().signal });
    await Promise.resolve();
    const waiters = (s as unknown as { waiters: Map<string, unknown> }).waiters;
    s.reject([...waiters.keys()][0], "سبب رفض خاص");
    await p;
    const { text, records } = readLogs(dir);
    expect(text).not.toContain("SECRETCMD");
    expect(text).not.toContain("سبب رفض خاص");
    expect(records.find((r) => r.msg === "طلب موافقة")?.data).toMatchObject({ tool: "Bash" });
    expect(records.find((r) => r.msg === "قرار الموافقة")?.data).toMatchObject({ tool: "Bash", decision: "rejected" });
  });

  it("مفاتيح data الحساسة (token/before/after/content…) تُخفى قيمتها", () => {
    const lg = new Logger({ dir, level: "debug", console: false });
    lg.write("info", "server", "اختبار", { data: { token: "abc", before: "محتوى قديم", after: "محتوى جديد", attachmentBase64: "AAAA", content: "نص ملف", attachments: 2, inputTokens: 5, tool: "Edit" } });
    const { text, records } = readLogs(dir);
    expect(text).not.toMatch(/محتوى قديم|محتوى جديد|AAAA/);
    // الأعداد المشروعة (عدد المرفقات وعدّاد التوكنات) تبقى، والنصوص الحساسة تُخفى
    expect(records[0].data).toMatchObject({ tool: "Edit", token: "[مخفي]", content: "[مخفي]", attachmentBase64: "[مخفي]", attachments: 2, inputTokens: 5 });
  });

  it("السر المسجّل (رمز الاتصال) يُمسح حتى لو تسرب داخل رسالة خطأ", () => {
    const lg = new Logger({ dir, level: "info", console: false });
    lg.addSecret("my-connection-secret-token");
    lg.write("error", "ws", "فشل", { err: new Error("bad my-connection-secret-token here") });
    expect(readLogs(dir).text).not.toContain("my-connection-secret-token");
  });
});

describe("الحقول والمستويات", () => {
  it("كل سطر JSON فيه ts وlevel وsource وmsg وتفاصيل الخطأ، والمستوى الأدنى يُتجاهل", () => {
    const lg = new Logger({ dir, level: "info", console: false });
    lg.write("debug", "server", "يُتجاهل");
    lg.write("error", "engine:claude", "فشل", { sessionId: "s1", engine: "claude-code", err: new TypeError("سبب") });
    const { records } = readLogs(dir);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ level: "error", source: "engine:claude", msg: "فشل", sessionId: "s1", engine: "claude-code", err: { name: "TypeError", message: "سبب" } });
    expect(records[0].err?.stack).toContain("TypeError");
    expect(new Date(records[0].ts).getTime()).not.toBeNaN();
  });

  it("الصيغة المقروءة تحوي المصدر والرسالة بدون JSON", () => {
    const lg = new Logger({ dir, level: "info", console: false });
    const line = formatLine(lg.buildRecord("warn", "ws", "رُفض اتصال", { data: { reason: "رمز ناقص" } }));
    expect(line).toContain("[ws] رُفض اتصال");
    expect(line).toContain("reason=");
    expect(line.startsWith("{")).toBe(false);
  });
});

describe("فشل الكتابة", () => {
  it("لا يرمي: مسار السجل تحت ملف عادي", () => {
    const blocker = path.join(dir, "not-a-dir");
    writeFileSync(blocker, "x");
    const lg = new Logger({ dir: path.join(blocker, "logs"), level: "debug", console: false });
    expect(() => {
      for (let i = 0; i < 3; i++) lg.write("error", "server", "رسالة", { err: new Error("x") });
    }).not.toThrow();
  });

  it("المسجّل العام يفشل بصمت والجلسة تكمل شغلها", async () => {
    const blocker = path.join(dir, "not-a-dir");
    writeFileSync(blocker, "x");
    setLogger(new Logger({ dir: path.join(blocker, "logs"), level: "debug", console: false }));
    const s = new Session(process.cwd(), () => {}, "claude-code", new FakeAdapter());
    await expect(s.send("مرحبا")).resolves.toBeUndefined();
    s.close();
  });

  it("يتعافى لما يرجع المجلد صالحاً", () => {
    const target = path.join(dir, "later");
    const lg = new Logger({ dir: target, level: "info", console: false });
    writeFileSync(target, "blocker"); // ملف بنفس الاسم يمنع إنشاء المجلد
    lg.write("info", "server", "فشلت");
    rmSync(target);
    lg.write("info", "server", "نجحت");
    expect(readLogs(target).records.map((r) => r.msg)).toEqual(["نجحت"]);
  });
});

describe("الملفات: يوم وحجم وحذف", () => {
  it("ملف لكل يوم، وملف ثاني بعد تجاوز الحد", () => {
    let now = new Date(2026, 4, 1, 10, 0, 0);
    const lg = new Logger({ dir, level: "info", console: false, maxFileBytes: 500, now: () => now });
    for (let i = 0; i < 8; i++) lg.write("info", "server", "س".repeat(40) + i);
    const names = readdirSync(dir).sort();
    expect(names).toContain(logFileName(dayString(now), 0));
    expect(names).toContain(logFileName(dayString(now), 1));
    for (const n of names) expect(readFileSync(path.join(dir, n)).length).toBeLessThanOrEqual(500);
    // كل السجلات محفوظة وبترتيبها
    expect(readLogs(dir).records.map((r) => r.msg.slice(-1)).join("")).toBe("01234567");

    now = new Date(2026, 4, 2, 0, 5, 0);
    lg.write("info", "server", "يوم جديد");
    expect(existsSync(path.join(dir, logFileName(dayString(now), 0)))).toBe(true);
  });

  it("يكمل في آخر ملف موجود عند إعادة التشغيل", () => {
    const now = () => new Date(2026, 4, 1, 10, 0, 0);
    new Logger({ dir, console: false, now }).write("info", "server", "أول");
    new Logger({ dir, console: false, now }).write("info", "server", "ثاني");
    expect(readdirSync(dir)).toEqual([logFileName("2026-05-01", 0)]);
    expect(readLogs(dir).records).toHaveLength(2);
  });

  it("يحذف السجلات الأقدم من 14 يوم عند التشغيل ويترك الأحدث وغير السجلات", () => {
    const now = new Date(2026, 4, 20, 12, 0, 0);
    const mk = (n: string) => writeFileSync(path.join(dir, n), "x");
    mk(logFileName("2026-05-05")); // قبل 15 يوم: يُحذف
    mk(logFileName("2026-04-01", 2)); // قديم بملف ثانٍ: يُحذف
    mk(logFileName("2026-05-06")); // قبل 14 يوم بالضبط: يبقى
    mk(logFileName("2026-05-20")); // اليوم
    mk("notes.txt");
    new Logger({ dir, console: false, now: () => now });
    expect(readdirSync(dir).sort()).toEqual(["notes.txt", "seework-2026-05-06.log", "seework-2026-05-20.log"]);
  });

  it("pruneOldLogs لا يرمي لو المجلد غير موجود", () => {
    expect(pruneOldLogs(path.join(dir, "nope"), 14)).toEqual([]);
  });

  it("scope يكتب بالمصدر المطلوب في المسجّل الحالي", () => {
    setLogger(new Logger({ dir, console: false }));
    scope("check").info("فحص");
    expect(readLogs(dir).records[0].source).toBe("check");
  });
});
