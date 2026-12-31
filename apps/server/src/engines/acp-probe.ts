import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import type { Engine, EngineStatus } from "@seework/shared";
import { clip, scope } from "../log.js";
import { trackProcess } from "../procs.js";
import { acpAgent, acpEnvironment, acpLaunchSpec } from "./acp-agents.js";
import { killTree } from "./check.js";
import type { LaunchSpec } from "./codex-rpc.js";

const log = scope("check");

/** فحص دخول وكيل ACP؛ يُحقن في الاختبارات بدل تشغيل الوكيل الحقيقي */
export type AcpProbe = (engine: Engine) => Promise<Pick<EngineStatus, "state" | "message" | "slow">>;

export const PROBE_TIMEOUT_MS = 30_000;
/** رمز ACP لـ auth_required */
const AUTH_REQUIRED = -32000;

/**
 * يتأكد من دخول وكيل ACP قبل أول رسالة: يشغّله في مجلد مؤقت فاضي، initialize ثم session/new بدون خوادم MCP،
 * وما يرسل أي رسالة للنموذج. نجحت الجلسة = مسجّل دخول، auth_required = يحتاج دخول، وما اشتغل وضع ACP = إصدار غير مدعوم.
 * ما نقرأ أي ملف توكن ولا نحتفظ بمخرجات الوكيل. لا يرمي أبداً.
 */
export function acpProbe(opts: { launch?: (engine: Engine) => LaunchSpec | null; timeoutMs?: number } = {}): AcpProbe {
  const timeoutMs = opts.timeoutMs ?? PROBE_TIMEOUT_MS;
  return async (engine) => {
    const spec = acpAgent(engine);
    if (!spec) return { state: "ready" };
    const launch = opts.launch ? opts.launch(engine) : acpLaunchSpec(spec);
    if (!launch) return { state: "error", message: `تعذّر تحديد أمر تشغيل ${spec.label}.` };

    const dir = mkdtempSync(path.join(os.tmpdir(), "seework-probe-"));
    const child = spawn(launch.file, launch.args, {
      cwd: dir,
      env: acpEnvironment(spec),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: launch.verbatim,
      detached: process.platform !== "win32",
    });
    trackProcess(child, launch.file);
    // stderr ممكن يحوي معلومات حساب: ما نحفظه، بس نفرّغه حتى ما يعلق الوكيل
    child.stderr?.resume();
    child.stdin?.on("error", () => {});
    const exited = new Promise<{ code: number | null; error?: Error }>((resolve) => {
      child.once("exit", (code) => resolve({ code }));
      child.once("error", (error) => resolve({ code: null, error }));
    });
    const conn = acp
      .client({ name: "seework" })
      .connect(acp.ndJsonStream(Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout!) as unknown as ReadableStream<Uint8Array>));

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const flow = (async (): Promise<Pick<EngineStatus, "state" | "message">> => {
        const init = await conn.agent.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} } },
          clientInfo: { name: "seework", title: "SeeWork", version: "0.4.0-beta.34" },
        });
        if (init.protocolVersion !== acp.PROTOCOL_VERSION) {
          return { state: "unsupported", message: `${spec.label} يستخدم إصدار ACP ${String(init.protocolVersion)} وSeeWork يدعم ${acp.PROTOCOL_VERSION}. حدّثه إلى آخر إصدار.` };
        }
        await conn.agent.request(acp.methods.agent.session.new, { cwd: dir, mcpServers: [] });
        return { state: "ready" };
      })();
      const died = exited.then(({ code, error }): Pick<EngineStatus, "state" | "message"> =>
        error
          ? { state: "error", message: `تعذّر تشغيل ${spec.label}: ${clip(error.message, 200)}` }
          : { state: "unsupported", message: `لم يعمل ${spec.label} بوضع ACP (خرج بالرمز ${code}). حدّثه إلى آخر إصدار ثم أعد الفحص.` },
      );
      const timeout = new Promise<Pick<EngineStatus, "state" | "message" | "slow">>((resolve) => {
        timer = setTimeout(
          () => resolve({ state: "unknown", slow: true, message: `لم يردّ ${spec.label} خلال ${Math.round(timeoutMs / 1000)} ثانية، فتعذّر التأكد من تسجيل الدخول. أعد الفحص بعد قليل.` }),
          timeoutMs,
        );
      });
      return await Promise.race([flow, died, timeout]);
    } catch (err) {
      const code = err instanceof acp.RequestError ? err.code : (err as { code?: unknown })?.code;
      if (code === AUTH_REQUIRED) return { state: "needs-login" };
      // الاتصال انقطع لأن الوكيل طلع (مثلاً إصدار ما فيه وضع ACP): نفس نتيجة الخروج
      const gone = await Promise.race([exited, new Promise<null>((r) => setTimeout(() => r(null), 500))]);
      if (gone && !gone.error) return { state: "unsupported", message: `لم يعمل ${spec.label} بوضع ACP (خرج بالرمز ${gone.code}). حدّثه إلى آخر إصدار ثم أعد الفحص.` };
      log.warn("فشل فحص دخول وكيل ACP", { engine, data: { message: clip((err as Error)?.message ?? String(err), 200) } });
      return { state: "error", message: `تعذّر فحص ${spec.label}: ${clip((err as Error)?.message ?? String(err), 200)}` };
    } finally {
      clearTimeout(timer);
      conn.close();
      if (child.pid && child.exitCode === null && child.signalCode === null) killTree(child.pid);
      await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
      for (let i = 0; i < 20; i++) {
        try {
          rmSync(dir, { recursive: true, force: true });
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 100));
        }
      }
    }
  };
}

/** الفحص الحقيقي: الوكيل المثبّت من PATH */
export const probeAcpLogin: AcpProbe = acpProbe();
