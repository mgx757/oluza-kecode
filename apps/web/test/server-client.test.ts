import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WS_RESUME_PROTOCOL, type ServerEvent } from "@seework/shared";
import { createServerClient } from "../src/serverClient";

/** الاتصال بدون React: خادم وهمي يستقبل الأوامر ويرسل الأحداث */
class FakeSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: { type: string; [k: string]: unknown }[] = [];
  onopen: (() => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  constructor(readonly url: string, readonly protocols: string[]) {
    FakeSocket.all.push(this);
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close() {
    this.readyState = 3;
    this.onclose?.({});
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  event(e: unknown) {
    this.onmessage?.({ data: JSON.stringify(e as ServerEvent) });
  }
}

let stop: () => void;
let client: ReturnType<typeof createServerClient>;
const latest = async (n: number) => {
  await vi.waitFor(() => expect(FakeSocket.all).toHaveLength(n));
  return FakeSocket.all[n - 1]!;
};
beforeEach(() => {
  FakeSocket.all = [];
  const page = { addEventListener: () => {}, removeEventListener: () => {} };
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("window", { ...page, seework: { token: "t" } });
  vi.stubGlobal("document", { ...page, visibilityState: "visible", documentElement: { lang: "ar" } });
  vi.stubGlobal("navigator", { onLine: true });
  client = createServerClient();
  stop = client.start();
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("الاتصال بالخادم بدون React", () => {
  it("يتصل بالرمز، ويبلّغ المشتركين بلقطة جديدة لكل تغيير", async () => {
    const ws = await latest(1);
    expect(ws.protocols).toContain(WS_RESUME_PROTOCOL);
    const seen: boolean[] = [];
    const off = client.subscribe(() => seen.push(client.snapshot().connected));
    const before = client.snapshot();
    ws.open();
    expect(client.snapshot().connected).toBe(true);
    expect(before.connected).toBe(false);
    ws.event({ type: "sync", sessionIds: [], epoch: "a" });
    expect(ws.sent).toContainEqual({ type: "resume", sessions: [] });
    off();
    const count = seen.length;
    ws.event({ type: "preferences", prefs: { language: "ar" } });
    expect(client.snapshot().preferences).toEqual({ language: "ar" });
    expect(seen).toHaveLength(count);
  });

  it("الأمر ما ينرسل والاتصال مقفول، والقرار ينتظر في الصندوق وما يتكرر", async () => {
    const ws = await latest(1);
    expect(client.actions.send({ type: "check-engines" })).toBe(false);
    expect(client.actions.send({ type: "approve", sessionId: "s", id: "r1" })).toBe(true);
    expect(client.actions.send({ type: "approve", sessionId: "s", id: "r1" })).toBe(false);
    expect(client.snapshot().outbox).toHaveLength(1);
    ws.open();
    expect(client.actions.send({ type: "check-engines" })).toBe(true);
    expect(client.snapshot().checking).toBe(true);
  });

  it("حذف انقطع قبل تأكيده: المحادثة ترجع للقائمة مع السبب", async () => {
    const ws = await latest(1);
    ws.open();
    client.actions.deleteSession("s1");
    expect(client.snapshot().deleting).toEqual({ s1: true });
    ws.close();
    expect(client.snapshot()).toMatchObject({ connected: false, deleting: {}, connection: { state: "reconnecting" } });
    expect(client.snapshot().lastError?.message).toBeTruthy();
  });

  it("بعد الانقطاع يعيد الاتصال، وبعد الإيقاف ما يعيده", async () => {
    (await latest(1)).open();
    vi.useFakeTimers();
    FakeSocket.all[0]!.close();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(FakeSocket.all.length).toBeGreaterThan(1);
    stop();
    const count = FakeSocket.all.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(count);
  });
});
