const { execFile } = require("node:child_process");
const path = require("node:path");

/**
 * Electron ما فيه تعرّف على الكلام، فزر المايك يفتح إملاء ويندوز نفسه (Win+H) ويكتب في الحقل اللي عليه المؤشر.
 * SeeWork ما يسمع الصوت ولا يوصله؛ الإملاء وإعداداته وخصوصيته من ويندوز.
 */
const SCRIPT = [
  `$k = Add-Type -PassThru -Namespace SeeWork -Name Keys -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, System.UIntPtr extra);'`,
  "$z = [System.UIntPtr]::Zero",
  "$k::keybd_event(0x5B, 0, 0, $z)",
  "$k::keybd_event(0x48, 0, 0, $z)",
  "$k::keybd_event(0x48, 0, 2, $z)",
  "$k::keybd_event(0x5B, 0, 2, $z)",
].join("; ");

function openVoiceTyping({ platform = process.platform, run = execFile, root = process.env.SystemRoot ?? "C:\\Windows" } = {}) {
  if (platform !== "win32") return Promise.resolve(false);
  const shell = path.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return new Promise((resolve) => {
    run(shell, ["-NoProfile", "-NonInteractive", "-Command", SCRIPT], { windowsHide: true, timeout: 10_000 }, (error) => resolve(!error));
  });
}

module.exports = { openVoiceTyping, SCRIPT };
