import { expect, it, vi } from "vitest";
import type { BrowserConsoleEntry, BrowserRequest } from "@seework/shared";
import { consoleText, MAX_ENTRIES, PageLog, type LogUpdate } from "../src/browserLog.js";

/** أحداث DevTools مصنوعة: التجميع والتكرار والتحويلات والإخفاء */

function make(body = async () => "boom") {
  const got: LogUpdate[] = [];
  const log = new PageLog({ frame: "F", emit: (u) => got.push(u), body });
  const say = (type: string, ...values: unknown[]) => log.handle("Runtime.consoleAPICalled", { type, args: values.map((value) => ({ value })) });
  const request = (id: string, url: string, more: Record<string, unknown> = {}) => log.handle("Network.requestWillBeSent", { requestId: id, loaderId: "L", frameId: "F", type: "Fetch", timestamp: 1, request: { url, method: "GET" }, ...more });
  const all = (): { console: BrowserConsoleEntry[]; requests: BrowserRequest[] } => log.all();
  return { log, got, say, request, all };
}

it("يركّب نص console", () => {
  expect(consoleText([{ value: "%cHi %s, %d%%" }, { value: "color:red" }, { value: "Sara" }, { value: 5 }, { value: "end" }])).toBe("Hi Sara, 5% end");
  expect(consoleText([{ value: "a" }, { type: "object", description: "Object", preview: { properties: [{ name: "x", type: "number", value: "1" }, { name: "y", type: "string", value: "b" }], overflow: true } }])).toBe('a {x: 1, y: "b", …}');
  expect(consoleText([{ subtype: "error", description: "Error: no\n at f", preview: { properties: [] } }])).toBe("Error: no\n at f");
});

it("المتكرر ينعد، والقديم ينشال، والأسرار تنخفي", () => {
  const t = make();
  for (let i = 0; i < 3; i++) t.say("error", "same");
  t.say("clear");
  t.say("log", "Authorization: Bearer " + "abc123def456ghi789");
  const [first, second] = t.all().console;
  expect(first).toMatchObject({ level: "error", text: "same", count: 3 });
  expect(second!.text).not.toContain("abc123");
  for (let i = 0; i < MAX_ENTRIES + 5; i++) t.say("log", `n${i}`);
  expect(t.all().console).toHaveLength(MAX_ENTRIES);
});

it("الطلبات: نجاح وفشل وتحويلة وإلغاء، ورد الخطأ", async () => {
  const t = make();
  t.request("1", "http://localhost/api?token=" + "s3cr3tvalue");
  t.log.handle("Network.responseReceived", { requestId: "1", response: { status: 500 } });
  t.log.handle("Network.loadingFinished", { requestId: "1", timestamp: 1.25, encodedDataLength: 90 });
  t.request("2", "http://localhost/old");
  t.request("2", "http://localhost/new", { redirectResponse: { status: 302 }, timestamp: 2 });
  t.log.handle("Network.loadingFailed", { requestId: "2", errorText: "net::ERR_FAILED", corsErrorStatus: { corsError: "MissingAllowOriginHeader" }, timestamp: 3 });
  t.request("3", "http://localhost/x");
  t.log.handle("Network.loadingFailed", { requestId: "3", errorText: "net::ERR_ABORTED", canceled: true, timestamp: 3 });
  t.request("4", "data:text/plain,hi");
  await vi.waitFor(() => expect(t.all().requests[0]!.body).toBe("boom"));
  const [a, b, c, d, ...rest] = t.all().requests;
  expect(a).toMatchObject({ status: 500, ms: 250, size: 90, done: true });
  expect(a!.url).not.toContain("s3cr3t");
  expect([b!.url, b!.status, b!.done]).toEqual(["http://localhost/old", 302, true]);
  expect([c!.url, c!.error]).toEqual(["http://localhost/new", "CORS: MissingAllowOriginHeader"]);
  expect(d).toMatchObject({ canceled: true, done: true });
  expect(d!.error).toBeUndefined();
  expect(rest).toEqual([]);
});

it("صفحة جديدة تبدأ من جديد، والتحديث يوصل مجمّع", async () => {
  const t = make();
  t.say("log", "old");
  t.request("L", "http://localhost/", { type: "Document" });
  t.say("log", "new");
  await vi.waitFor(() => expect(t.got).toHaveLength(1));
  expect(t.got[0]).toMatchObject({ reset: true, console: [{ text: "new" }], requests: [{ url: "http://localhost/", type: "document" }] });
  // إطار داخل الصفحة ما يمسحها
  t.request("X", "http://localhost/frame", { type: "Document", frameId: "child", loaderId: "X" });
  expect(t.all().console).toHaveLength(1);
});
