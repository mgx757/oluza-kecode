import type { EngineAdapter, EngineHost } from "./engines/types.js";
import type { ScopedLogger } from "./log.js";
import { readInside } from "./review.js";

/**
 * سؤال واحد لمحرّك خارج أي محادثة (ملاحظات بعد الدمج، والحَكَم): رسالة وحدة بوضع الخطة، ونرجّع نص الرد.
 * للقراءة فقط: أي أداة غير القراءة داخل cwd مرفوضة. اللي ينادي هو اللي يقفل المحوّل.
 */
export async function askOnce(
  adapter: EngineAdapter,
  prompt: string,
  opts: { cwd: string; uploadsDir: string; log: ScopedLogger; model?: string; signal: AbortSignal; ms: number; timeout: string; aborted: string },
): Promise<string> {
  let text = "";
  let timer: NodeJS.Timeout | undefined;
  const done = new Promise<string>((resolve, reject) => {
    const fail = (m: string) => reject(new Error(m));
    timer = setTimeout(() => fail(opts.timeout), opts.ms);
    opts.signal.addEventListener("abort", () => fail(opts.aborted), { once: true });
    const host: EngineHost = {
      onText: (t) => void (text += (text ? "\n" : "") + t),
      onThinking: () => {},
      onToolUse: () => {},
      onToolDone: () => {},
      requestApproval: async (r) =>
        r.kind === "tool" && readInside(r, opts.cwd) ? { approved: true, input: r.input } : { approved: false, reason: "Read-only: answer from the material in the message." },
      onTurnDone: (r) => (r.isError ? fail(r.errorMessage ?? "انتهى الدور بخطأ.") : resolve(text.trim() || r.plan?.trim() || "")),
      onError: fail,
      onEnded: () => fail("توقف المحرّك قبل ما يرد."),
      onEngineSessionId: () => {},
      onResumeFailed: () => {},
      onNotice: () => {},
    };
    adapter.start({ cwd: opts.cwd, uploadsDir: opts.uploadsDir, log: opts.log, planMode: true, ...(opts.model ? { model: opts.model } : {}), askSensitiveReads: () => true }, host);
    Promise.resolve(adapter.send(prompt, [])).catch(reject);
  });
  try {
    return await done;
  } finally {
    clearTimeout(timer);
  }
}
