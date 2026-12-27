import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ServerStartError, startServer, versionMessage, versionTimeoutMessage } from "../src/engines/opencode-process.js";
import { Logger, scope, setLogger } from "../src/log.js";

// opencode وهمي: سكربت node يمثّل `opencode --version` (ما فيه OpenCode حقيقي ولا نلمس أي عملية غير اللي شغّلناها)
let dir: string;
let oldDataDir: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "seework-ocver-"));
  oldDataDir = process.env.SEEWORK_DATA_DIR;
  process.env.SEEWORK_DATA_DIR = path.join(dir, "data");
  setLogger(new Logger({ dir: path.join(dir, "logs"), level: "debug", console: false }));
});
afterEach(async () => {
  setLogger(null);
  if (oldDataDir === undefined) delete process.env.SEEWORK_DATA_DIR;
  else process.env.SEEWORK_DATA_DIR = oldDataDir;
  for (let i = 0; i < 30; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function waitFor(cond: () => boolean, what: string, ms = 15_000) {
  const until = Date.now() + ms;
  while (!cond() && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

/** سكربت يشغّل ابناً يرث المخرجات، ويكتب المعرّفين في ملف، ثم يطبع النص (لو فيه) ويعلّق أو يطلع */
function fakeOpencode(opts: { print?: string; hang: boolean }) {
  const script = path.join(dir, "fake-version.cjs");
  const pids = path.join(dir, "pids.json");
  writeFileSync(
    script,
    `const { spawn } = require("node:child_process");
const fs = require("node:fs");
const kid = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "inherit", "inherit"] });
fs.writeFileSync(${JSON.stringify(pids)}, JSON.stringify([process.pid, kid.pid]));
${opts.print ? `process.stdout.write(${JSON.stringify(opts.print)});` : ""}
${opts.hang ? "setInterval(() => {}, 1000);" : "kid.unref(); process.exit(0);"}
`,
  );
  const readPids = (): number[] => (existsSync(pids) ? JSON.parse(readFileSync(pids, "utf8")) : []);
  return { spec: { file: process.execPath, args: [script], verifyVersion: true }, readPids };
}

const start = (spec: { file: string; args: string[]; verifyVersion: boolean }, versionTimeoutMs: number) =>
  startServer({ spec, cwd: dir, rules: [], log: scope("engine:opencode", { engine: "opencode" }), signal: new AbortController().signal, versionTimeoutMs });

describe("مهلة فحص إصدار OpenCode", () => {
  it("opencode --version المعلّق ينقتل بشجرته بعد المهلة ويظهر سبب واضح", async () => {
    const fake = fakeOpencode({ hang: true });
    const t0 = Date.now();
    const err = await start(fake.spec, 800).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ServerStartError);
    expect((err as Error).message).toBe(versionTimeoutMessage(800));
    expect((err as Error).message).toContain("انتهت مهلة فحص إصدار OpenCode");
    expect(Date.now() - t0).toBeLessThan(10_000);
    const pids = fake.readPids();
    expect(pids).toHaveLength(2);
    // العملية وابنها (اللي يمسك المخرجات) الاثنين انقتلوا
    await waitFor(() => pids.every((p) => !alive(p)), "انتهاء opencode --version وابنه");
  }, 30_000);

  it("الإصدار يُقرأ حتى لو ابن العملية بقى ماسك المخرجات بعد ما طلعت", async () => {
    const fake = fakeOpencode({ print: "opencode 1.0.0\n", hang: false });
    const err = await start(fake.spec, 8000).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ServerStartError);
    expect((err as Error).message).toBe(versionMessage("1.0.0"));
    const pids = fake.readPids();
    await waitFor(() => pids.every((p) => !alive(p)), "انتهاء الابن");
  }, 30_000);
});
