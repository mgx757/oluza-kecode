import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ServerEvent } from "@seework/shared";
import { Logger, setLogger } from "../src/log.js";
import { INITIAL_ENV, PICK_SCRIPT, checkPickFolder, createNativePicker, type PickChild, type PickSpawn } from "../src/nativeFolder.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";

/** عملية ابن وهمية: نتحكم بمخرجاتها وإغلاقها */
class FakeChild extends EventEmitter implements PickChild {
  stdout = new EventEmitter() as unknown as PickChild["stdout"];
  stderr = new EventEmitter() as unknown as PickChild["stderr"];
  killed = false;
  kill() {
    this.killed = true;
    this.emit("close", null);
  }
  say(out: string, code = 0) {
    (this.stdout as unknown as EventEmitter).emit("data", Buffer.from(out));
    this.emit("close", code);
  }
}
function fakeSpawn() {
  const calls: { cmd: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
  const children: FakeChild[] = [];
  const spawn: PickSpawn = (cmd, args, o) => {
    calls.push({ cmd, args, env: o.env });
    const c = new FakeChild();
    children.push(c);
    return c;
  };
  return { spawn, calls, children };
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "seework-native-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("pick-folder-native: التحقق من الأمر", () => {
  it("يقبل بدون initial أو بنص معقول، ويرفض غير النص والطويل", () => {
    expect(checkPickFolder({ type: "pick-folder-native" })).toBeNull();
    expect(checkPickFolder({ type: "pick-folder-native", initial: "C:\\x" })).toBeNull();
    expect(checkPickFolder({ type: "pick-folder-native", initial: 5 })).toBeTruthy();
    expect(checkPickFolder({ type: "pick-folder-native", initial: "a".repeat(2000) })).toBeTruthy();
    expect(checkPickFolder({ type: "pick-folder-native", initial: "a\0b" })).toBeTruthy();
  });
});

describe("نافذة اختيار المجلد الأصلية", () => {
  it("غير ويندوز: ما نشغّل شي، ونرجّع error ليفتح الاحتياطي", async () => {
    const f = fakeSpawn();
    const r = await createNativePicker({ platform: "linux", spawn: f.spawn })(dir);
    expect(r.path).toBeNull();
    expect(r.error).toBeTruthy();
    expect(f.calls).toHaveLength(0);
  });

  it("ويندوز: PowerShell -NoProfile -STA بسكربت مشفّر ثابت، والمجلد الابتدائي بمتغير بيئة فقط", async () => {
    const f = fakeSpawn();
    const pick = createNativePicker({ platform: "win32", spawn: f.spawn });
    const p = pick(dir);
    const call = f.calls[0];
    expect(call.cmd).toBe("powershell.exe");
    expect(call.args).toEqual(expect.arrayContaining(["-NoProfile", "-STA", "-EncodedCommand"]));
    // لا يظهر المسار في سطر الأوامر، ويصل عبر البيئة
    expect(call.args.join(" ")).not.toContain(dir);
    expect(call.env[INITIAL_ENV]).toBe(path.resolve(dir));
    expect(Buffer.from(call.args.at(-1)!, "base64").toString("utf16le")).toBe(PICK_SCRIPT);
    expect(PICK_SCRIPT).toContain("IFileDialog");
    expect(PICK_SCRIPT).toContain("0x20"); // FOS_PICKFOLDERS
    f.children[0].say(`PATH:${dir}`);
    expect(await p).toEqual({ path: dir });
  });

  it("مجلد ابتدائي غير موجود يُتجاهل، والإلغاء يرجّع null بدون error", async () => {
    const f = fakeSpawn();
    const pick = createNativePicker({ platform: "win32", spawn: f.spawn });
    const p = pick(path.join(dir, "ما-موجود"));
    expect(f.calls[0].env[INITIAL_ENV]).toBeUndefined();
    f.children[0].say("CANCEL");
    expect(await p).toEqual({ path: null });
  });

  it("مسار مرجَّع غير موجود أو مخرجات غريبة = error", async () => {
    const f = fakeSpawn();
    const pick = createNativePicker({ platform: "win32", spawn: f.spawn });
    let p = pick();
    f.children[0].say(`PATH:${path.join(dir, "x")}`);
    expect((await p).error).toBeTruthy();
    p = pick();
    f.children[1].say("", 1);
    expect((await p).error).toBeTruthy();
  });

  it("نافذة وحدة بوقت واحد، وتنفتح من جديد بعد ما تنتهي", async () => {
    const f = fakeSpawn();
    const pick = createNativePicker({ platform: "win32", spawn: f.spawn });
    const first = pick();
    const second = await pick();
    expect(second.error).toBeTruthy();
    expect(f.calls).toHaveLength(1);
    f.children[0].say("CANCEL");
    await first;
    const third = pick();
    expect(f.calls).toHaveLength(2);
    f.children[1].say("CANCEL");
    await third;
  });

  it("المهلة: نقتل العملية ونرجّع error", async () => {
    const f = fakeSpawn();
    const r = await createNativePicker({ platform: "win32", spawn: f.spawn, timeoutMs: 20 })();
    expect(f.children[0].killed).toBe(true);
    expect(r.error).toContain("مهلة");
  });

  it("فشل تشغيل PowerShell نفسه = error", async () => {
    const spawn: PickSpawn = () => {
      throw new Error("ENOENT");
    };
    const r = await createNativePicker({ platform: "win32", spawn })();
    expect(r.error).toContain("ENOENT");
  });
});

describe("pick-folder-native عبر الخادم", () => {
  let handle: ServerHandle | undefined;
  let dataDir: string;
  let logDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-nat-data-"));
    logDir = mkdtempSync(path.join(os.tmpdir(), "seework-nat-log-"));
    process.env.SEEWORK_DATA_DIR = dataDir;
    setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
  });
  afterEach(async () => {
    await handle?.stop();
    handle = undefined;
    setLogger(null);
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(logDir, { recursive: true, force: true });
  });

  async function run(cmd: Record<string, unknown>, nativePicker: (i?: string) => Promise<{ path: string | null; error?: string }>) {
    handle = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [], createAdapter: () => new FakeAdapter(), nativePicker });
    const ws = new WebSocket(`ws://127.0.0.1:${handle.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + handle.token]);
    const got: ServerEvent[] = [];
    ws.on("message", (m) => got.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.once("open", r));
    for (let i = 0; i < 200 && !got.some((e) => e.type === "sync"); i++) await new Promise((r) => setTimeout(r, 25));
    ws.send(JSON.stringify(cmd));
    for (let i = 0; i < 200 && !got.some((e) => e.type === "native-folder" || e.type === "error"); i++) await new Promise((r) => setTimeout(r, 25));
    ws.close();
    return got.find((e) => e.type === "native-folder" || e.type === "error");
  }

  it("يمرّر initial للفاتح ويرد native-folder بالمسار", async () => {
    let seen: string | undefined;
    const e = await run({ type: "pick-folder-native", initial: dir }, async (i) => ((seen = i), { path: dir }));
    expect(seen).toBe(dir);
    expect(e).toEqual({ type: "native-folder", path: dir });
  });

  it("الفشل (مثل غير ويندوز) يرجع error ليفتح الاحتياطي", async () => {
    const e = await run({ type: "pick-folder-native" }, createNativePicker({ platform: "linux" }));
    expect(e).toMatchObject({ type: "native-folder", path: null });
    expect((e as { error?: string }).error).toBeTruthy();
  });

  it("أمر غير صالح يُرفض ولا يفتح نافذة", async () => {
    let called = false;
    const e = await run({ type: "pick-folder-native", initial: 5 }, async () => ((called = true), { path: null }));
    expect(e?.type).toBe("error");
    expect(called).toBe(false);
  });
});
