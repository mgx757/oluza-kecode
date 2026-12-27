import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { RELEASES_REPO, isAllowedReleaseUrl } from "@seework/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdaterState } from "../src/updateModel";

type Signature = { status: string; subject: string; timestamped: boolean };
type Updater = {
  state(): UpdaterState;
  download(request: unknown): Promise<UpdaterState>;
  install(): Promise<UpdaterState>;
  cancel(): void;
  launchPending(): boolean;
};
const require = createRequire(import.meta.url);
const mod = require("../../desktop/updater.cjs") as {
  createUpdater(deps: Record<string, unknown>): Updater;
  installerUrl(version: string): string;
  isNewer(version: string, current: string): boolean;
  updateMessage(version: string, sha256: string): Buffer;
  readSignature(file: string): Promise<Signature>;
};

const BODY = Buffer.alloc(300_000, "seework");
const SHA = createHash("sha256").update(BODY).digest("hex");
const KEYS = generateKeyPairSync("ed25519");
const PUBLIC = KEYS.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const sigFor = (version = "0.3.0", sha = SHA, key = KEYS.privateKey) => sign(null, mod.updateMessage(version, sha), key).toString("base64");
const signed = (subject = "CN=SeeWork"): Signature => ({ status: "Valid", subject, timestamped: true });
const unsigned: Signature = { status: "NotSigned", subject: "", timestamped: false };

let root: string;
let dir: string;
let server: Server | undefined;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "seework-updater-"));
  dir = path.join(root, "update");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  server?.closeAllConnections();
  await new Promise((r) => (server ? server.close(r) : r(null)));
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

/** خادم حقيقي مكان GitHub: نفس مسار التنزيل بس */
async function make({ sig = sigFor(), ...over }: Record<string, unknown> & { sig?: string | null } = {}, respond?: Parameters<typeof createServer>[1]) {
  server = createServer(respond ?? ((_req, res) => res.writeHead(200, { "content-length": BODY.length }).end(BODY)));
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const asked: string[] = [];
  const states: UpdaterState[] = [];
  const quit = vi.fn();
  const run = vi.fn(() => ({ on: vi.fn(), unref: vi.fn() }));
  const signature = vi.fn(async (file: string) => (file === "app.exe" ? unsigned : signed()));
  const updater = mod.createUpdater({
    supported: true, publicKey: PUBLIC, currentVersion: "0.2.0", currentExe: "app.exe", dir, quit, run, signature,
    onState: (s: UpdaterState) => states.push(s),
    fetch: (url: string, init: RequestInit) => (asked.push(url), url.endsWith(".sig") ? Promise.resolve(new Response(sig ?? "", { status: sig === null ? 404 : 200 })) : fetch(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/`, init)),
    ...over,
  });
  return { updater, asked, states, quit, run, signature };
}
const file = () => path.join(dir, "SeeWork-Setup.exe");

describe("التحديث من داخل تطبيق ويندوز", () => {
  it("ينزّل من مستودع الإصدارات، يتحقق، ويشغّل المثبّت بعد الخروج بس", async () => {
    const t = await make();
    expect(await t.updater.download({ version: "0.3.0", sha256: SHA })).toEqual({ phase: "ready", version: "0.3.0" });
    const url = `https://github.com/${RELEASES_REPO}/releases/download/v0.3.0/SeeWork-Setup.exe`;
    expect(t.asked).toEqual([`${url}.sig`, url]);
    expect(isAllowedReleaseUrl(url)).toBe(true);
    expect(readFileSync(file()).equals(BODY)).toBe(true);
    expect([...new Set(t.states.map((s) => s.phase))]).toEqual(["downloading", "verifying", "ready"]);
    expect(t.updater.launchPending()).toBe(false);
    await t.updater.install();
    expect(t.quit).toHaveBeenCalledOnce();
    expect(t.run).not.toHaveBeenCalled();
    expect(t.updater.launchPending()).toBe(true);
    expect(t.run).toHaveBeenCalledWith(file(), ["--updated", "/S", "--force-run"], { detached: true, stdio: "ignore" });
  });

  it("بصمة مختلفة، أو توقيع غير صالح، أو جهة ثانية: ينحذف الملف وما يتشغّل", async () => {
    const cases: [Record<string, unknown>, string, string][] = [
      // ملف غير اللي توقّع، وبدون توقيع SeeWork، وبتوقيع إصدار ثاني، وبمفتاح ثاني
      [{ sig: sigFor("0.3.0", "a".repeat(64)) }, "a".repeat(64), "checksum"],
      [{ sig: null }, SHA, "signature"],
      [{ sig: "nope" }, SHA, "signature"],
      [{ sig: sigFor("0.2.9") }, SHA, "signature"],
      [{ sig: sigFor("0.3.0", SHA, generateKeyPairSync("ed25519").privateKey) }, SHA, "signature"],
      // النسخة الحالية عليها شهادة ويندوز: الجديدة لازم مثلها
      [{ signature: async (f: string) => (f === "app.exe" ? signed() : unsigned) }, SHA, "signature"],
      [{ signature: async (f: string) => (f === "app.exe" ? signed() : { ...signed(), status: "HashMismatch" }) }, SHA, "signature"],
      [{ signature: async (f: string) => (f === "app.exe" ? signed() : { ...signed(), timestamped: false }) }, SHA, "signature"],
      [{ signature: async () => Promise.reject(new Error("powershell")) }, SHA, "signature"],
      [{ signature: async (f: string) => signed(f === "app.exe" ? "CN=SeeWork" : "CN=Other") }, SHA, "publisher"],
    ];
    for (const [over, sha256, error] of cases) {
      const t = await make(over);
      expect(await t.updater.download({ version: "0.3.0", sha256 })).toEqual({ phase: "error", version: "0.3.0", error });
      expect(existsSync(file())).toBe(false);
      await t.updater.install();
      expect([t.quit.mock.calls.length, t.updater.launchPending()]).toEqual([0, false]);
      server!.closeAllConnections();
      await new Promise((r) => server!.close(r));
      server = undefined;
    }
  });

  it("ملف تغيّر بعد التنزيل ما يتشغّل", async () => {
    const t = await make();
    await t.updater.download({ version: "0.3.0", sha256: SHA });
    writeFileSync(file(), "other");
    expect(await t.updater.install()).toMatchObject({ phase: "error", error: "checksum" });
    expect([t.quit.mock.calls.length, t.updater.launchPending()]).toEqual([0, false]);
  });

  it("إصدار أقدم أو صيغة غلط أو نسخة تطوير: ما يطلب شي من الشبكة", async () => {
    const t = await make();
    for (const version of ["0.2.0", "0.1.9", "../x", "0.3.0/../../evil", "0.3.0-beta", "0.3.0-beta.1/../x", "0.2.0-beta.9", ""]) {
      expect(await t.updater.download({ version, sha256: SHA })).toMatchObject({ phase: "error", error: "unsupported" });
    }
    expect(await t.updater.download({ version: "0.3.0" })).toMatchObject({ error: "checksum" });
    expect(t.asked).toEqual([]);
    expect([mod.isNewer("0.10.0", "0.9.9"), mod.isNewer("1.0.0", "1.0.0-beta.1"), mod.isNewer("1.0.0", "1.0.0")]).toEqual([true, true, false]);
    // التجريبي: الرقم يتقارن كرقم، وbeta قبل rc قبل النهائي
    expect([mod.isNewer("1.0.0-beta.10", "1.0.0-beta.9"), mod.isNewer("1.0.0-rc.1", "1.0.0-beta.20"), mod.isNewer("1.0.0-beta.9", "1.0.0-beta.10"), mod.isNewer("1.0.0-beta.1", "1.0.0")]).toEqual([true, true, false, false]);
    mkdirSync(dir, { recursive: true });
    const dev = mod.createUpdater({ supported: false, currentVersion: "0.2.0", currentExe: "app.exe", dir, quit: () => {} });
    expect(await dev.download({ version: "0.3.0", sha256: SHA })).toMatchObject({ error: "unsupported" });
    expect(existsSync(dir)).toBe(true);
  });

  it("الشبكة: صفحة مفقودة، وانقطاع في النص، وتوقف بدون بيانات، وملف كبير", async () => {
    const answers: [Parameters<typeof createServer>[1], Record<string, unknown>, string][] = [
      [(_q, r) => r.writeHead(404).end(), {}, "network"],
      [(_q, r) => (r.writeHead(200, { "content-length": BODY.length }), r.write(BODY.subarray(0, 1000)), setTimeout(() => r.destroy(), 50)), {}, "network"],
      [(_q, r) => (r.writeHead(200, { "content-length": BODY.length }), r.write(BODY.subarray(0, 1000))), { idleMs: 200 }, "network"],
      [undefined, { maxBytes: 1000 }, "size"],
      [(_q, r) => r.writeHead(200).end(BODY), { maxBytes: 1000 }, "size"],
    ];
    for (const [respond, over, error] of answers) {
      const t = await make(over, respond);
      expect(await t.updater.download({ version: "0.3.0", sha256: SHA })).toMatchObject({ phase: "error", error });
      expect(existsSync(dir)).toBe(false);
      server!.closeAllConnections();
      await new Promise((r) => server!.close(r));
      server = undefined;
    }
  });

  it("إيقاف التنزيل يرجعه للبداية، وينزّل مرة ثانية", async () => {
    let slow = true;
    const t = await make({}, (_q, r) => {
      r.writeHead(200, { "content-length": BODY.length });
      if (slow) r.write(BODY.subarray(0, 1000));
      else r.end(BODY);
    });
    const first = t.updater.download({ version: "0.3.0", sha256: SHA });
    await vi.waitFor(() => expect(t.states.some((s) => s.received)).toBe(true));
    expect((await t.updater.download({ version: "0.3.0", sha256: SHA })).phase).toBe("downloading");
    t.updater.cancel();
    expect(await first).toEqual({ phase: "idle" });
    slow = false;
    expect((await t.updater.download({ version: "0.3.0", sha256: SHA })).phase).toBe("ready");
  });

  it("سكربت التوقيع: يكتب توقيع يقبله التطبيق، ويرفض مفتاح غير اللي داخله", () => {
    const exe = path.join(root, "SeeWork-Setup.exe");
    writeFileSync(exe, BODY);
    const run = (env: Record<string, string>) => execFileSync(process.execPath, [path.join(__dirname, "../../../scripts/sign-update.mjs"), "0.3.0", exe], { env: { ...process.env, ...env }, encoding: "utf8", stdio: "pipe" });
    const pem = KEYS.privateKey.export({ type: "pkcs8", format: "pem" }) as string;
    expect(() => run({ UPDATE_SIGNING_KEY: pem })).toThrow();
    expect(existsSync(`${exe}.sig`)).toBe(false);
    expect(run({ UPDATE_SIGNING_KEY: pem, UPDATE_PUBLIC_KEY: PUBLIC }).trim()).toBe(SHA);
    expect(verify(null, mod.updateMessage("0.3.0", SHA), KEYS.publicKey, Buffer.from(readFileSync(`${exe}.sig`, "utf8"), "base64"))).toBe(true);
  });

  it.runIf(process.platform === "win32")("توقيع ويندوز الحقيقي: ملف نظام موقّع، وملف بدون توقيع", async () => {
    const plain = path.join(root, "ملف ' بدون توقيع.exe");
    writeFileSync(plain, "MZ");
    const system = await mod.readSignature(path.join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"));
    expect(system).toMatchObject({ status: "Valid", timestamped: true });
    expect(system.subject).toContain("Microsoft");
    expect((await mod.readSignature(plain)).status).not.toBe("Valid");
  }, 60_000);
});
