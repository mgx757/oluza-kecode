import { createECDH, createPublicKey, randomBytes, verify } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { remoteAllowed, type PushPayload, type ServerEvent, type SessionInfo } from "@seework/shared";
import { describeRequest, PushNotifier, pushTiming } from "../src/remote/push.js";
import { createVapidKeys, encryptPush, parseSubscription, validVapid, vapidHeader, type PushResult } from "../src/remote/webPush.js";

const b = (s: string) => Buffer.from(s, "base64url");

function browserKeys() {
  const e = createECDH("prime256v1");
  e.generateKeys();
  return { p256dh: e.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
}
const subscription = (endpoint = "https://fcm.googleapis.com/fcm/send/abc") => ({ endpoint, expirationTime: null, keys: browserKeys() });

describe("تشفير Web Push", () => {
  it("يطابق مثال RFC 8291", () => {
    const body = encryptPush(
      { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
      Buffer.from("When I grow up, I want to be a watermelon"),
      { privateKey: b("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"), salt: b("DGv6ra1nlYgDCS1FRnbzlw") },
    );
    expect(body.toString("base64url")).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });

  it("توقيع VAPID صالح ومحدد بخدمة الإشعارات، وبدون أي بيانات شخصية", () => {
    const keys = createVapidKeys();
    expect(validVapid(keys)).toBe(true);
    expect(validVapid({ ...keys, publicKey: createVapidKeys().publicKey })).toBe(false);
    const header = vapidHeader("https://web.push.apple.com/abc/def", keys, 1_000_000);
    const [, h, p, sig, k] = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header)!;
    expect(k).toBe(keys.publicKey);
    expect(JSON.parse(b(p!).toString())).toEqual({ aud: "https://web.push.apple.com", exp: 1000 + 12 * 3600, sub: "mailto:seework@example.com" });
    const raw = b(k!);
    const pub = createPublicKey({ key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") }, format: "jwk" });
    expect(verify("sha256", Buffer.from(`${h}.${p}`), { key: pub, dsaEncoding: "ieee-p1363" }, b(sig!))).toBe(true);
  });

  it("يقبل خدمات الإشعارات المعروفة بس", () => {
    for (const ok of ["https://fcm.googleapis.com/x", "https://web.push.apple.com/x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://db5p.notify.windows.com/w/?token=x"]) expect(parseSubscription(subscription(ok)), ok).not.toBeNull();
    for (const bad of ["http://fcm.googleapis.com/x", "https://127.0.0.1/x", "https://fcm.googleapis.com.evil.com/x", "https://evilpush.apple.com.x/x", "https://xpush.apple.com/x", "https://fcm.googleapis.com:8443/x", "https://u:p@fcm.googleapis.com/x", "file:///c:/x", "x"])
      expect(parseSubscription(subscription(bad)), bad).toBeNull();
    expect(parseSubscription(null)).toBeNull();
    expect(parseSubscription({ ...subscription(), keys: { p256dh: "x", auth: "y" } })).toBeNull();
  });
});

const tool = (input: Record<string, unknown>, id = "r1"): ServerEvent => ({ type: "tool-request", sessionId: "s1", request: { id, tool: "Bash", input } });
const edit: ServerEvent = { type: "edit-request", sessionId: "s1", edit: { id: "r1", tool: "Edit", filePath: "src/a.ts", before: "a", after: "b" } };

describe("وصف الطلب", () => {
  const complete = (input: Record<string, unknown>) => describeRequest(tool(input), "en", "C:/p")!.complete;
  it("الموافقة من الإشعار للأمر المعروض كامل بس", () => {
    expect(describeRequest(tool({ command: "pnpm test", description: "Run tests" }), "en", "C:/p")).toEqual({ text: "Run: pnpm test (Run tests)", complete: true });
    expect(complete({ command: "pnpm test", cwd: "C:/p" })).toBe(true);
    expect(complete({ command: "pnpm test", cwd: "C:/other" })).toBe(false);
    expect(complete({ command: "x".repeat(400) })).toBe(false);
    expect(complete({ command: "echo hi\nrm -rf /" })).toBe(false);
    expect(complete({ command: "echo \u202ehi" })).toBe(false);
    expect(complete({ command: "pnpm test", dangerouslyDisableSandbox: true })).toBe(false);
    expect(complete({ url: "https://x" })).toBe(false);
    expect(complete({ command: "" })).toBe(false);
  });
  it("التعديل محتواه ما ينعرض، فما ينفع يتوافق عليه من الإشعار", () => {
    expect(describeRequest(edit, "en", "C:/p")).toEqual({ text: "Edit: src/a.ts", complete: false });
  });
});

describe("PushNotifier", () => {
  const saved = { ...pushTiming };
  let dir: string;
  let sent: { endpoint: string; payload: PushPayload }[];
  let result: PushResult;
  let authorized: Set<string>;
  let decisions: string[];
  let waiting: Set<string>;
  let info: SessionInfo;
  let push: PushNotifier;

  const make = () =>
    new PushNotifier({
      dir,
      authorized: (id) => authorized.has(id),
      session: (id) =>
        id === "s1"
          ? {
              info: () => info,
              waiters: waiting,
              approve: (r) => void (waiting.delete(r), decisions.push(`approve ${r}`)),
              reject: (r) => void (waiting.delete(r), decisions.push(`reject ${r}`)),
            }
          : undefined,
      send: async (s, payload) => {
        sent.push({ endpoint: s.endpoint, payload: payload as PushPayload });
        return result;
      },
    });
  const wait = (ms = 40) => new Promise((r) => setTimeout(r, ms));
  const subscribe = (device: string, actions = false, endpoint?: string) => push.command({ type: "push-subscribe", subscription: subscription(endpoint ?? `https://fcm.googleapis.com/fcm/send/${device}`), lang: "en", actions }, device);
  const session = (patch: Partial<SessionInfo>) => {
    info = { ...info, ...patch };
    push.onEvent({ type: "session", session: info });
  };

  beforeEach(() => {
    Object.assign(pushTiming, { requestDelayMs: 10, settleMs: 10, minWorkMs: 0, actionTtlMs: 60_000 });
    dir = mkdtempSync(path.join(os.tmpdir(), "seework-push-"));
    sent = [];
    result = { ok: true };
    authorized = new Set(["d1", "d2"]);
    decisions = [];
    waiting = new Set(["r1"]);
    info = { id: "s1", engine: "codex", cwd: "C:/p", status: "idle", workspace: { originalDir: "C:/work/shop" } } as unknown as SessionInfo;
    push = make();
  });
  afterEach(() => {
    push.stop();
    Object.assign(pushTiming, saved);
    rmSync(dir, { recursive: true, force: true });
  });

  it("كل جهاز يدير اشتراكه بس، والاشتراك والمفتاح يبقون بعد إعادة التشغيل", async () => {
    await expect(push.command({ type: "push-get" }, undefined)).rejects.toThrow();
    const first = await push.command({ type: "push-get" }, "d1");
    expect(first).toMatchObject({ subscribed: false, actions: false });
    expect(await subscribe("d1", true)).toMatchObject({ subscribed: true, actions: true });
    expect(await push.command({ type: "push-get" }, "d2")).toMatchObject({ subscribed: false });
    push.stop();
    push = make();
    expect(await push.command({ type: "push-get" }, "d1")).toEqual({ ...first, subscribed: true, actions: true });
    await push.command({ type: "push-unsubscribe" }, "d1");
    expect(readFileSync(path.join(dir, "push.json"), "utf8")).not.toContain("fcm.googleapis.com");
  });

  it("المفتاح ينحفظ قبل ما يشترك عليه الجوال، وبدون أي جوال ما ينكتب ملف", async () => {
    push.onEvent(tool({ command: "ls" }));
    await wait();
    expect(existsSync(path.join(dir, "push.json"))).toBe(false);
    await push.command({ type: "push-get" }, "d1");
    expect(existsSync(path.join(dir, "push.json"))).toBe(true);
  });

  it("طلب ينتظر يوصل، واللي ينحل بسرعة من الكمبيوتر ما يوصل", async () => {
    await subscribe("d1");
    push.onEvent(tool({ command: "ls" }));
    push.onEvent({ type: "approval-resolved", sessionId: "s1", id: "r1", approved: true });
    await wait();
    expect(sent).toEqual([]);
    push.onEvent(tool({ command: "ls" }));
    await wait();
    expect(sent.map((s) => s.payload)).toEqual([{ title: "Codex · shop", tag: "seework-s1", sessionId: "s1", body: "Needs your approval\nRun: ls" }]);
  });

  it("زر الموافقة لمرة وحدة، وللطلب نفسه بس", async () => {
    await subscribe("d1", true);
    push.onEvent(tool({ command: "ls" }));
    await wait();
    const { action } = sent[0]!.payload;
    expect(action).toMatchObject({ approve: "Approve", reject: "Reject" });
    expect(await push.act("wrong", true)).toBe(false);
    expect(await push.act(action!.token, "yes")).toBe(false);
    expect(await push.act(action!.token, true)).toBe(true);
    expect(await push.act(action!.token, true)).toBe(false);
    expect(decisions).toEqual(["approve r1"]);
  });

  it("التعديل: رفض بس، ومحاولة الموافقة عليه برمزه تنرفض", async () => {
    await subscribe("d1", true);
    push.onEvent(edit);
    await wait();
    const { action } = sent[0]!.payload;
    expect(action!.approve).toBeUndefined();
    expect(await push.act(action!.token, true)).toBe(false);
    expect(decisions).toEqual([]);
    push.onEvent(edit);
    await wait();
    expect(await push.act(sent[1]!.payload.action!.token, false)).toBe(true);
    expect(decisions).toEqual(["reject r1"]);
  });

  it("الزر ما يشتغل بعد انتهاء مدته أو انحلال الطلب أو سحب الجهاز", async () => {
    await subscribe("d1", true);
    const token = async () => {
      push.onEvent(tool({ command: "ls" }));
      await wait();
      return sent.at(-1)!.payload.action!.token;
    };
    pushTiming.actionTtlMs = -1;
    expect(await push.act(await token(), true)).toBe(false);
    pushTiming.actionTtlMs = 60_000;
    let t = await token();
    push.onEvent({ type: "approval-resolved", sessionId: "s1", id: "r1", approved: false });
    expect(await push.act(t, true)).toBe(false);
    t = await token();
    waiting.clear();
    expect(await push.act(t, true)).toBe(false);
    waiting.add("r1");
    t = await token();
    authorized.delete("d1");
    expect(await push.act(t, true)).toBe(false);
    authorized.add("d1");
    t = await token();
    push.forget("d1");
    expect(await push.act(t, true)).toBe(false);
    expect(decisions).toEqual([]);
  });

  it("نهاية الشغل مرة وحدة بعد كل الأدوار والفحوص والإصلاح", async () => {
    await subscribe("d1");
    session({ status: "running" });
    session({ status: "idle", fix: { round: 1, max: 3 } });
    await wait();
    session({ status: "running" });
    session({ status: "idle", fix: undefined });
    session({ status: "running" });
    await wait();
    expect(sent).toEqual([]);
    session({ status: "idle", limitHit: "time" });
    session({ status: "idle" });
    await wait();
    expect(sent.map((s) => s.payload.body)).toEqual(["Stopped at the cost or time limit."]);
  });

  it("نتيجة فحوص طلب الدمج توصل بوسمها، فما تمسح إشعار نهاية الشغل", async () => {
    await subscribe("d1");
    push.prChecks(info, "failed");
    push.prChecks(info, "passed");
    await wait();
    expect(sent.map((s) => [s.payload.tag, s.payload.body])).toEqual([["seework-pr-s1", "Pull request checks failed."], ["seework-pr-s1", "Pull request checks passed."]]);
    push.stop();
    push.prChecks(info, "failed");
    expect(sent).toHaveLength(2);
  });

  it("شغل قصير ما ينبّه، والمعلّق ينبّه مرة", async () => {
    await subscribe("d1");
    pushTiming.minWorkMs = 60_000;
    session({ status: "running" });
    session({ status: "running", quietSince: 1 });
    session({ status: "running", quietSince: 1 });
    session({ status: "idle", quietSince: undefined });
    await wait();
    expect(sent.map((s) => s.payload.body)).toEqual(["May be stuck: nothing from the agent for a while."]);
  });

  it("جهاز غير مصرّح ما يوصله شي، واشتراك منتهي ينحذف", async () => {
    await subscribe("d1");
    await subscribe("d2");
    authorized.delete("d2");
    result = { ok: false, gone: true, status: 410 };
    push.onEvent(tool({ command: "ls" }));
    await wait();
    expect(sent.map((s) => s.endpoint)).toEqual(["https://fcm.googleapis.com/fcm/send/d1"]);
    expect(await push.command({ type: "push-get" }, "d1")).toMatchObject({ subscribed: false });
    expect(await push.command({ type: "push-get" }, "d2")).toMatchObject({ subscribed: true });
  });

  it("فشل الحفظ وقت حذف الاشتراك ما يرمي", async () => {
    await subscribe("d1");
    rmSync(dir, { recursive: true, force: true });
    writeFileSync(dir, "");
    expect(() => push.forget("d1")).not.toThrow();
    push.onEvent(tool({ command: "ls" }));
    await wait();
    expect(sent).toEqual([]);
    await expect(subscribe("d1")).rejects.toThrow();
  });

  it("نفس المتصفح انربط من جديد: إشعار واحد بس", async () => {
    await subscribe("d1", false, "https://fcm.googleapis.com/fcm/send/same");
    await subscribe("d2", false, "https://fcm.googleapis.com/fcm/send/same");
    push.onEvent(tool({ command: "ls" }));
    await wait();
    expect(sent).toHaveLength(1);
  });
});

it("أوامر الإشعارات مسموحة من الجوال", () => {
  for (const type of ["push-get", "push-subscribe", "push-unsubscribe", "push-test"]) expect(remoteAllowed({ type }), type).toBe(true);
});
