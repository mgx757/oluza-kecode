import type { Engine } from "@seework/shared";

/**
 * سجل الوكلاء في صفحة «الوكلاء» (الواجهة فقط). المدعوم منه مربوط بمحرّك حقيقي (engine)،
 * والباقي «قريباً»: يظهر في الشريط بس، وما يدخل في أي مختار محرّك أو فحص أو مهام (تلك تقرأ ENGINES من shared).
 */
export type AgentKind = "cli" | "cloud" | "ide";
export type AgentPlatform = "windows" | "macos" | "linux" | "web";

export interface AgentEntry {
  id: string;
  name: string;
  provider: string;
  kind: AgentKind;
  platforms: AgentPlatform[];
  status: "supported" | "soon";
  /** المحرّك المربوط (للمدعوم، ولـ Cursor اللي له شعار) */
  engine?: Engine;
  /** ملاحظة تظهر في بطاقة «قريباً» */
  note?: string;
}

export const AGENT_KIND_LABEL: Record<AgentKind, string> = { cli: "وكلاء الطرفية", cloud: "وكلاء سحابيون", ide: "بيئات تطوير" };
export const AGENT_KIND_ONE: Record<AgentKind, string> = { cli: "وكيل طرفية", cloud: "وكيل سحابي", ide: "بيئة تطوير" };
export const PLATFORM_LABEL: Record<AgentPlatform, string> = { windows: "ويندوز", macos: "macOS", linux: "Linux", web: "الويب" };
const DESKTOP: AgentPlatform[] = ["windows", "macos", "linux"];

export const AGENT_REGISTRY: AgentEntry[] = [
  { id: "claude-code", name: "Claude", provider: "Anthropic", kind: "cli", platforms: DESKTOP, status: "supported", engine: "claude-code" },
  { id: "codex", name: "Codex", provider: "OpenAI", kind: "cli", platforms: DESKTOP, status: "supported", engine: "codex" },
  { id: "cursor", name: "Cursor", provider: "Anysphere", kind: "ide", platforms: DESKTOP, status: "soon", engine: "cursor" },
  // TEMP: agent placeholders — «قريباً» فقط، تنحذف أو تترقّى لمدعومة لاحقاً
  { id: "opencode", name: "OpenCode", provider: "مفتوح المصدر", kind: "cli", platforms: DESKTOP, status: "soon" },
  { id: "gemini-cli", name: "Gemini CLI", provider: "Google", kind: "cli", platforms: DESKTOP, status: "soon" },
  { id: "copilot-cli", name: "GitHub Copilot CLI", provider: "GitHub", kind: "cli", platforms: DESKTOP, status: "soon" },
  { id: "grok-build", name: "Grok Build", provider: "xAI", kind: "cli", platforms: DESKTOP, status: "soon" },
  { id: "muse-code", name: "Muse Code", provider: "Meta", kind: "cli", platforms: ["macos", "linux"], status: "soon", note: "لا يدعم ويندوز بعد" },
  { id: "devin", name: "Devin", provider: "Cognition", kind: "cloud", platforms: ["web"], status: "soon" },
  { id: "jules", name: "Jules", provider: "Google", kind: "cloud", platforms: ["web"], status: "soon" },
  { id: "antigravity", name: "Antigravity", provider: "Google", kind: "ide", platforms: DESKTOP, status: "soon" },
  // TEMP: agent placeholders (end)
];

export const AGENT_KINDS: AgentKind[] = ["cli", "cloud", "ide"];

/** الشريط: مجموعات حسب النوع، والمدعوم أولاً داخل كل مجموعة */
export function agentGroups(list: AgentEntry[] = AGENT_REGISTRY): { kind: AgentKind; items: AgentEntry[] }[] {
  return AGENT_KINDS.map((kind) => ({ kind, items: list.filter((a) => a.kind === kind).sort((a, b) => (a.status === b.status ? 0 : a.status === "supported" ? -1 : 1)) })).filter((g) => g.items.length);
}

/** حرفين للأيقونة المحايدة (بدون شعارات طرف ثالث) */
export const monogram = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
