import { spawn as nodeSpawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";

/** أطول مدة ننتظر فيها اختيار المستخدم */
export const NATIVE_PICK_TIMEOUT_MS = 5 * 60_000;
/** اسم متغير البيئة اللي يحمل المجلد الابتدائي (ما ندخل نصاً في سطر الأوامر) */
export const INITIAL_ENV = "SEEWORK_PICK_INITIAL";

export interface NativePick {
  /** المجلد المختار (مطلق وموجود)، أو null عند الإلغاء أو الفشل */
  path: string | null;
  /** فشل فتح النافذة (الواجهة ترجع للمتصفح الداخلي)؛ غيابه مع path=null يعني ألغى المستخدم */
  error?: string;
}
export type NativePicker = (initial?: string) => Promise<NativePick>;

/** ما نحتاجه من العملية الابن (يسهّل الاستبدال في الاختبارات) */
export interface PickChild {
  stdout: { on(ev: "data", cb: (d: Buffer | string) => void): unknown } | null;
  stderr: { on(ev: "data", cb: (d: Buffer | string) => void): unknown } | null;
  on(ev: "close", cb: (code: number | null) => void): unknown;
  on(ev: "error", cb: (err: Error) => void): unknown;
  kill(): unknown;
}
export type PickSpawn = (cmd: string, args: string[], opts: { env: NodeJS.ProcessEnv; windowsHide: boolean; stdio: ["ignore", "pipe", "pipe"] }) => PickChild;

/** يتحقق من أمر pick-folder-native؛ يرجّع سبب الرفض أو null */
export function checkPickFolder(cmd: Record<string, unknown>): string | null {
  if (cmd.initial === undefined) return null;
  if (typeof cmd.initial !== "string") return "يجب أن يكون المجلد الابتدائي نصاً.";
  if (cmd.initial.length > 1024 || cmd.initial.includes("\0")) return "المجلد الابتدائي غير صالح.";
  return null;
}

/**
 * سكربت PowerShell ثابت (لا يدخل فيه أي نص من المستخدم؛ المجلد الابتدائي عبر متغير بيئة).
 * يفتح IFileOpenDialog بخيار FOS_PICKFOLDERS فوق نافذة مالكة TopMost عشان تظهر أمام المتصفح.
 */
export const PICK_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public static class SeeWorkPicker {
  [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")] class FileOpenDialogCls {}

  [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileDialog {
    [PreserveSig] int Show(IntPtr hwnd);
    void SetFileTypes(uint c, IntPtr p);
    void SetFileTypeIndex(uint i);
    void GetFileTypeIndex(out uint i);
    void Advise(IntPtr p, out uint c);
    void Unadvise(uint c);
    void SetOptions(uint o);
    void GetOptions(out uint o);
    void SetDefaultFolder(IShellItem s);
    void SetFolder(IShellItem s);
    void GetFolder(out IShellItem s);
    void GetCurrentSelection(out IShellItem s);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string n);
    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string n);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string t);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string t);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string t);
    void GetResult(out IShellItem s);
  }

  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
    void GetParent(out IShellItem ppsi);
    void GetDisplayName(uint sigdn, [MarshalAs(UnmanagedType.LPWStr)] out string name);
    void GetAttributes(uint mask, out uint attrs);
    void Compare(IShellItem psi, uint hint, out int order);
  }

  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr pbc, ref Guid riid, out IShellItem item);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);

  public static string Pick(string initial) {
    using (var owner = new Form()) {
      owner.TopMost = true;
      owner.ShowInTaskbar = false;
      owner.FormBorderStyle = FormBorderStyle.None;
      owner.StartPosition = FormStartPosition.Manual;
      owner.Location = new System.Drawing.Point(-32000, -32000);
      owner.Size = new System.Drawing.Size(1, 1);
      owner.Show();
      // نكسر قفل الأمام: ضغطة Alt وهمية تسمح لنا بأخذ التركيز
      keybd_event(0x12, 0, 0, UIntPtr.Zero);
      keybd_event(0x12, 0, 2, UIntPtr.Zero);
      SetForegroundWindow(owner.Handle);
      owner.Activate();

      var dlg = (IFileDialog)new FileOpenDialogCls();
      uint opts;
      dlg.GetOptions(out opts);
      dlg.SetOptions(opts | 0x20 | 0x40 | 0x800); // FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST
      dlg.SetTitle("اختر مجلد المشروع");
      if (!String.IsNullOrEmpty(initial)) {
        try {
          Guid iid = new Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE");
          IShellItem item;
          SHCreateItemFromParsingName(initial, IntPtr.Zero, ref iid, out item);
          dlg.SetFolder(item);
        } catch { }
      }
      int hr = dlg.Show(owner.Handle);
      if (hr == unchecked((int)0x800704C7)) return null; // ERROR_CANCELLED
      if (hr != 0) Marshal.ThrowExceptionForHR(hr);
      IShellItem res;
      dlg.GetResult(out res);
      string p;
      res.GetDisplayName(0x80058000, out p); // SIGDN_FILESYSPATH
      return p;
    }
  }
}
'@
$p = [SeeWorkPicker]::Pick($env:${INITIAL_ENV})
if ($null -eq $p) { [Console]::Out.Write('CANCEL') } else { [Console]::Out.Write('PATH:' + $p) }
`;

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** يبني فاتح النافذة الأصلية. platform وspawn قابلان للاستبدال للاختبار */
export function createNativePicker(opts: { platform?: NodeJS.Platform; spawn?: PickSpawn; timeoutMs?: number } = {}): NativePicker {
  const platform = opts.platform ?? process.platform;
  const spawn = opts.spawn ?? (nodeSpawn as unknown as PickSpawn);
  const timeoutMs = opts.timeoutMs ?? NATIVE_PICK_TIMEOUT_MS;
  let busy = false;
  const encoded = Buffer.from(PICK_SCRIPT, "utf16le").toString("base64");

  return (initial) =>
    new Promise<NativePick>((resolve) => {
      if (platform !== "win32") return resolve({ path: null, error: "نافذة اختيار المجلد الأصلية متوفرة في ويندوز فقط." });
      if (busy) return resolve({ path: null, error: "نافذة اختيار المجلد مفتوحة بالفعل." });
      busy = true;
      const env: NodeJS.ProcessEnv = { ...process.env };
      delete env[INITIAL_ENV];
      if (initial && existsSync(initial) && isDir(initial)) env[INITIAL_ENV] = path.resolve(initial);

      let out = "";
      let err = "";
      let done = false;
      let child: PickChild;
      const finish = (r: NativePick) => {
        if (done) return;
        done = true;
        busy = false;
        clearTimeout(timer);
        resolve(r);
      };
      const timer = setTimeout(() => {
        finish({ path: null, error: "انتهت مهلة نافذة اختيار المجلد." });
        try {
          child?.kill();
        } catch {
          /* انتهت أصلاً */
        }
      }, timeoutMs);
      try {
        child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      } catch (e) {
        return finish({ path: null, error: `تعذّر تشغيل PowerShell: ${(e as Error).message}` });
      }
      child.stdout?.on("data", (d) => (out += d.toString()));
      child.stderr?.on("data", (d) => (err += d.toString()));
      child.on("error", (e) => finish({ path: null, error: `تعذّر تشغيل PowerShell: ${e.message}` }));
      child.on("close", (code) => {
        const text = out.trim();
        if (text === "CANCEL") return finish({ path: null });
        if (text.startsWith("PATH:")) {
          const p = text.slice(5);
          if (path.isAbsolute(p) && existsSync(p) && isDir(p)) return finish({ path: p });
          return finish({ path: null, error: "المسار المرجَّع غير صالح." });
        }
        finish({ path: null, error: `فشلت نافذة اختيار المجلد${code ? ` (رمز ${code})` : ""}${err.trim() ? `: ${err.trim().slice(0, 200)}` : ""}` });
      });
    });
}
