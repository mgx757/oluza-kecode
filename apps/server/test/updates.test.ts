import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHECK_INTERVAL_MS, CHECK_TIMEOUT_MS, FIRST_CHECK_DELAY_MS, UpdateChecker, parseRelease } from "../src/updates.js";

const SHA = "a".repeat(64);
const PAGE = (v: string) => `https://github.com/mgx757/seework-releases/releases/tag/v${v}`;

/** رد GitHub releases/latest بالحقول اللي نقرأها */
const release = (v: string, extra: Record<string, unknown> = {}) => ({
  tag_name: `v${v}`,
  html_url: PAGE(v),
  draft: false,
  prerelease: false,
  published_at: "2026-12-10T08:00:00Z",
  body: `### جديد\n- شي جديد\n\nSHA256 (SeeWork-Setup.exe): ${SHA}\n`,
  assets: [{ name: "SeeWork-Setup.exe" }, { name: "SeeWork-Setup.exe.sha256" }],
  ...extra,
});

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const tmpFile = () => path.join(mkdtempSync(path.join(os.tmpdir(), "seework-updates-")), "updates.json");

function checker(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>, opts: { current?: string; file?: string } = {}) {
  const f = vi.fn(fetchImpl);
  const c = new UpdateChecker({ currentVersion: opts.current ?? "0.2.0", fetch: f as unknown as typeof fetch, file: opts.file ?? tmpFile(), now: () => 1_000 });
  return { c, f };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("النسخ التجريبية والتنزيل التلقائي", () => {
  const list = async (url: string) => (url.includes("per_page") ? json(200, [release("0.4.0-beta.9", { prerelease: true }), release("0.4.0-beta.10", { prerelease: true }), release("0.3.0")]) : json(200, release("0.3.0")));

  it("نسخة نهائية: التجريبي مقفول، ولما ينفتح ياخذ أحدث رقم، ولما ينقفل يختفي", async () => {
    const { c } = checker(list);
    expect((await c.check()).latest?.version).toBe("0.3.0");
    c.setOptions({ beta: true });
    expect((await c.check()).latest?.version).toBe("0.4.0-beta.10");
    c.setOptions({ beta: false });
    expect((await c.check()).latest?.version).toBe("0.3.0");
  });

  it("اللي على نسخة تجريبية يستقبل اللي بعدها بدون ما يغيّر شي، ولو طفّاها ينحفظ اختياره", async () => {
    const file = tmpFile();
    const { c } = checker(list, { current: "0.4.0-beta.9", file });
    expect(await c.check()).toMatchObject({ beta: true, autoDownload: true, available: true, latest: { version: "0.4.0-beta.10" } });
    c.setOptions({ beta: false, autoDownload: false });
    expect(c.info().latest).toBeUndefined();
    expect(checker(list, { current: "0.4.0-beta.9", file }).c.info()).toMatchObject({ beta: false, autoDownload: false, available: false });
  });
});

describe("UpdateChecker", () => {
  it("إصدار أحدث: available مع الرقم والتاريخ والملاحظات بدون سطر SHA، والـ SHA منفصل", async () => {
    const { c, f } = checker(async () => json(200, release("0.3.0")));
    const info = await c.check();
    expect(f).toHaveBeenCalledWith("https://api.github.com/repos/mgx757/seework-releases/releases/latest", expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(info).toMatchObject({ current: "0.2.0", available: true, checking: false, checkedAt: 1_000 });
    expect(info.latest).toEqual({ version: "0.3.0", publishedAt: "2026-12-10T08:00:00Z", notes: "### جديد\n- شي جديد", url: PAGE("0.3.0"), sha256: SHA });
    expect(info.error).toBeUndefined();
  });

  it("نفس الإصدار أو أقدم: ما فيه إشعار", async () => {
    expect((await checker(async () => json(200, release("0.2.0"))).c.check()).available).toBe(false);
    expect((await checker(async () => json(200, release("0.1.9"))).c.check()).available).toBe(false);
  });

  it("digest حق الملف من GitHub يتقدّم على سطر الملاحظات", () => {
    const b = "b".repeat(64);
    const r = parseRelease(release("0.3.0", { assets: [{ name: "SeeWork-Setup.exe", digest: `sha256:${b}` }] }));
    expect(r?.sha256).toBe(b);
  });

  it("المسودات والإصدارات التجريبية متجاهلة افتراضياً", async () => {
    expect(parseRelease(release("0.3.0", { draft: true }))).toBeNull();
    expect(parseRelease(release("0.3.0-beta.1", { prerelease: true }))).toBeNull();
    // حتى لو نسي أحد علامة prerelease في GitHub، اللاحقة تكفي
    expect(parseRelease(release("0.3.0-rc.1"))).toBeNull();
    expect(parseRelease(release("0.3.0-rc.1", { prerelease: true }), true)?.version).toBe("0.3.0-rc.1");
    const { c } = checker(async () => json(200, release("0.3.0-beta.1", { prerelease: true })));
    expect((await c.check()).available).toBe(false);
  });

  it("رابط صفحة الإصدار من دومين أو مستودع ثاني: الإصدار مرفوض", () => {
    expect(parseRelease(release("0.3.0", { html_url: "https://evil.example/mgx757/seework-releases/releases/tag/v0.3.0" }))).toBeNull();
    expect(parseRelease(release("0.3.0", { html_url: "https://github.com/mgx757/seework/releases/tag/v0.3.0" }))).toBeNull();
    expect(parseRelease(release("0.3.0", { html_url: "http://github.com/mgx757/seework-releases/releases/tag/v0.3.0" }))).toBeNull();
  });

  it("«تخطَّ هذا الإصدار»: يختفي الإشعار لهذا الرقم بس، وينحفظ بعد إعادة التشغيل", async () => {
    const file = tmpFile();
    let latest = "0.3.0";
    const { c } = checker(async () => json(200, release(latest)), { file });
    expect((await c.check()).available).toBe(true);
    expect(c.skip("0.3.0")).toMatchObject({ available: false, skipped: ["0.3.0"] });
    // تشغيل جديد يقرأ نفس الملف: الإصدار المتخطّى يبقى متخطّى بدون أي طلب
    const again = checker(async () => json(200, release(latest)), { file });
    expect(again.c.info()).toMatchObject({ available: false, skipped: ["0.3.0"], latest: { version: "0.3.0" } });
    // إصدار أحدث منه يظهر عادي
    latest = "0.3.1";
    expect((await again.c.check()).available).toBe(true);
    expect(() => c.skip("../../x")).toThrow();
  });

  it("عدم الاتصال: بدون رمي، error بالعربي، وآخر نتيجة ناجحة تبقى", async () => {
    let online = true;
    const { c } = checker(async () => {
      if (!online) throw new TypeError("fetch failed");
      return json(200, release("0.3.0"));
    });
    await c.check();
    online = false;
    const info = await c.check();
    expect(info.error).toMatch(/اتصال/);
    expect(info).toMatchObject({ available: true, checkedAt: 1_000, latest: { version: "0.3.0" } });
  });

  it("انتهاء المهلة: الطلب ينقطع بعد 10 ثواني", async () => {
    const timeoutErr = () => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    // AbortSignal.timeout بإشارة منتهية فوراً بدل انتظار 10 ثواني حقيقية
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort(timeoutErr()));
    const { c } = checker(async (_url, init) => {
      if (init?.signal?.aborted) throw init.signal.reason;
      return json(200, release("0.3.0"));
    });
    const info = await c.check();
    expect(timeout).toHaveBeenCalledWith(CHECK_TIMEOUT_MS);
    expect(CHECK_TIMEOUT_MS).toBe(10_000);
    timeout.mockRestore();
    expect(info.error).toMatch(/مهلة/);
  });

  it("403 و429 (حد الطلبات): بصمت مع error، بدون مسح النتيجة السابقة", async () => {
    for (const status of [403, 429]) {
      let limited = false;
      const { c } = checker(async () => (limited ? json(status, { message: "API rate limit exceeded" }, { "x-ratelimit-reset": "1765400000" }) : json(200, release("0.3.0"))));
      await c.check();
      limited = true;
      const info = await c.check();
      expect(info.error).toMatch(/حد طلبات/);
      expect(info.latest?.version).toBe("0.3.0");
    }
  });

  it("404 (ما فيه إصدار منشور بعد): نجاح بدون إشعار", async () => {
    const info = await checker(async () => json(404, { message: "Not Found" })).c.check();
    expect(info).toMatchObject({ available: false, checkedAt: 1_000 });
    expect(info.error).toBeUndefined();
  });

  it("طلبات متزامنة تشارك نفس التحقق", async () => {
    const { c, f } = checker(async () => json(200, release("0.3.0")));
    const [a, b] = await Promise.all([c.check(), c.check()]);
    expect(f).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
  });

  it("الجدولة: أول تحقق بعد ثواني ثم كل ربع ساعة", async () => {
    vi.useFakeTimers();
    const { c, f } = checker(async () => json(200, release("0.3.0")));
    c.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS - 1);
    expect(f).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(f).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(f).toHaveBeenCalledTimes(2);
    c.stop();
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS * 2);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("أول تشغيل بعد التحديث يتعلّم مرة وحدة، والتثبيت الجديد والرجوع لنسخة أقدم لا", async () => {
    const file = tmpFile();
    const at = (currentVersion: string) => new UpdateChecker({ currentVersion, file }).info().updated;
    expect(at("0.2.0")).toBeUndefined();
    writeFileSync(file, JSON.stringify({ v: 1, skipped: [] }));
    expect(at("0.2.0")).toBe(true);
    expect(at("0.2.0")).toBeUndefined();
    expect(at("0.3.0")).toBe(true);
    expect(at("0.2.0")).toBeUndefined();
  });

  it("المستخدم أطفأ التحقق التلقائي: ما فيه أي طلب، و«تحقق الآن» يبقى يشتغل", async () => {
    vi.useFakeTimers();
    const file = tmpFile();
    const { c, f } = checker(async () => json(200, release("0.3.0")), { file });
    expect(c.setAuto(false).autoCheck).toBe(false);
    c.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS + CHECK_INTERVAL_MS * 3);
    expect(f).not.toHaveBeenCalled();
    // الإعداد محفوظ: تشغيل جديد يبدأ مطفي
    expect(JSON.parse(readFileSync(file, "utf8")).autoCheck).toBe(false);
    expect(new UpdateChecker({ currentVersion: "0.2.0", file, fetch: f as unknown as typeof fetch }).info().autoCheck).toBe(false);
    await c.check();
    expect(f).toHaveBeenCalledTimes(1);
    c.stop();
  });

  it("onChange: يبث بداية التحقق ونهايته", async () => {
    const { c } = checker(async () => json(200, release("0.3.0")));
    const seen: boolean[] = [];
    c.onChange((i) => seen.push(i.checking));
    await c.check();
    expect(seen).toEqual([true, false]);
  });

  it("ملف حالة تالف أو فيه رابط غريب: يُتجاهل بدون رمي", () => {
    const file = tmpFile();
    writeFileSync(file, "{not json");
    expect(new UpdateChecker({ currentVersion: "0.2.0", file }).info()).toMatchObject({ autoCheck: true, skipped: [], available: false });
    writeFileSync(file, JSON.stringify({ v: 1, autoCheck: true, skipped: ["0.1.0", 5, "x"], latest: { version: "9.9.9", url: "https://evil.example/", notes: "", publishedAt: "" } }));
    const info = new UpdateChecker({ currentVersion: "0.2.0", file }).info();
    expect(info.latest).toBeUndefined();
    expect(info.skipped).toEqual(["0.1.0"]);
  });
});

describe("التحديثات عبر الخادم", () => {
  it("يرسل updates عند الاتصال، وcheck-updates وskip-update يبثّون الحالة الجديدة", async () => {
    const { startServer } = await import("../src/server.js");
    const WebSocket = (await import("ws")).default;
    const { WS_PROTOCOL, WS_TOKEN_PREFIX } = await import("@seework/shared");
    const fetchImpl = vi.fn(async () => json(200, release("0.3.0")));
    const updates = new UpdateChecker({ currentVersion: "0.2.0", fetch: fetchImpl as unknown as typeof fetch, file: tmpFile() });
    const h = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [], appVersion: "0.2.0", updates });
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
    const got: { type: string; info?: { available: boolean; checking: boolean; skipped: string[] } }[] = [];
    ws.on("message", (m) => got.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.once("open", r));
    const last = () => got.filter((e) => e.type === "updates").at(-1)?.info;
    const waitFor = async (cond: () => boolean) => {
      for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
      expect(cond()).toBe(true);
    };
    await waitFor(() => !!last());
    expect(last()).toMatchObject({ available: false, checking: false });
    // SEEWORK_UPDATE_CHECK=0 في الاختبارات: الخادم ما يطلب شي بنفسه
    expect(fetchImpl).not.toHaveBeenCalled();

    ws.send(JSON.stringify({ type: "check-updates" }));
    await waitFor(() => last()?.available === true && last()?.checking === false);
    ws.send(JSON.stringify({ type: "skip-update", version: "0.3.0" }));
    await waitFor(() => last()?.available === false);
    expect(last()?.skipped).toEqual(["0.3.0"]);
    ws.close();
    await h.stop();
  });
});
