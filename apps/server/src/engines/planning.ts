import { ASK_TOOL } from "@kecode/shared";

// An allowlist is intentional. Unknown tools, MCP, shells and delegated agents
// must never inherit a session's normal automatic approvals while planning.
export const PLAN_TOOLS = ["Read", "Glob", "Grep", ASK_TOOL];
