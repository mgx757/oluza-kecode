// البروتوكول المشترك بين الواجهة والخادم.
// أي تغيير هنا يظهر فوراً كخطأ type في الطرفين.

/** تعديل ملف مقترح من الوكيل وينتظر موافقة المستخدم */
export interface PendingEdit {
  id: string;
  tool: "Edit" | "MultiEdit" | "Write";
  filePath: string;
  /** المحتوى الحالي للملف (فارغ إذا الملف جديد) */
  before: string;
  /** المحتوى بعد تطبيق التعديل */
  after: string;
}

/** طلب إذن لأداة غير تعديل الملفات (مثل Bash) */
export interface PendingTool {
  id: string;
  tool: string;
  input: Record<string, unknown>;
}

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  costUsd: number;
}

export type SessionStatus = "idle" | "running" | "awaiting-approval" | "error";

export interface SessionInfo {
  id: string;
  cwd: string;
  status: SessionStatus;
  usage: UsageTotals;
}

/** رسائل الخادم → الواجهة */
export type ServerEvent =
  | { type: "session"; session: SessionInfo }
  | { type: "assistant-text"; sessionId: string; text: string }
  | { type: "tool-use"; sessionId: string; tool: string; summary: string }
  | { type: "edit-request"; sessionId: string; edit: PendingEdit }
  | { type: "tool-request"; sessionId: string; request: PendingTool }
  | { type: "approval-resolved"; sessionId: string; id: string; approved: boolean }
  | { type: "turn-done"; sessionId: string; usage: UsageTotals; turnCostUsd: number }
  | { type: "error"; sessionId?: string; message: string };

/** رسائل الواجهة → الخادم */
export type ClientCommand =
  | { type: "start-session"; cwd: string }
  | { type: "prompt"; sessionId: string; text: string }
  | { type: "approve"; sessionId: string; id: string }
  | { type: "reject"; sessionId: string; id: string; reason?: string }
  | { type: "interrupt"; sessionId: string };

export const EDIT_TOOLS = ["Edit", "MultiEdit", "Write"] as const;

export const emptyUsage = (): UsageTotals => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  costUsd: 0,
});
