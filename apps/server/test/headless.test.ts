import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ServerEvent } from "@seework/shared";
import { EXIT, parseCli, summary } from "../src/cli.js";
import { adoptCliRuns, cliRunsDir, createRunDir, finishRunDir } from "../src/cliRuns.js";
import type { SavedAttachment } from "../src/engines/types.js";
import { runHeadless, type HeadlessOptions } from "../src/headless.js";
import { startServer } from "../src/server.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

describe("خيارات seework run", () => {
  it("الافتراضي والخيارات", () => {
    expect(parseCli(["run", "fix it"])).toMatchObject({ prompt: "fix it", engine: "claude-code", mode: "partial", direct: false, json: false, limits: {}, cwd: process.cwd() });
    expect(parseCli(["run", "--engine", "codex", "--mode", "full", "--max-cost", "1.5", "--max-minutes", "20", "--json", "--direct", "x"])).toMatchObject({ engine: "codex", mode: "full", limits: { costUsd: 1.5, minutes: 20 }, json: true, direct: true });
    expect(parseCli(["run", "--prompt-file", "t.md"], (f) => `from ${f}\n`)).toMatchObject({ prompt: "from t.md" });
    for (const a of [[], ["--help"], ["help"]]) expect(parseCli(a)).toEqual({ help: true });
  });

  it("الاستخدام الغلط يوقف قبل ما يبدأ شي", () => {
    for (const [args, why] of [
      [["go"], "Unknown command"], [["run"], "missing"], [["run", "a", "b"], "quotes"], [["run", "x", "--engine", "nope"], "Unknown engine"], [["run", "x", "--mode", "yolo"], "Unknown mode"],
      [["run", "x", "--max-cost", "abc"], "needs a number"], [["run", "x", "--nope"], "nope"], [["run", "x", "--prompt-file", "f"], "not both"],
    ] as const) expect(() => parseCli([...args], () => "y"), args.join(" ")).toThrow(why);
  });

  it("الملخص", () => {
    const text = summary({ status: "refused", text: "", refused: ["Bash: npm test"], files: ["a.ts"], branch: "seework/x", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0.5 } });
    for (const part of ["needed approval", "Bash: npm test", "a.ts", "seework/x", "$0.50"]) expect(text).toContain(part);
  });
});

describe("تشغيل بدون واجهة", () => {
  let dir: string;
  let sessions: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "seework-run-"));
    sessions = path.join(dir, "adopted");
    mkdirSync(path.join(dir, "p"));
    rmSync(cliRunsDir(), { recursive: true, force: true });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  class Engine extends FakeAdapter {
    constructor(private readonly go: (a: Engine) => unknown) {
      super();
    }
    override send(t: string, a: SavedAttachment[]) {
      super.send(t, a);
      setTimeout(() => void this.go(this), 5);
    }
  }
  const end = (a: FakeAdapter, isError = false) => a.host.onTurnDone({ isError, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.1 } } as never);
  const run = (go: (a: Engine) => unknown, more: Partial<HeadlessOptions> = {}) =>
    runHeadless({ prompt: "do it", cwd: path.join(dir, "p"), engine: "claude-code", mode: "partial", limits: {}, signal: new AbortController().signal, ...more },
      { createAdapter: () => new Engine(go), checkEngines: async () => [{ engine: "claude-code", state: "ready" }] as never, quietMs: 200 });

  it("يخلص ويرجّع الرد، والمحادثة تنتقل للتطبيق", async () => {
    const r = await run((a) => {
      a.host.onText("all good");
      end(a);
    });
    expect(r).toMatchObject({ status: "done", text: "all good", refused: [] });
    expect(EXIT[r.status]).toBe(0);
    expect(adoptCliRuns(sessions)).toEqual([r.sessionId]);
    expect(new SessionStore(sessions).listMeta().map((m) => m.id)).toEqual([r.sessionId]);
    expect(new SessionStore(sessions).readEvents(r.sessionId!).some((e) => e.type === "user-text" && e.text === "do it")).toBe(true);
    expect(readdirSync(cliRunsDir())).toEqual([]);
  });

  it("اللي يحتاج موافقة ينرفض بسبب واضح وما يعلّق، ويطلع في النتيجة", async () => {
    let answer: unknown;
    const r = await run(async (a) => {
      answer = await a.host.requestApproval({ kind: "tool", tool: "Bash", input: { command: "npm publish" }, signal: new AbortController().signal } as never);
      end(a);
    }, { mode: "partial" });
    expect(answer).toMatchObject({ approved: false, reason: expect.stringContaining("started from the command line") });
    expect(r).toMatchObject({ status: "refused", refused: ["Bash: npm publish"] });
  });

  it("سقف التكلفة، وفشل الدور، والإلغاء", async () => {
    expect((await run((a) => end(a), { limits: { costUsd: 0.05 } })).status).toBe("limit");
    expect((await run((a) => end(a, true))).status).toBe("failed");
    const c = new AbortController();
    const r = await run((a) => {
      a.interrupt = (() => end(a)) as never;
      c.abort();
    }, { signal: c.signal });
    expect(r.status).toBe("cancelled");
    expect((await run(() => {}, { cwd: path.join(dir, "nope") })).status).toBe("failed");
  });

  it("مشروع git: نسخة مستقلة بفرعها والملفات اللي تغيّرت، والمجلد الأصلي ما ينلمس", async () => {
    const p = path.join(dir, "p");
    const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: p, windowsHide: true });
    git("init", "-q");
    writeFileSync(path.join(p, "a.txt"), "1");
    git("add", ".");
    git("commit", "-qm", "x");
    const r = await run((a) => {
      writeFileSync(path.join(a.options.cwd, "new.txt"), "2");
      end(a);
    });
    expect(r).toMatchObject({ status: "done", files: ["new.txt"], branch: expect.any(String) });
    expect(existsSync(path.join(p, "new.txt"))).toBe(false);
    expect(existsSync(path.join(r.folder!, "new.txt"))).toBe(true);
    const direct = await run((a) => {
      writeFileSync(path.join(a.options.cwd, "here.txt"), "2");
      end(a);
    }, { direct: true });
    expect(direct.files).toEqual(["here.txt"]);
    expect(direct.branch).toBeUndefined();
  });

  it("محادثة الأمر تظهر في التطبيق وهو مفتوح", async () => {
    const h = await startServer({ port: 0, host: "127.0.0.1", sessionsDir: sessions, checkEngines: async () => [], createAdapter: () => new FakeAdapter() });
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
    try {
      const seen: string[] = [];
      ws.on("message", (d) => {
        const e = JSON.parse(String(d)) as ServerEvent;
        if (e.type === "session") seen.push(e.session.id);
      });
      await new Promise((r) => ws.once("open", r));
      const r = await run((a) => end(a));
      await vi.waitFor(() => expect(seen).toContain(r.sessionId), { timeout: 8000, interval: 100 });
    } finally {
      ws.terminate();
      await h.stop();
    }
  });

  it("ما يضم محادثة أمر لسه شغّال، ويضم اللي انقتل", () => {
    const run = createRunDir();
    const id = "11111111-1111-4111-8111-111111111111";
    writeFileSync(path.join(run, `${id}.jsonl`), "");
    writeFileSync(path.join(run, `${id}.json`), "{}");
    expect(adoptCliRuns(sessions, () => true)).toEqual([]);
    expect(adoptCliRuns(sessions, () => false)).toEqual([id]);
    finishRunDir(createRunDir());
    expect(adoptCliRuns(sessions, () => true)).toEqual([]);
    expect(readdirSync(cliRunsDir())).toEqual([]);
  });
});
