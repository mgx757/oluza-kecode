import type { ChildProcess } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { ScopedLogger } from "../log.js";
import { clip } from "../log.js";
import { resolveCommand } from "./check.js";
import type { RequestId } from "./codex-protocol/RequestId.js";

/**
 * طبقة JSON-RPC فوق stdio لعملية codex app-server: سطر JSON لكل رسالة.
 * (codex ما يرسل الحقل jsonrpc، ونحن كذلك ما نرسله؛ نفس سلوك إضافة VS Code الرسمية.)
 */

/** كيف نشغّل codex app-server: ملف ووسائط ثابتة، بدون shell */
export interface LaunchSpec {
  file: string;
  args: string[];
  /** لـ cmd.exe فقط: الوسائط تُمرَّر كما هي (ثابتة من عندنا، ما فيها أي نص من المستخدم) */
  verbatim?: boolean;
}

const WINDOWS_TARGETS: Partial<Record<NodeJS.Architecture, { pkg: string; triple: string }>> = {
  x64: { pkg: "@openai/codex-win32-x64", triple: "x86_64-pc-windows-msvc" },
  arm64: { pkg: "@openai/codex-win32-arm64", triple: "aarch64-pc-windows-msvc" },
};

/** codex.exe داخل حزمة npm، بنفس بحث bin/codex.js: حزمة النظام أولاً، بعدها vendor داخل الحزمة نفسها */
function windowsCodexExe(js: string, arch: NodeJS.Architecture): string | null {
  const target = WINDOWS_TARGETS[arch];
  if (!target) return null;
  const real = realpathSync(js);
  let vendor = path.join(path.dirname(real), "..", "vendor");
  try {
    vendor = path.join(path.dirname(createRequire(real).resolve(`${target.pkg}/package.json`)), "vendor");
  } catch {
    // ما فيه حزمة للنظام: يمكن vendor داخل الحزمة نفسها
  }
  const exe = path.join(vendor, target.triple, "bin", "codex.exe");
  return existsSync(exe) ? exe : null;
}

/**
 * أمر codex بوسائط ثابتة (الجلسات وتسجيل الدخول). على ويندوز codex المثبّت عبر npm هو ملف codex.cmd، وملفات .cmd
 * ما تشتغل بدون shell، فنشغّل codex.exe من الحزمة مباشرة. ما نمر على bin/codex.js إلا لو ما لقينا الـ exe: السكربت
 * يشغّل codex.exe بدون windowsHide، ومن تطبيق سطح المكتب (electron.exe ما له console) تطلع للمستخدم نافذة طرفية
 * وتبقى مفتوحة طول الجلسة.
 */
export function codexCommand(args: string[], platform: NodeJS.Platform = process.platform, arch: NodeJS.Architecture = process.arch): LaunchSpec | null {
  const resolved = resolveCommand("codex", platform);
  if (!resolved) return null;
  if (platform === "win32" && /\.(cmd|bat)$/i.test(resolved)) {
    const js = path.join(path.dirname(resolved), "node_modules", "@openai", "codex", "bin", "codex.js");
    if (existsSync(js)) {
      const exe = windowsCodexExe(js, arch);
      return exe ? { file: exe, args: [...args] } : { file: process.execPath, args: [js, ...args] };
    }
    return { file: process.env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", `"${resolved}" ${args.join(" ")}`], verbatim: true };
  }
  return { file: resolved, args: [...args] };
}

export const codexLaunchSpec = (platform?: NodeJS.Platform): LaunchSpec | null => codexCommand(["app-server"], platform);

/** خطأ رجع من codex كرد JSON-RPC */
export class RpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

export interface RpcHandlers {
  onNotification(method: string, params: unknown): void;
  onRequest(id: RequestId, method: string, params: unknown): void;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  method: string;
}

export class RpcConnection {
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private buf = "";
  private closed = false;

  constructor(
    private readonly child: ChildProcess,
    private readonly handlers: RpcHandlers,
    private readonly log: ScopedLogger,
  ) {
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => this.onData(d));
    // الكتابة بعد موت العملية ترمي EPIPE على stdin؛ بدون مستمع تصير استثناء غير معالج
    child.stdin?.on("error", (err) => this.log.debug("تعذّرت الكتابة إلى عملية Codex", { err }));
  }

  request<T>(method: string, params: unknown): Promise<T> {
    if (this.closed) return Promise.reject(new RpcError("عملية Codex متوقفة"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, method });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params: unknown) {
    this.write({ method, params });
  }

  respond(id: RequestId, result: unknown) {
    this.write({ id, result });
  }

  respondError(id: RequestId, code: number, message: string) {
    this.write({ id, error: { code, message } });
  }

  /** العملية انتهت: كل طلب ينتظر رداً يُرفض */
  close(reason: string) {
    this.closed = true;
    for (const p of this.pending.values()) p.reject(new RpcError(reason));
    this.pending.clear();
  }

  private write(msg: object) {
    if (this.closed || !this.child.stdin?.writable) return;
    this.child.stdin.write(JSON.stringify(msg) + "\n");
  }

  private onData(chunk: string) {
    this.buf += chunk;
    let i: number;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (line) this.onLine(line);
    }
  }

  /** أي سطر أو رسالة ما نفهمها تُسجَّل debug وتُتجاهل؛ ما يطيح شي هنا */
  private onLine(line: string) {
    let msg: { id?: RequestId; method?: unknown; params?: unknown; result?: unknown; error?: { code?: number; message?: string } };
    try {
      msg = JSON.parse(line);
    } catch {
      // مثل سطر "SUCCESS: The process … has been terminated" اللي يطبعه taskkill في نفس الطرفية
      this.log.debug("سطر غير JSON من Codex؛ تم تجاهله", { data: { line: clip(line, 120) } });
      return;
    }
    if (!msg || typeof msg !== "object") return;
    try {
      if (typeof msg.method === "string") {
        if (msg.id !== undefined && msg.id !== null) this.handlers.onRequest(msg.id, msg.method, msg.params);
        else this.handlers.onNotification(msg.method, msg.params);
        return;
      }
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new RpcError(String(msg.error.message ?? "خطأ من Codex"), msg.error.code));
        else p.resolve(msg.result);
        return;
      }
      this.log.debug("رسالة من Codex بدون طلب مطابق؛ تم تجاهلها", { data: { id: String(msg.id) } });
    } catch (err) {
      this.log.warn("فشل التعامل مع رسالة من Codex؛ تم تجاهلها", { err, data: { method: typeof msg.method === "string" ? msg.method : undefined } });
    }
  }
}
