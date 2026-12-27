import { ASK_TOOL } from "@seework/shared";

// An allowlist is intentional. Unknown tools, MCP, shells and delegated agents
// must never inherit a session's normal automatic approvals while planning.
// view_image is read-only: it only loads an image file for the model to see.
// Codex's native plan mode advertises it, so it must be allowed here too.
export const PLAN_TOOLS = ["Read", "Glob", "Grep", ASK_TOOL, "view_image"];
