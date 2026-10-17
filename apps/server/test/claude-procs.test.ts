import type { ChildProcess } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { scope } from "../src/log.js";
import type { EngineHost } from "../src/engines/types.js";

// SDK وهمي: يشغّل "عملية Claude" حقيقية عبر خيار spawnClaudeCodeProcess اللي يمرره المحوّل.
// العملية تشغّل ابناً (مثل أداة Bash تشغّل npm run dev) وتطبع معرّفه
const sdk = vi.hoisted(() => ({ children: [] as { child: ChildProcess; grandchild: number }[] }));

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ options }: { options: { spawnClaudeCodeProcess: (o: unknown) => ChildProcess } }) => {
    const script = `const c = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" }); console.log(c.pid); setInterval(()=>{},1000);`;
    const child = options.spawnClaudeCodeProcess({ command: process.execPath, args: ["-e", script], cwd: process.cwd(), env: process.env, signal: new AbortController().signal });
    child.stdout!.once("data", (d) => sdk.children.push({ child, grandchild: Number(String(d).trim()) }));
    const gen = (async function* () {
      await new Promise(() => {});
    })();
    return Object.assign(gen, { close() {}, interrupt: async () => {} });
  },
}));

const { ClaudeAdapter } = await import("../src/engines/claude.js");

const host: EngineHost = {
  onText: () => {},
  onToolUse: () => {},
  requestApproval: async () => ({ approved: false, reason: "x" }),
  onToolDone: () => {},
  onTurnDone: () => {},
  onError: () => {},
  onEnded: () => {},
  onEngineSessionId: () => {},
  onResumeFailed: () => {},
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function waitFor(cond: () => boolean, what: string) {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 50));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

describe("ClaudeAdapter: إنهاء شجرة العمليات", () => {
  it("close() يقتل عملية Claude وأبناءها، مو الأولى فقط", async () => {
    sdk.children.length = 0;
    const a = new ClaudeAdapter();
    a.start({ cwd: process.cwd(), uploadsDir: `${process.env.KECODE_DATA_DIR}/uploads`, log: scope("engine:claude") }, host);
    a.send("مرحبا", []);
    await waitFor(() => sdk.children.length === 1, "تشغيل العملية");
    const { child, grandchild } = sdk.children[0];
    expect(alive(child.pid!) && alive(grandchild)).toBe(true);

    a.close();
    await waitFor(() => !alive(child.pid!) && !alive(grandchild), "موت العملية وابنها");
  }, 30_000);
});
