/** Shared denial for native delegation until this engine path has a verified boundary. */
export const SUBAGENT_POLICY_DENIED = "SeeWork أوقف طلب الوكيل الفرعي لأن حدود صلاحياته غير متحققة.";

/** Claude Code's direct agent, workflow, and agent-team entry points. */
export const CLAUDE_DELEGATION_TOOLS = ["Agent", "Task", "Workflow", "TeamCreate", "SendMessage"] as const;

export function isClaudeDelegationTool(name: string): boolean {
  return (CLAUDE_DELEGATION_TOOLS as readonly string[]).includes(name);
}
