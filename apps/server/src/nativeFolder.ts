import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";

/**
 * «اختيار مجلد» بنافذة النظام الأصلية (الخادم يشتغل على جهاز المستخدم):
 * ويندوز: PowerShell بـ FolderBrowserDialog (STA)، ماك: osascript «choose folder»، لينكس: zenity.
 * كل شي بمصفوفة وسائط بدون صدفة وبدون بناء نص أوامر من مدخلات: المسار الابتدائي يمر بمتغير بيئة (ويندوز)
 * أو وسيط مستقل (ماك/لينكس). لو ما اشتغلت النافذة (مو مثبّتة، بلا شاشة) نرجّع «unavailable» والواجهة ترجع لمتصفح المجلدات الداخلي.
 */

export type NativePick = { path: string } | { cancelled: true } | { unavailable: string };

/** مهلة النافذة: المستخدم يتصفح، فنعطيه وقت، لكن ما نخلي العملية معلّقة للأبد */
export const NATIVE_PICK_TIMEOUT_MS = 5 * 60_000;

const WIN_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -AssemblyName System.Windows.Forms",
  "[System.Windows.Forms.Application]::EnableVisualStyles()",
  "$owner = New-Object System.Windows.Forms.Form",
  "$owner.TopMost = $true",
  "$owner.ShowInTaskbar = $false",
  "$owner.StartPosition = 'CenterScreen'",
  "$owner.Size = New-Object System.Drawing.Size(0, 0)",
  "$d = New-Object System.Windows.Forms.FolderBrowserDialog",
  "$d.ShowNewFolderButton = $true",
  "if ($env:SEEWORK_PICK_INITIAL -and (Test-Path -LiteralPath $env:SEEWORK_PICK_INITIAL -PathType Container)) { $d.SelectedPath = $env:SEEWORK_PICK_INITIAL }",
  "$r = $d.ShowDialog($owner)",
  "$owner.Dispose()",
  "if ($r -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; [Console]::Out.Write($d.SelectedPath) }",
].join("; ");

interface Launch {
  cmd: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  /** رمز خروج يعني «ألغى المستخدم» */
  cancelCode: number;
}

function launchFor(platform: NodeJS.Platform, initial: string | undefined): Launch | null {
  if (platform === "win32") {
    return { cmd: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-Command", WIN_SCRIPT], env: { ...process.env, ...(initial ? { SEEWORK_PICK_INITIAL: initial } : {}) }, cancelCode: -1 };
  }
  if (platform === "darwin") {
    const prompt = "اختر مجلد المشروع";
    // المسار الابتدائي وسيط argv (مو جزء من نص AppleScript)
    return initial
      ? { cmd: "osascript", args: ["-e", "on run argv", "-e", `POSIX path of (choose folder with prompt "${prompt}" default location (POSIX file (item 1 of argv)))`, "-e", "end run", initial], cancelCode: 1 }
      : { cmd: "osascript", args: ["-e", `POSIX path of (choose folder with prompt "${prompt}")`], cancelCode: 1 };
  }
  if (platform === "linux") {
    return { cmd: "zenity", args: ["--file-selection", "--directory", "--title=اختر مجلد المشروع", ...(initial ? [`--filename=${initial.endsWith(path.sep) ? initial : initial + path.sep}`] : [])], cancelCode: 1 };
  }
  return null;
}

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** يفتح نافذة اختيار المجلد الأصلية ويرجّع المسار المختار */
export function pickFolderNative(opts: { initialPath?: string; platform?: NodeJS.Platform; timeoutMs?: number } = {}): Promise<NativePick> {
  const platform = opts.platform ?? process.platform;
  const initial = opts.initialPath && path.isAbsolute(opts.initialPath) && isDir(opts.initialPath) ? opts.initialPath : undefined;
  const launch = launchFor(platform, initial);
  if (!launch) return Promise.resolve({ unavailable: "هذا النظام ما يدعم نافذة اختيار المجلد الأصلية." });
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let settled = false;
    const done = (r: NativePick) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const child = spawn(launch.cmd, launch.args, { env: launch.env, windowsHide: false, stdio: ["ignore", "pipe", "pipe"], shell: false });
    const timer = setTimeout(() => {
      child.kill();
      done({ cancelled: true });
    }, opts.timeoutMs ?? NATIVE_PICK_TIMEOUT_MS);
    timer.unref?.();
    child.stdout.setEncoding("utf8").on("data", (d: string) => (out += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (err += d));
    child.on("error", (e: NodeJS.ErrnoException) => done({ unavailable: e.code === "ENOENT" ? `${launch.cmd} غير موجود على هذا الجهاز.` : `تعذّر فتح النافذة: ${e.message}` }));
    child.on("close", (code) => {
      const raw = out.trim();
      // ماك يضيف «/» بآخر المسار: نشيله إلا لو هو الجذر (أو جذر قرص ويندوز)
      const chosen = raw.length > 1 && /[\\/]$/.test(raw) && !/^[A-Za-z]:[\\/]$/.test(raw) ? raw.slice(0, -1) : raw;
      if (code === 0 && chosen) return done(isDir(chosen) && path.isAbsolute(chosen) ? { path: chosen } : { unavailable: "المسار المختار غير صالح." });
      if (code === 0) return done({ cancelled: true });
      // ماك: إلغاء المستخدم = رمز 1 مع «User canceled»؛ لينكس/zenity: رمز 1 بدون خطأ
      if (code === launch.cancelCode && (!err.trim() || /cancel/i.test(err))) return done({ cancelled: true });
      done({ unavailable: err.trim().split(/\r?\n/)[0] || `النافذة انتهت برمز ${code}.` });
    });
  });
}
