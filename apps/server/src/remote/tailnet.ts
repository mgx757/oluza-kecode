import { execFile } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { clip, scope } from "../log.js";
import type { RemoteProblem } from "@seework/shared";
import { ensurePrivateDir, remoteDir } from "./devices.js";
import { chmodSync } from "node:fs";

const log = scope("remote");

/** اسم الجهاز في الـ tailnet وعنوانه IPv4 */
export interface TailnetInfo {
  dnsName: string;
  ip: string;
}

/** شهادة TLS للمستمع البعيد */
export interface TlsMaterial {
  cert: string;
  key: string;
  expiresAt: number;
}

/** مصدر الشبكة والشهادة: Tailscale الحقيقي، أو بديل في الاختبارات */
export interface TailnetProvider {
  status(): Promise<TailnetInfo>;
  certificate(info: TailnetInfo, opts?: { force?: boolean }): Promise<TlsMaterial>;
}

/** خطأ إعداد بسبب معروف تعرضه الواجهة مع الخطوة المطلوبة */
export class RemoteSetupError extends Error {
  constructor(readonly problem: RemoteProblem, message: string) {
    super(message);
  }
}

/** نجدد الشهادة لو باقي أقل من كذا */
export const RENEW_BEFORE_MS = 30 * 24 * 60 * 60_000;

const CLI_TIMEOUT_MS = 60_000;

/** مكان أداة tailscale: المسار المعتاد في ويندوز وmacOS، وإلا من PATH */
export function tailscaleBinary(): string {
  if (process.env.SEEWORK_TAILSCALE) return process.env.SEEWORK_TAILSCALE;
  if (process.platform === "win32") {
    const file = path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Tailscale", "tailscale.exe");
    if (existsSync(file)) return file;
  }
  if (process.platform === "darwin" && existsSync("/Applications/Tailscale.app/Contents/MacOS/Tailscale")) return "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
  return "tailscale";
}

function run(bin: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: CLI_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(Object.assign(err, { stderr: String(stderr ?? "") }));
      resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** يقرأ ناتج tailscale status --json: الحالة والاسم والعنوان وهل شهادات HTTPS مفعّلة */
export function parseStatus(json: string): TailnetInfo {
  let raw: { BackendState?: string; Self?: { DNSName?: string; TailscaleIPs?: string[] }; CertDomains?: string[] | null };
  try {
    raw = JSON.parse(json);
  } catch {
    throw new RemoteSetupError("failed", "تعذّرت قراءة حالة Tailscale.");
  }
  if (raw.BackendState !== "Running") throw new RemoteSetupError("tailscale-stopped", "Tailscale غير متصل. شغّله وسجّل دخولك.");
  const dnsName = (raw.Self?.DNSName ?? "").replace(/\.$/, "").toLowerCase();
  const ip = (raw.Self?.TailscaleIPs ?? []).find((a) => /^100\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a));
  if (!dnsName || !ip) throw new RemoteSetupError("tailscale-stopped", "لم نعثر على اسم هذا الجهاز أو عنوانه في Tailscale.");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(dnsName)) throw new RemoteSetupError("failed", "اسم الجهاز في Tailscale غير متوقع.");
  if (!(raw.CertDomains ?? []).map((d) => d.toLowerCase()).includes(dnsName)) throw new RemoteSetupError("https-disabled", "شهادات HTTPS معطّلة في Tailscale. فعّل MagicDNS وHTTPS Certificates من لوحة Tailscale (DNS).");
  return { dnsName, ip };
}

/** تاريخ انتهاء الشهادة؛ null لو الملف مو شهادة صالحة أو لاسم ثاني */
export function certExpiry(pem: string, dnsName: string): number | null {
  try {
    const x = new X509Certificate(pem);
    if (!x.checkHost(dnsName)) return null;
    return Date.parse(x.validTo);
  } catch {
    return null;
  }
}

/** Tailscale الحقيقي: `tailscale status --json` و`tailscale cert` إلى مجلد الوصول البعيد */
export class TailscaleProvider implements TailnetProvider {
  constructor(private readonly bin = tailscaleBinary(), private readonly dir = path.join(remoteDir(), "tls")) {}

  async status(): Promise<TailnetInfo> {
    try {
      const { stdout } = await run(this.bin, ["status", "--json"]);
      return parseStatus(stdout);
    } catch (err) {
      if (err instanceof RemoteSetupError) throw err;
      const e = err as NodeJS.ErrnoException & { stderr?: string };
      if (e.code === "ENOENT") throw new RemoteSetupError("tailscale-missing", "Tailscale غير مثبّت على هذا الجهاز.");
      // status يطلع بكود غير صفر لما يكون مطفّي أو ما سجّل دخول
      log.warn("فشل tailscale status", { data: { reason: clip(e.stderr || e.message, 200) } });
      throw new RemoteSetupError("tailscale-stopped", "Tailscale غير متصل. شغّله وسجّل دخولك.");
    }
  }

  async certificate(info: TailnetInfo, opts: { force?: boolean } = {}): Promise<TlsMaterial> {
    ensurePrivateDir(this.dir);
    const certFile = path.join(this.dir, `${info.dnsName}.crt`);
    const keyFile = path.join(this.dir, `${info.dnsName}.key`);
    const current = this.read(certFile, keyFile, info.dnsName);
    if (current && !opts.force && current.expiresAt - Date.now() > RENEW_BEFORE_MS) return current;
    try {
      await run(this.bin, ["cert", "--cert-file", certFile, "--key-file", keyFile, info.dnsName]);
    } catch (err) {
      const e = err as NodeJS.ErrnoException & { stderr?: string };
      log.warn("فشل tailscale cert", { data: { reason: clip(e.stderr || e.message, 300) } });
      // شهادة قديمة لسا صالحة أحسن من لا شي
      if (current && current.expiresAt > Date.now()) return current;
      throw new RemoteSetupError("cert-failed", `تعذّر الحصول على شهادة من Tailscale: ${clip((e.stderr || e.message).trim(), 200)}`);
    }
    for (const f of [certFile, keyFile]) {
      try {
        chmodSync(f, 0o600);
      } catch {
        // ويندوز: ACL المجلد
      }
    }
    const fresh = this.read(certFile, keyFile, info.dnsName);
    if (!fresh) throw new RemoteSetupError("cert-failed", "الشهادة التي أرجعها Tailscale غير صالحة.");
    log.info("تجددت شهادة الوصول البعيد", { data: { expiresAt: new Date(fresh.expiresAt).toISOString() } });
    return fresh;
  }

  private read(certFile: string, keyFile: string, dnsName: string): TlsMaterial | null {
    try {
      const cert = readFileSync(certFile, "utf8");
      const key = readFileSync(keyFile, "utf8");
      const expiresAt = certExpiry(cert, dnsName);
      return expiresAt ? { cert, key, expiresAt } : null;
    } catch {
      return null;
    }
  }
}
