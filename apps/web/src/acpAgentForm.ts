import { acpConfirmText, type ClientCommand, type CustomAcpAgentInfo } from "@seework/shared";

/** نموذج «إضافة وكيل ACP» كما يكتبه المستخدم */
export interface AcpAgentForm {
  label: string;
  command: string;
  /** وسيط في كل سطر، كما هو */
  args: string;
  /** value = null: القيمة المحفوظة تبقى (القيم ما ترجع من الخادم) */
  env: { name: string; value: string | null }[];
}

export const emptyAgentForm = (): AcpAgentForm => ({ label: "", command: "", args: "", env: [] });

export const formFromAgent = (a: CustomAcpAgentInfo): AcpAgentForm => ({
  label: a.label,
  command: a.command,
  args: a.args.join("\n"),
  env: a.envKeys.map((name) => ({ name, value: null })),
});

/**
 * الوسائط: سطر لكل وسيط وبدون أي تفسير (لا تنصيص ولا متغيرات ولا تقسيم على المسافات)، فاللي تكتبه يوصل للوكيل كما هو.
 * الأسطر الفاضية تنشال، ونهاية السطر في ويندوز (\r) ما تدخل في الوسيط.
 */
export const parseArgs = (text: string): string[] =>
  text
    .split("\n")
    .map((l) => l.replace(/\r$/, ""))
    .filter((l) => l.length > 0);

/**
 * يجهّز أمر الحفظ. needsConfirm = وكيل جديد، أو تغيّر الأمر أو الوسائط أو متغيرات البيئة (اسم أو قيمة جديدة)،
 * أو الملف تغيّر من برا SeeWork. وقتها لازم تأكيد صريح قبل الإرسال، والتأكيد نصه confirmText بالضبط.
 */
export function prepareSave(form: AcpAgentForm, existing?: CustomAcpAgentInfo): { command: Extract<ClientCommand, { type: "acp-agent-save" }>; needsConfirm: boolean; confirmText: string } {
  const command = form.command.trim();
  const args = parseArgs(form.args);
  const rows = form.env.filter((r) => r.name.trim() || (r.value ?? "").length);
  const env: Record<string, string | null> = {};
  for (const r of rows) env[r.name.trim()] = r.value;
  const envKeys = Object.keys(env);
  const confirmText = acpConfirmText({ command, args, envKeys });
  const needsConfirm =
    !existing ||
    !!existing.needsConfirm ||
    existing.command !== command ||
    JSON.stringify(existing.args) !== JSON.stringify(args) ||
    acpConfirmText({ command, args, envKeys: existing.envKeys }) !== confirmText ||
    Object.values(env).some((v) => v !== null);
  return {
    command: { type: "acp-agent-save", ...(existing ? { id: existing.id } : {}), label: form.label.trim(), command, args, env },
    needsConfirm,
    confirmText,
  };
}
