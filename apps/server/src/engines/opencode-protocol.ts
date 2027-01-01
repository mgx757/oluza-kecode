/**
 * أنواع OpenCode V2 HttpApi اللي نستخدمها بس، منقولة يدوياً من مواصفة `GET /openapi.json` لـ opencode 2.4.4
 * (docs/opencode-compat.md). الواجهة موسومة تجريبية، فأي تغيير هنا يمر على MIN_OPENCODE_VERSION.
 * ما نستخدم @opencode/sdk: يسحب effect وحزمة الخادم كاملة لأجل ~15 مساراً.
 */

export type PermissionEffect = "allow" | "deny" | "ask";

/** قاعدة صلاحية: action مثل edit وshell وwebfetch، وresource نمط (* = الكل) */
export interface PermissionRule {
  action: string;
  resource: string;
  effect: PermissionEffect;
}

/** رد طلب الإذن. SeeWork يرسل once أو reject فقط، أبداً always (موافقة دائمة داخل OpenCode) */
export type PermissionDecision = "once" | "reject";

export interface ModelRef {
  providerID: string;
  id: string;
  variant?: string;
}

export interface TokenUsage {
  input: number;
  output: number;
  reasoning: number;
  cache: { read: number; write: number };
}

export interface SessionInfo {
  id: string;
  parentID?: string | null;
  projectID?: string;
  model?: ModelRef;
  cost?: number;
  tokens?: TokenUsage;
  permissions?: PermissionRule[];
  location?: { directory: string };
}

export interface ServerInfo {
  version: string;
  pid?: number;
}

export interface ModelInfo {
  id: string;
  modelID?: string;
  providerID: string;
  name: string;
  type?: string;
  enabled: boolean;
  status?: "alpha" | "beta" | "deprecated" | "active";
  /** اختياري: النموذج الافتراضي في 2.4.4 ممكن يجي بدونه */
  variants?: { id: string }[];
  /** السعر لكل مليون توكن (شرائح)؛ المجاني كله أصفار */
  cost?: { input?: number; output?: number }[];
  limit?: { context?: number; input?: number; output?: number };
  capabilities?: { tools?: boolean };
  /** إعدادات الاتصال؛ نقرأ منها العنوان بس (فيها المفتاح) */
  settings?: { baseURL?: unknown };
}

export interface ProviderInfo {
  id: string;
  name: string;
}

export interface IntegrationInfo {
  id: string;
  name?: string;
  /** اتصالات محفوظة (بدون أسرار: type وid وlabel وmethod) */
  connections?: unknown[];
}

export interface CommandInfo {
  name: string;
  description?: string;
}

export interface PermissionRequest {
  id: string;
  sessionID: string;
  action: string;
  resources: string[];
  save?: string[];
  metadata?: Record<string, unknown>;
  source?: { type: "tool"; messageID: string; id: string };
  message?: string;
}

export interface FormOption {
  value: string;
  label: string;
  description?: string;
}

export interface FormField {
  key: string;
  type: "string" | "number" | "integer" | "boolean" | "multiselect" | "external";
  title?: string;
  description?: string;
  required?: boolean;
  hidden?: boolean;
  options?: FormOption[];
  custom?: boolean;
}

export interface FormInfo {
  id: string;
  sessionID: string;
  title: string;
  fields: FormField[];
}

export interface UsageMeter {
  percent: number;
  limited: boolean;
  resetsAt: number;
}

export interface UsageLimits {
  workspace: { id: string; name?: string; usageURL: string };
  go?: { rolling: UsageMeter; weekly: UsageMeter; monthly: UsageMeter };
  budgets: { id: string; limit: number; spent: number; resetsAt: number }[];
}

export interface StructuredError {
  type: string;
  message: string;
}

/** حدث من GET /api/event (كل سطر data: حدث JSON واحد) */
export interface OpenCodeEvent {
  id?: string;
  type: string;
  data?: Record<string, unknown>;
}
