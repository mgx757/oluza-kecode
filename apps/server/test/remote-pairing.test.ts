import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { authMessage, pairingCode, REMOTE_LIMITS, toBase64Url, WS_DEVICE_PREFIX } from "@kecode/shared";
import { ChallengeStore, parseDeviceKey, parseDeviceProof, verifyDeviceSignature } from "../src/remote/challenges.js";
import { cleanName, DeviceStore } from "../src/remote/devices.js";
import { PairingManager } from "../src/remote/pairing.js";

/** مفتاح جهاز مثل اللي يولّده الجوال (WebCrypto) */
async function deviceKey() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const spki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey)));
  const sign = async (text: string) => toBase64Url(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(text))));
  return { spki, sign };
}

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
}

function manager(c = clock()) {
  const added: { name: string; kind: string; spki: string }[] = [];
  const m = new PairingManager(REMOTE_LIMITS, (input) => {
    added.push(input);
    return { id: `dev${added.length}` };
  }, c.now);
  const secretOf = (url: string | undefined) => url!.split("#")[1]!;
  return { m, added, secretOf, c };
}

describe("PairingManager", () => {
  it("ناجح: الرمز ينحرق، والرمز المعروض يطابق اللي يحسبه الجوال، والموافقة تضيف الجهاز", async () => {
    const { m, added, secretOf } = manager();
    const info = m.start("https://pc.example.ts.net:47317");
    expect(info.url).toMatch(/^https:\/\/pc\.example\.ts\.net:47317\/pair#[A-Za-z0-9_-]{43}$/);
    const secret = secretOf(info.url);
    const { spki } = await deviceKey();
    const r = await m.submit({ secret, spki, kind: "Android · Chrome" }, "100.64.0.2");
    expect(r.status).toBe(200);
    if (r.status !== 200) return;
    expect(r.code).toBe(await pairingCode(secret, spki));
    const pending = m.info()!;
    expect(pending.url).toBeUndefined();
    expect(pending.request).toMatchObject({ id: r.requestId, code: r.code, kind: "Android · Chrome", address: "100.64.0.2" });
    expect(m.poll(r.requestId)).toEqual({ status: "pending" });
    expect(m.decide(r.requestId, true)).toEqual({ deviceId: "dev1" });
    expect(added).toEqual([{ name: "Android · Chrome", kind: "Android · Chrome", spki }]);
    expect(m.poll(r.requestId)).toEqual({ status: "approved", deviceId: "dev1" });
    expect(m.info()).toEqual({ outcome: "approved" });
  });

  it("رمز منتهي: 410 بدون ما ينحسب فشل، وما فيه طلب ولا جهاز", async () => {
    const { m, added, secretOf, c } = manager();
    const secret = secretOf(m.start("https://h").url);
    c.advance(REMOTE_LIMITS.pairTtlMs + 1);
    const { spki } = await deviceKey();
    for (let i = 0; i < REMOTE_LIMITS.pairFailMax + 1; i++) expect((await m.submit({ secret, spki }, "1.1.1.1")).status).toBe(410);
    expect(m.info()).toEqual({ outcome: "expired" });
    expect(added).toEqual([]);
  });

  it("رمز مستخدم مرتين بعد ما انحسم الطلب: 403 ويُحسب فشل", async () => {
    const { m, secretOf } = manager();
    const secret = secretOf(m.start("https://h").url);
    const a = await deviceKey();
    const r = await m.submit({ secret, spki: a.spki }, "1.1.1.1");
    if (r.status !== 200) throw new Error("expected 200");
    m.decide(r.requestId, true);
    const b = await deviceKey();
    expect((await m.submit({ secret, spki: b.spki }, "2.2.2.2")).status).toBe(403);
  });

  it("سباق: محاولة ثانية بنفس الرمز والطلب معلّق = الطلب ينلغي وتحذير race", async () => {
    const { m, added, secretOf } = manager();
    const events: unknown[] = [];
    m.onChange((i) => events.push(i));
    const secret = secretOf(m.start("https://h").url);
    const attacker = await deviceKey();
    const mine = await deviceKey();
    const first = await m.submit({ secret, spki: attacker.spki, kind: "Attacker" }, "100.64.0.9");
    if (first.status !== 200) throw new Error("expected 200");
    const second = await m.submit({ secret, spki: mine.spki, kind: "Mine" }, "100.64.0.2");
    expect(second).toEqual({ status: 409, error: "race" });
    expect(m.poll(first.requestId)).toEqual({ status: "race" });
    expect(m.info()).toEqual({ outcome: "race" });
    expect(events.at(-1)).toEqual({ outcome: "race" });
    expect(() => m.decide(first.requestId, true)).toThrow();
    expect(added).toEqual([]);
  });

  it("رمز غلط: 403، والرفض من الكمبيوتر ما يضيف جهاز", async () => {
    const { m, added, secretOf } = manager();
    const secret = secretOf(m.start("https://h").url);
    const { spki } = await deviceKey();
    expect((await m.submit({ secret: "x".repeat(43), spki }, "1.1.1.1")).status).toBe(403);
    const r = await m.submit({ secret, spki }, "1.1.1.2");
    if (r.status !== 200) throw new Error("expected 200");
    m.decide(r.requestId, false);
    expect(m.poll(r.requestId)).toEqual({ status: "rejected" });
    expect(added).toEqual([]);
  });

  it("مفتاح غير صالح: 400 بدون ما ينحرق الرمز", async () => {
    const { m, secretOf } = manager();
    const secret = secretOf(m.start("https://h").url);
    expect((await m.submit({ secret, spki: "not-a-key" }, "1.1.1.1")).status).toBe(400);
    const { spki } = await deviceKey();
    expect((await m.submit({ secret, spki }, "1.1.1.1")).status).toBe(200);
  });

  it("الحد العام: 5 محاولات غلط من عناوين مختلفة تقفل الإقران وتلغي الرمز النشط", async () => {
    const { m, secretOf, c } = manager();
    const secret = secretOf(m.start("https://h").url);
    for (let i = 0; i < REMOTE_LIMITS.pairFailMax; i++) await m.submit({ secret: `wrong${i}` }, `10.0.0.${i}`);
    expect(m.info()).toMatchObject({ outcome: "locked" });
    const { spki } = await deviceKey();
    expect((await m.submit({ secret, spki }, "10.0.0.99")).status).toBe(429);
    expect(() => m.start("https://h")).toThrow(/مقفول/);
    c.advance(REMOTE_LIMITS.pairLockMs + 1);
    expect(m.start("https://h").url).toBeTruthy();
  });

  it("حد العنوان: 3 محاولات غلط من عنوان واحد تقفله هو بس", async () => {
    const { m, secretOf } = manager();
    const secret = secretOf(m.start("https://h").url);
    for (let i = 0; i < REMOTE_LIMITS.pairFailPerIpMax; i++) await m.submit({ secret: "wrong" }, "10.0.0.1");
    const { spki } = await deviceKey();
    expect((await m.submit({ secret, spki }, "10.0.0.1")).status).toBe(429);
    expect((await m.submit({ secret, spki }, "10.0.0.2")).status).toBe(200);
  });

  it("طلب ما انحسم خلال المهلة ينتهي", async () => {
    const { m, secretOf, c } = manager();
    const secret = secretOf(m.start("https://h").url);
    const { spki } = await deviceKey();
    const r = await m.submit({ secret, spki }, "1.1.1.1");
    if (r.status !== 200) throw new Error("expected 200");
    c.advance(REMOTE_LIMITS.pairDecisionTtlMs + 1);
    expect(m.poll(r.requestId)).toEqual({ status: "expired" });
    expect(() => m.decide(r.requestId, true)).toThrow();
  });

  it("رمز جديد يلغي الطلب المعلّق القديم", async () => {
    const { m, secretOf } = manager();
    const secret = secretOf(m.start("https://h").url);
    const { spki } = await deviceKey();
    const r = await m.submit({ secret, spki }, "1.1.1.1");
    if (r.status !== 200) throw new Error("expected 200");
    m.start("https://h");
    expect(m.poll(r.requestId)).toEqual({ status: "cancelled" });
  });
});

describe("ChallengeStore", () => {
  it("لمرة وحدة: الاستهلاك الثاني يفشل (replay)", () => {
    const s = new ChallengeStore(REMOTE_LIMITS);
    const ch = s.issue("1.1.1.1")!;
    expect(s.consume(ch)).toBe(true);
    expect(s.consume(ch)).toBe(false);
  });

  it("المنتهي يفشل", () => {
    const c = clock();
    const s = new ChallengeStore(REMOTE_LIMITS, c.now);
    const ch = s.issue("1.1.1.1")!;
    c.advance(REMOTE_LIMITS.challengeTtlMs + 1);
    expect(s.consume(ch)).toBe(false);
  });

  it("حد لكل عنوان: الأقدم ينشال، والعناوين الثانية ما تتأثر", () => {
    const s = new ChallengeStore({ ...REMOTE_LIMITS, challengesPerIp: 3, challengesTotal: 10 });
    const first = s.issue("1.1.1.1")!;
    for (let i = 0; i < 5; i++) s.issue("1.1.1.1");
    expect(s.countFor("1.1.1.1")).toBe(3);
    expect(s.consume(first)).toBe(false);
    expect(s.issue("2.2.2.2")).toBeTruthy();
  });

  it("الحد العام: لما يمتلي، طلب جديد ينرفض", () => {
    const s = new ChallengeStore({ ...REMOTE_LIMITS, challengesPerIp: 2, challengesTotal: 4 });
    for (const ip of ["a", "a", "b", "b"]) expect(s.issue(ip)).toBeTruthy();
    expect(s.issue("c")).toBeNull();
  });
});

describe("التوقيع", () => {
  it("توقيع WebCrypto صحيح يمر، والغلط أو لنص ثاني ما يمر", async () => {
    const k = await deviceKey();
    const sig = await k.sign(authMessage("ch", "pc:47317", "dev"));
    expect(verifyDeviceSignature(k.spki, "ch", "pc:47317", "dev", sig)).toBe(true);
    expect(verifyDeviceSignature(k.spki, "ch2", "pc:47317", "dev", sig)).toBe(false);
    expect(verifyDeviceSignature(k.spki, "ch", "evil:47317", "dev", sig)).toBe(false);
    expect(verifyDeviceSignature(k.spki, "ch", "pc:47317", "dev2", sig)).toBe(false);
    const other = await deviceKey();
    expect(verifyDeviceSignature(other.spki, "ch", "pc:47317", "dev", sig)).toBe(false);
    expect(verifyDeviceSignature(k.spki, "ch", "pc:47317", "dev", "AAAA")).toBe(false);
  });

  it("يرفض مفاتيح مو P-256", async () => {
    const rsa = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign"]);
    const spki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", rsa.publicKey)));
    expect(parseDeviceKey(spki)).toBeNull();
    const p384 = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, true, ["sign"]);
    expect(parseDeviceKey(toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", p384.publicKey))))).toBeNull();
  });

  it("فك البروتوكول الفرعي", () => {
    expect(parseDeviceProof(`${WS_DEVICE_PREFIX}d-1.c_2.s3`, WS_DEVICE_PREFIX)).toEqual({ deviceId: "d-1", challenge: "c_2", signature: "s3" });
    expect(parseDeviceProof(`${WS_DEVICE_PREFIX}d.c`, WS_DEVICE_PREFIX)).toBeNull();
    expect(parseDeviceProof(`${WS_DEVICE_PREFIX}d.c.s.x`, WS_DEVICE_PREFIX)).toBeNull();
    expect(parseDeviceProof(`${WS_DEVICE_PREFIX}d.c+.s`, WS_DEVICE_PREFIX)).toBeNull();
  });
});

describe("DeviceStore", () => {
  it("يحفظ المفتاح العام بس، ويرجع بعد إعادة التحميل، والسحب يحذفه", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "kecode-devices-"));
    const store = new DeviceStore(dir);
    const { spki } = await deviceKey();
    const d = store.add({ name: "جوالي", kind: "Android · Chrome", spki }, "100.64.0.2");
    const text = readFileSync(store.file, "utf8");
    expect(JSON.parse(text).devices[0]).toMatchObject({ id: d.id, spki, name: "جوالي", lastAddress: "100.64.0.2" });
    if (process.platform !== "win32") expect(statSync(store.file).mode & 0o777).toBe(0o600);
    expect(new DeviceStore(dir).get(d.id)?.spki).toBe(spki);
    store.rename(d.id, "  جوال‮الشغل\n ");
    expect(store.get(d.id)?.name).toBe("جوال الشغل");
    expect(store.remove(d.id)).toBe(true);
    expect(new DeviceStore(dir).list()).toEqual([]);
  });

  it("ملف تالف = بدون أجهزة", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "kecode-devices-"));
    writeFileSync(path.join(dir, "devices.json"), "{not json");
    expect(new DeviceStore(dir).list()).toEqual([]);
  });

  it("cleanName يشيل حروف التحكم والاتجاه", () => {
    expect(cleanName("a\u0000b‮c", "x")).toBe("a b c");
    expect(cleanName("", "fallback")).toBe("fallback");
  });
});
