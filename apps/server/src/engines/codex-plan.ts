import type { RpcConnection } from "./codex-rpc.js";
import type { ConfigReadResponse } from "./codex-protocol/v2/ConfigReadResponse.js";
import type { ListMcpServerStatusResponse } from "./codex-protocol/v2/ListMcpServerStatusResponse.js";
import type { CollaborationMode } from "./codex-protocol/CollaborationMode.js";
import { SUBAGENT_POLICY_DENIED } from "./subagent-policy.js";

export const CODEX_PLAN_POLICY_ERROR = "تعذّر تفعيل التخطيط الآمن في Codex. أُوقف الدور.";

// These are process overrides: hooks and extension discovery must already be
// disabled when the app-server opens (or resumes) a thread.
const disabledFeatures = [
  "shell_tool", "unified_exec", "shell_snapshot", "hooks", "apps", "plugins",
  "code_mode", "code_mode_host", "computer_use",
  "browser_use", "in_app_browser", "image_generation", "view_image", "goals", "artifact",
  "skill_mcp_dependency_install", "remote_plugin", "tool_suggest",
];
const multiAgentFeatures = ["multi_agent", "multi_agent_v2"];
export const codexSubagentArgs = multiAgentFeatures.flatMap((name) => ["--disable", name]);
export const codexPlanArgs = [
  ...codexSubagentArgs,
  ...disabledFeatures.flatMap((name) => ["--disable", name]),
  "-c", "notify=[]", "-c", 'web_search="disabled"',
];

export async function verifyCodexSubagentsDisabled(rpc: RpcConnection, cwd: string) {
  const { config } = await rpc.request<ConfigReadResponse>("config/read", { cwd });
  const features = config.features;
  if (!features || typeof features !== "object" || Array.isArray(features) || multiAgentFeatures.some((key) => features[key] !== false))
    throw new Error(SUBAGENT_POLICY_DENIED);
}

export async function codexPlanConfig(rpc: RpcConnection, cwd: string) {
  const presets = await rpc.request<{ data: { mode: CollaborationMode["mode"] }[] }>("collaborationMode/list", {});
  if (!presets.data.some((p) => p.mode === "plan")) throw new Error(CODEX_PLAN_POLICY_ERROR);
  // The experimental schema adds managed hooks to the stable response.
  const { requirements } = await rpc.request<{ requirements: { hooks?: unknown; featureRequirements?: Record<string, boolean> } | null }>("configRequirements/read", {});
  if (requirements?.hooks || [...disabledFeatures, ...multiAgentFeatures].some((key) => requirements?.featureRequirements?.[key] === true))
    throw new Error(CODEX_PLAN_POLICY_ERROR);
  const { config } = await rpc.request<ConfigReadResponse>("config/read", { cwd });
  const features = config.features;
  if (!features || typeof features !== "object" || Array.isArray(features) || [...disabledFeatures, ...multiAgentFeatures].some((key) => features[key] !== false)
    || config.web_search !== "disabled" || !Array.isArray(config.notify) || config.notify.length)
    throw new Error(CODEX_PLAN_POLICY_ERROR);
  // An empty TOML table merges with inherited servers; explicitly disable each
  // configured entry before startup, including previously trusted stdio servers.
  const servers = config.mcp_servers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) throw new Error(CODEX_PLAN_POLICY_ERROR);
  return { mcp_servers: Object.fromEntries(Object.keys(servers).map((name) => [name, { enabled: false }])) };
}

export async function verifyPlanMcp(rpc: RpcConnection, threadId: string) {
  const inventory = await rpc.request<ListMcpServerStatusResponse>("mcpServerStatus/list", { threadId });
  if (inventory.nextCursor || inventory.data.some((server) => server.runtimeStatus !== "disabled"))
    throw new Error(CODEX_PLAN_POLICY_ERROR);
}
