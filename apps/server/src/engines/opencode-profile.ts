import { lstatSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { userDataDir } from "../datadir.js";

const profileRoot = () => path.resolve(userDataDir(), "opencode");
/**
 * مجلد جديد بدل «data»: القديم ممكن يكون فيه اتصال بحساب OpenCode من نسخة سابقة، وسياستنا تمنع استخدامه، فتطلع نماذج
 * الحساب في القائمة وتفشل كلها، وحتى المجانية (جرّبناه على 2.4.4). القديم يبقى مكانه، ومحادثاته تبدأ جلسة محرّك جديدة.
 */
const dataHome = () => path.join(profileRoot(), "data-v2");

function existsOrThrow(file: string): boolean {
  return !!lstatSync(file, { throwIfNoEntry: false });
}

export function assertNoManagedOpenCodeConfig(): void {
  const locations = process.platform === "win32"
    ? [path.join(process.env.ProgramData ?? "C:\\ProgramData", "opencode")]
    : process.platform === "darwin"
      ? ["/Library/Application Support/opencode", "/Library/Managed Preferences/ai.opencode.managed.plist",
        path.join("/Library/Managed Preferences", os.userInfo().username, "ai.opencode.managed.plist"),
        path.join(os.homedir(), "Library/Preferences/ai.opencode.managed.plist")]
      : ["/etc/opencode"];
  if (locations.some(existsOrThrow)) throw new Error("إعدادات OpenCode المُدارة على الجهاز تمنع تشغيله بسياسة موافقات SeeWork.");
}

export function openCodeProfile() {
  assertNoManagedOpenCodeConfig();
  const root = profileRoot();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const config = mkdtempSync(path.join(root, "config-"));
  return {
    cwd: config,
    env: {
      XDG_CONFIG_HOME: config,
      XDG_CONFIG_DIRS: config,
      XDG_DATA_HOME: dataHome(),
      XDG_DATA_DIRS: config,
      XDG_STATE_HOME: path.join(root, "state"),
      XDG_CACHE_HOME: path.join(root, "cache"),
      OPENCODE_CONFIG_DIR: config,
    },
    dispose: () => rmSync(config, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
  };
}

const blockedEnv = /^(?:SEEWORK_.*|OPENCODE_.*|XDG_(?:CONFIG|DATA|STATE|CACHE)_(?:HOME|DIRS)|ELECTRON_RUN_AS_NODE|NODE_OPTIONS|BUN_OPTIONS|LD_PRELOAD|DYLD_.*)$/i;

export function openCodeEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(source).filter(([key]) => !blockedEnv.test(key))),
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    OPENCODE_CONFIG_PROJECT_DISABLE: "1",
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_CONFIG_CONTENT: JSON.stringify(openCodeConfig),
  };
}

export const openCodeConfig = {
  // Configured slash-command templates can launch a child or a process outside
  // the model's subagent permission check. Built-in commands use separate plugins.
  plugins: ["-opencode.config.command", "-opencode.tool.subagent"],
  automations: false,
  policies: [
    ...["plugin.use", "mcp.use", "skill.use", "integration.connect"].map((action) => ({ action, resource: "*", effect: "deny" })),
    { action: "integration.use", resource: "opencode#*", effect: "deny" },
  ],
  share: "disabled",
  update: "disable",
  formatter: false,
};
