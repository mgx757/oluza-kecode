import type { ChildProcess } from "node:child_process";
import { mkdtempSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scope } from "../src/log.js";
import type { EngineHost } from "../src/engines/types.js";

// SDK وهمي: يشغّل "عملية Claude" حقيقية عبر خيار spawnClaudeCodeProcess اللي يمرره المحوّل،
// وclose() فيه يسوي مثل SDK الحقيقي: يقفل stdin (EOF) ويترك العملية تخرج لحالها.
// مثل SDK الحقيقي (0.3.x) cwd اللي يوصل لـ spawnClaudeCodeProcess هو options.cwd حق query()
const sdk = vi.hoisted(() => ({
  script: "",
  children: [] as { child: ChildProcess; grandchild?: number; firstLine: string }[],
  spawnCwds: [] as (string | undefined)[],
}));

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ options }: { options: { cwd?: string; spawnClaudeCodeProcess: (o: unknown) => ChildProcess } }) => {
    sdk.spawnCwds.push(options.cwd);
    const child = options.spawnClaudeCodeProcess({ command: process.execPath, args: ["-e", sdk.script], cwd: options.cwd, env: process.env, signal: new AbortController().signal });
    child.stdout!.once("data", (d) => {
      // أول سطر بس: سطرين قريبين من بعض ممكن يوصلون في دفعة وحدة
      const firstLine = String(d).split(/\r?\n/)[0].trim();
      sdk.children.push({ child, grandchild: Number(firstLine) || undefined, firstLine });
    });
    const gen = (async function* () {
      await new Promise(() => {});
    })();
    return Object.assign(gen, {
      close() {
        child.stdin!.end();
      },
      interrupt: async () => {},
    });
  },
}));

// متى بدأ القتل فعلاً: الحكم على الموعد يكون بلحظة بدء القتل، مو بوقت انتهائه (taskkill يطول كثير تحت ضغط
// تشغيل كل الاختبارات مع بعض، وهذا اللي كان يخلّي الاختبار يفشل أحياناً بدون أي خلل في المنطق)
const killStarts = vi.hoisted(() => [] as number[]);
vi.mock("../src/procs.js", async (importOriginal) => {
  const m = await importOriginal<typeof import("../src/procs.js")>();
  return {
    ...m,
    watchTreeForClose: (pid: number) => {
      const tree = m.watchTreeForClose(pid);
      return {
        ...tree,
        kill: () => {
          killStarts.push(Date.now());
          return tree.kill();
        },
      };
    },
  };
});

const { ClaudeAdapter, CLOSE_GRACE_MS } = await import("../src/engines/claude.js");

/** تخرج لحالها لما يجيها EOF */
const QUIET = `console.log("0"); process.stdin.on("end", () => process.exit(0)); process.stdin.resume();`;
/** تتجاهل EOF وتشغّل ابناً (مثل أداة Bash تشغّل npm run dev)؛ ما تخرج إلا بالقتل */
const STUBBORN = `const c = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" }); console.log(c.pid); process.stdin.resume(); setInterval(()=>{},1000);`;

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
/** انتظار حالة بموعد نهائي (مو عدد محاولات): تحت الضغط الدورة الوحدة تطول عن 50ms */
async function waitFor(cond: () => boolean, what: string, ms = 30_000) {
  const until = Date.now() + ms;
  while (!cond() && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

/** محوّل بجلسة شغّالة (عملية انشغّلت وطبعت أول سطر) */
async function running(script: string, cwd = process.cwd()) {
  sdk.script = script;
  const before = sdk.children.length;
  const a = new ClaudeAdapter();
  a.start({ cwd, uploadsDir: `${process.env.SEEWORK_DATA_DIR}/uploads`, log: scope("engine:claude") }, host);
  a.send("مرحبا", []);
  await waitFor(() => sdk.children.length === before + 1, "تشغيل العملية");
  return { a, ...sdk.children[before] };
}

describe("ClaudeAdapter: الإغلاق الهادئ ثم القتل", () => {
  it("المهلة الافتراضية ثانيتان", () => {
    expect(CLOSE_GRACE_MS).toBe(2000);
  });

  it("عملية تخرج بهدوء بعد EOF: close() ينتهي بسرعة، والعملية خرجت بنفسها (كود 0) بدون قتل", async () => {
    const { a, child } = await running(QUIET);
    const kills = killStarts.length;
    await a.close();
    // خرجت بنفسها: ما بدأ أي قتل (هذا الحكم، مو الوقت اللي يطول تحت الضغط)
    expect(killStarts.length).toBe(kills);
    await waitFor(() => !alive(child.pid!), "خروج العملية");
    expect(child.exitCode).toBe(0);
    expect(child.signalCode).toBeNull();
  }, 30_000);

  it("عملية ما تخرج: تنقتل هي وابنها بعد المهلة (مو قبلها)", async () => {
    const { a, child, grandchild } = await running(STUBBORN);
    expect(alive(child.pid!) && alive(grandchild!)).toBe(true);
    const kills = killStarts.length;
    const t0 = Date.now();
    const closing = a.close({ deadline: t0 + 600 });
    // أثناء المهلة العملية تعيش وما بدأ أي قتل (لو الجهاز مشغول والانتظار طال لين الموعد، ما نحكم هنا)
    await new Promise((r) => setTimeout(r, 250));
    if (Date.now() - t0 < 550) {
      expect(killStarts.length).toBe(kills);
      expect(alive(child.pid!) && alive(grandchild!)).toBe(true);
    }
    await closing;
    expect(killStarts.length).toBe(kills + 1);
    const killedAt = killStarts.at(-1)! - t0;
    // القتل بدأ عند الموعد (600)، مو قبله، ومو عند المهلة الافتراضية (2000)
    expect(killedAt).toBeGreaterThanOrEqual(550);
    expect(killedAt).toBeLessThan(CLOSE_GRACE_MS);
    await waitFor(() => !alive(child.pid!) && !alive(grandchild!), "موت العملية وابنها");
  }, 60_000);

  it("المهلة مشتركة: جلستان ما تخرجان تنقتلان معاً خلال مهلة وحدة، مو واحدة بعد الثانية", async () => {
    const one = await running(STUBBORN);
    const two = await running(STUBBORN);
    const kills = killStarts.length;
    const t0 = Date.now();
    const deadline = t0 + 700;
    await Promise.all([one.a.close({ deadline }), two.a.close({ deadline })]);
    const started = killStarts.slice(kills).map((t) => t - t0);
    expect(started).toHaveLength(2);
    // الموعد المشترك (700) هو اللي يحكم مو مهلة كل جلسة الافتراضية (2000): القتلين بدأوا عنده، مو واحد بعد ما يخلص الثاني.
    // نقيس بداية القتل مو نهايته (taskkill يطول تحت الضغط). أن الخادم يعطي كل الجلسات نفس الموعد: persist.test.ts
    for (const at of started) {
      expect(at).toBeGreaterThanOrEqual(650);
      expect(at).toBeLessThan(CLOSE_GRACE_MS);
    }
    await waitFor(() => [one, two].every((s) => !alive(s.child.pid!) && !alive(s.grandchild!)), "موت العمليتين");
  }, 60_000);

  it("عملية Claude تنشغّل في مجلد الجلسة، مو مجلد خادم SeeWork (منه يحسب Claude Code معلومات البيئة وحالة git)", async () => {
    const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "seework-cwd-")));
    expect(dir).not.toBe(process.cwd());
    const { a, child, firstLine } = await running(`console.log(process.cwd()); ${QUIET}`, dir);
    expect(sdk.spawnCwds.at(-1)).toBe(dir);
    expect(realpathSync(firstLine)).toBe(dir);
    await a.close();
    await waitFor(() => !alive(child.pid!), "خروج العملية");
  }, 30_000);

  it("بدون عملية شغّالة: close() ينتهي فوراً", async () => {
    const a = new ClaudeAdapter();
    a.start({ cwd: process.cwd(), uploadsDir: `${process.env.SEEWORK_DATA_DIR}/uploads`, log: scope("engine:claude") }, host);
    const kills = killStarts.length;
    const t0 = Date.now();
    await a.close();
    // ما ينتظر أي مهلة ولا يقتل شي
    expect(killStarts.length).toBe(kills);
    expect(Date.now() - t0).toBeLessThan(CLOSE_GRACE_MS);
  });
});
