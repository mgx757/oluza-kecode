import path from "node:path";
import { pathToFileURL } from "node:url";
import { createTwoFilesPatch } from "diff";
import { isReasoningEffort, MULTI_ANSWER_SEPARATOR, type AskQuestion, type EngineCommand, type ModelChoice, type ReasoningEffort } from "@seework/shared";
import type * as acp from "@agentclientprotocol/sdk";
import { clip } from "../log.js";
import { GATE_PREFIX, mcpCall } from "./acp-mcp.js";
import { commandName, commandText } from "./command-metadata.js";
import type { ApprovalRequest, EditProposal, SavedAttachment } from "./types.js";

/**
 * تحويلات ACP ← SeeWork بدون أي حالة ولا عمليات (تنختبر لحالها).
 * المحوّل (acp.ts) يملك الاتصال، وهنا بس: طلب الإذن ← بطاقة موافقة، الـ diff ← اقتراح تعديل،
 * إعدادات الجلسة ← نماذج ومستويات تفكير، والرسالة ← كتل محتوى.
 */

/** أداة كما يعرفها المحوّل: آخر نسخة مدموجة من tool_call وكل tool_call_update بعده */
export type KnownToolCall = Partial<acp.ToolCall> & { toolCallId: string };

/** يدمج تحديث أداة فوق المعروف عنها (الحقول الغايبة أو null ما تمسح الموجود) */
export function mergeToolCall(prev: KnownToolCall | undefined, update: acp.ToolCallUpdate | acp.ToolCall): KnownToolCall {
  const out: KnownToolCall = { ...(prev ?? {}), toolCallId: update.toolCallId };
  for (const [k, v] of Object.entries(update)) if (v !== null && v !== undefined) (out as Record<string, unknown>)[k] = v;
  return out;
}

/**
 * أداة MCP: «خادم/أداة» من طلبها (Cursor عنوانه «MCP: tool» بدون اسم). خادم المستخدم باسمه هو، بدون بادئة وسيطنا.
 * null = مو أداة MCP معروفة
 */
export function mcpTarget(call: KnownToolCall): string | null {
  const m = mcpCall(call);
  return m ? clip(`${m.server.startsWith(GATE_PREFIX) ? m.server.slice(GATE_PREFIX.length) : m.server}/${m.tool}`, 80) : null;
}

/** أداة بدون أي معلومة تنعرض (Cursor: «MCP: tool» ومدخلات فاضية)؛ تفاصيلها تجي في تحديث لاحق */
export function placeholderTool(call: KnownToolCall): boolean {
  const raw = call.rawInput;
  const empty = raw === undefined || raw === null || (typeof raw === "object" && Object.keys(raw as object).length === 0);
  return empty && !call.locations?.length && !call.content?.length && /^MCP: ?tool$/i.test((call.title ?? "").trim());
}

/** اسم الأداة في سطر المحادثة (نفس أسماء Claude وCodex حتى تتوحّد الأيقونات والملخصات) */
export function toolLabel(call: KnownToolCall): string {
  if (mcpTarget(call)) return "MCP";
  switch (call.kind) {
    case "edit":
    case "delete":
    case "move":
      return "Edit";
    case "execute":
      return "Shell";
    case "read":
      return "Read";
    case "search":
      return "Grep";
    case "fetch":
      return "WebFetch";
    case "think":
      return "Think";
    default:
      return clip(call.name || call.title || "Tool", 60);
  }
}

/** الأمر اللي بيشغّله الوكيل: من rawInput لو فيه، وإلا العنوان */
export function commandOf(call: KnownToolCall): string {
  const raw = call.rawInput as Record<string, unknown> | undefined;
  const cmd = raw?.command ?? raw?.cmd;
  if (typeof cmd === "string" && cmd.trim()) return cmd;
  if (Array.isArray(cmd) && cmd.every((c) => typeof c === "string")) return cmd.join(" ");
  return call.title ?? "";
}

/** ملخص سطر الأداة: مسار نسبي للملفات، والأمر للـ shell، والعنوان لغيرها */
export function toolSummary(call: KnownToolCall, cwd: string): string {
  const mcp = mcpTarget(call);
  if (mcp) return mcp;
  if (call.kind === "execute") return clip(commandOf(call), 160);
  const file = call.locations?.[0]?.path ?? diffsOf(call)[0]?.path;
  if (file) return relativeIfInside(cwd, file);
  return clip(call.title ?? "", 160);
}

export function relativeIfInside(cwd: string, file: string): string {
  const rel = path.relative(cwd, path.resolve(cwd, file));
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : file;
}

export const diffsOf = (call: KnownToolCall): acp.Diff[] =>
  (call.content ?? []).filter((c): c is acp.Diff & { type: "diff" } => c?.type === "diff" && typeof c.path === "string" && typeof c.newText === "string");

/**
 * diff من ACP ← اقتراح تعديل بالمحتوى الكامل بعده (حتى يعرض Session نفس الـ diff اللي بيصير فعلاً).
 * التوثيق يقول oldText/newText محتوى الملف، لكن بعض الوكلاء يرسلون الجزء المتغيّر بس (مثل old_string في Claude)،
 * فنطبّقه على المحتوى الحالي لو كان موجوداً فيه مرة وحدة بالضبط. غير كذا نعرضه خاماً بدل نتيجة تقريبية.
 * current = null: الملف غير موجود.
 */
export function editProposal(d: acp.Diff, current: string | null): EditProposal {
  const oldText = d.oldText ?? null;
  const newText = d.newText;
  if (current === null) {
    if (!oldText) return { filePath: d.path, change: "content", after: newText };
  } else {
    if (oldText === null) return { filePath: d.path, change: "content", after: newText };
    if (current === oldText) return { filePath: d.path, change: "content", after: newText };
    if (oldText && current.split(oldText).length === 2) return { filePath: d.path, change: "content", after: current.replace(oldText, () => newText) };
  }
  return { filePath: d.path, change: "patch", diff: createTwoFilesPatch(d.path, d.path, oldText ?? "", newText) };
}

/**
 * طلب إذن ACP ← طلب موافقة SeeWork. الـ diffs تحتاج المحتوى الحالي (read)؛ null = ما نقدر نعرضه للمستخدم،
 * والمحوّل يرفضه بدل ما يوافق على شي ما شافه.
 */
export async function toApproval(
  call: KnownToolCall,
  ctx: { cwd: string; signal: AbortSignal; sessionId?: string; read: (file: string) => Promise<string | null> },
): Promise<ApprovalRequest | null> {
  const origin = ctx.sessionId ? { sessionId: ctx.sessionId } : undefined;
  const base = { signal: ctx.signal, ...(origin ? { origin } : {}) };
  const tool = (name: string, input: Record<string, unknown>): ApprovalRequest => ({ kind: "tool", tool: name, input, callId: call.toolCallId, ...base });

  const diffs = diffsOf(call);
  if (diffs.length) {
    const files: EditProposal[] = [];
    for (const d of diffs) files.push(editProposal(d, await ctx.read(path.resolve(ctx.cwd, d.path))));
    return { kind: "edit", files, ...base };
  }
  // خادم MCP من إعدادات الوكيل نفسه: بطاقة باسمه وأداته ومدخلاته (Antigravity يرسلها كأنها أمر طرفية)
  const mcp = mcpCall(call);
  if (mcp) return tool(clip(`mcp__${mcp.server}__${mcp.tool}`, 200), mcp.args && typeof mcp.args === "object" && !Array.isArray(mcp.args) ? (mcp.args as Record<string, unknown>) : { description: clip(call.title ?? mcp.tool, 300) });
  const raw = (call.rawInput ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  switch (call.kind) {
    case "execute": {
      const command = commandOf(call);
      if (!command.trim()) return null;
      return tool("Shell", { command, cwd: str(raw.cwd) ?? str(raw.dir_path) ?? ctx.cwd });
    }
    case "delete": {
      const files = (call.locations ?? []).map((l): EditProposal => ({ filePath: l.path, change: "delete" }));
      return files.length ? { kind: "edit", files, ...base } : null;
    }
    case "fetch": {
      const url = str(raw.url) ?? str(raw.uri) ?? call.title;
      return url ? tool("WebFetch", { url }) : null;
    }
    case "read":
    case "search": {
      const file = call.locations?.[0]?.path;
      return file ? tool("Read", { file_path: path.resolve(ctx.cwd, file) }) : tool("Grep", { pattern: call.title ?? "" });
    }
    default: {
      // أداة ما نعرف نوعها (MCP، تبديل وضع، …): بطاقة باسمها وعنوانها ومدخلاتها كما هي
      if (!call.title && !call.name) return null;
      const input: Record<string, unknown> = { description: clip(call.title ?? call.name ?? "", 300) };
      if (call.rawInput !== undefined) input.input = call.rawInput;
      return tool(clip(call.name || call.title || "Tool", 60), input);
    }
  }
}

/**
 * يختار رد الإذن: موافقة = allow_once بس (أبداً allow_always، حتى كل طلب يمر على SeeWork)،
 * ورفض = reject_once ثم reject_always. ما فيه خيار مناسب = cancelled.
 */
export function permissionOutcome(options: acp.PermissionOption[], approved: boolean): acp.RequestPermissionOutcome {
  const order: acp.PermissionOptionKind[] = approved ? ["allow_once"] : ["reject_once", "reject_always"];
  for (const kind of order) {
    const option = options.find((o) => o.kind === kind);
    if (option) return { outcome: "selected", optionId: option.optionId };
  }
  return { outcome: "cancelled" };
}

/** وسائط وضع الجلسة اللي تتجاوز الموافقات (yolo وأخواتها): ما نشتغل فيها أبداً */
const UNSAFE_MODE = /yolo|bypass|danger|full[\s_-]?access|auto[\s_-]?(approve|accept|edit|run)|accept[\s_-]?edits|(auto|allow|approve|trust)[\s_-]?(pilot|all)|approve[\s_-]?for[\s_-]?me|never[\s_-]?ask|don'?t[\s_-]?ask|no[\s_-]?confirm/i;
const SAFE_MODE = /^(default|ask|manual|normal|agent|code|build|supervised)$/i;

export const unsafeMode = (mode: { id: string; name?: string } | undefined): boolean => !!mode && (UNSAFE_MODE.test(mode.id) || UNSAFE_MODE.test(mode.name ?? ""));

/** وضع آمن بديل لو الوضع الحالي يتجاوز الموافقات؛ undefined = الحالي آمن أو ما فيه بديل */
export function safeModeFor(state: acp.SessionModeState | null | undefined): { needed: boolean; modeId?: string } {
  if (!state) return { needed: false };
  const current = state.availableModes.find((m) => m.id === state.currentModeId) ?? { id: state.currentModeId };
  if (!unsafeMode(current)) return { needed: false };
  const safe = state.availableModes.find((m) => SAFE_MODE.test(m.id) || (SAFE_MODE.test(m.name) && !unsafeMode(m))) ?? state.availableModes.find((m) => !unsafeMode(m));
  return { needed: true, modeId: safe?.id };
}

/** مفتاح تشغيل يتجاوز الموافقات (مثل «Allow all» = on)، مو قائمة أوضاع */
const SWITCH_ON = /^(on|true|yes|enabled?)$/i;
const SWITCH_OFF = /^(off|false|no|disabled?)$/i;

/** خيارات الجلسة اللي تتجاوز الموافقات: خيار الوضع (category "mode")، أو مفتاح تشغيل اسمه نفسه يتجاوزها. يرجع أول واحد يحتاج تبديل */
export function safeModeOption(options: acp.SessionConfigOption[] | null | undefined): { needed: boolean; configId?: string; value?: string | boolean } {
  for (const o of options ?? []) {
    if (o.category === "mode" || !unsafeMode(o)) continue;
    if (o.type === "boolean") {
      if (o.currentValue) return { needed: true, configId: o.id, value: false };
    } else if (SWITCH_ON.test(o.currentValue)) return { needed: true, configId: o.id, value: flatOptions(o.options).find((v) => SWITCH_OFF.test(v.value))?.value };
  }
  const opt = (options ?? []).find((o) => o.category === "mode" && o.type === "select") as (acp.SessionConfigOption & { type: "select" } & acp.SessionConfigSelect) | undefined;
  if (!opt) return { needed: false };
  const values = flatOptions(opt.options);
  const current = values.find((v) => v.value === opt.currentValue) ?? { value: opt.currentValue, name: "" };
  if (!unsafeMode({ id: current.value, name: current.name })) return { needed: false };
  const safe = values.find((v) => SAFE_MODE.test(v.value)) ?? values.find((v) => !unsafeMode({ id: v.value, name: v.name }));
  return { needed: true, configId: opt.id, value: safe?.value };
}

const flatOptions = (opts: acp.SessionConfigSelectOptions): acp.SessionConfigSelectOption[] =>
  (opts as (acp.SessionConfigSelectOption | acp.SessionConfigSelectGroup)[]).flatMap((o) => ("options" in o && Array.isArray(o.options) ? o.options : [o as acp.SessionConfigSelectOption]));

type SelectOption = acp.SessionConfigOption & { type: "select" } & acp.SessionConfigSelect;
const selectBy = (options: acp.SessionConfigOption[] | null | undefined, category: string): SelectOption | undefined =>
  (options ?? []).find((o) => o.category === category && o.type === "select") as SelectOption | undefined;

/** النماذج من إعدادات الجلسة (category "model") */
export function modelState(options: acp.SessionConfigOption[] | null | undefined): { configId: string; current: string; choices: ModelChoice[] } | null {
  const opt = selectBy(options, "model");
  if (!opt) return null;
  const choices = flatOptions(opt.options).map((o) => ({ value: o.value, label: clip(o.name || o.value, 80), ...(o.description ? { description: clip(o.description, 200) } : {}) }));
  return choices.length ? { configId: opt.id, current: opt.currentValue, choices } : null;
}

/** مستويات التفكير (category "thought_level") اللي أسماؤها من مستويات SeeWork */
export function effortState(options: acp.SessionConfigOption[] | null | undefined): { configId: string; current: string; efforts: ReasoningEffort[] } | null {
  const opt = selectBy(options, "thought_level");
  if (!opt) return null;
  const efforts = flatOptions(opt.options).map((o) => o.value).filter(isReasoningEffort);
  return efforts.length ? { configId: opt.id, current: opt.currentValue, efforts } : null;
}

/** أوامر الوكيل ← أوامر SeeWork (نفس فلترة الأسماء والنصوص في بقية المحرّكات) */
export function toCommands(list: acp.AvailableCommand[]): EngineCommand[] {
  const out: EngineCommand[] = [];
  for (const c of list) {
    const name = commandName(c.name);
    if (!name) continue;
    const hint = (c.input as { hint?: unknown } | null | undefined)?.hint;
    out.push({ name, description: commandText(c.description), ...(typeof hint === "string" && hint ? { argumentHint: commandText(hint, 80) } : {}) });
  }
  return out;
}

/**
 * رسالة المستخدم ← كتل ACP. النص دايماً؛ الصور كصور لو الوكيل يدعمها؛ وأي مرفق ثاني رابط ملف (resource_link)
 * لأن كل وكيل ACP لازم يدعمه، والوكيل يقرأه بنفسه (fs/read_text_file يسمح بمجلد المرفقات).
 */
export function promptBlocks(
  text: string,
  attachments: (SavedAttachment & { data?: string })[],
  caps: acp.PromptCapabilities | undefined,
): acp.ContentBlock[] {
  const blocks: acp.ContentBlock[] = [];
  if (text) blocks.push({ type: "text", text });
  for (const a of attachments) {
    if (caps?.image && a.mime.startsWith("image/") && a.data) blocks.push({ type: "image", mimeType: a.mime, data: a.data });
    else blocks.push({ type: "resource_link", name: a.name, uri: pathToFileURL(a.path).href, mimeType: a.mime });
  }
  if (!blocks.length) blocks.push({ type: "text", text: "" });
  return blocks;
}

/** نص كتلة محتوى (للرسائل والتفكير)؛ غير النص يتجاهل */
export const blockText = (b: acp.ContentBlock | undefined): string => (b?.type === "text" && typeof b.text === "string" ? b.text : "");

/** يقص قراءة fs/read_text_file بـ line (من 1) وlimit (عدد الأسطر) */
export function sliceLines(content: string, line?: number | null, limit?: number | null): string {
  if (!line && !limit) return content;
  const lines = content.split("\n");
  const start = Math.max(0, (line ?? 1) - 1);
  const end = limit ? start + Math.max(0, limit) : lines.length;
  return lines.slice(start, end).join("\n");
}

// ------------------------------------------------------------------ الأسئلة (elicitation)

const YES = "نعم";
const NO = "لا";
const MAX_ELICITATION_FIELDS = 4;

/** حقل من نموذج elicitation مع سؤال البطاقة المقابل له */
export interface ElicitationField {
  key: string;
  ask: AskQuestion;
  /** كيف نحوّل جواب البطاقة (نص) لقيمة الحقل */
  kind: "choice" | "multi" | "boolean" | "text" | "number" | "integer";
  /** label الخيار ← const الحقيقي (للاختيار) */
  values: Map<string, string>;
}

/**
 * نموذج elicitation (mode=form) ← أسئلة بطاقة SeeWork.
 * اختيار (enum/oneOf/array) = خيارات، boolean = نعم/لا، string وأرقام = إجابة حرة (بطاقة بدون خيارات).
 * أكثر من 4 حقول أو نوع ما نعرفه = null (نرد decline بدل بطاقة ناقصة).
 */
export function elicitationFields(schema: acp.ElicitationSchema | undefined, message: string): ElicitationField[] | null {
  const props = Object.entries(schema?.properties ?? {});
  if (!props.length || props.length > MAX_ELICITATION_FIELDS) return null;
  const out: ElicitationField[] = [];
  const seen = new Set<string>();
  for (const [key, raw] of props) {
    const p = raw as Record<string, unknown> & { type: string };
    let question = clip(String(p.title || p.description || (props.length === 1 ? message : "") || key).trim(), 300);
    if (seen.has(question)) question = `${question} (${key})`;
    seen.add(question);
    const header = props.length === 1 ? "" : clip(String(schema?.title || ""), 40);
    const base = { question, header };
    const choices = (list: unknown): { values: Map<string, string>; options: AskQuestion["options"] } | null => {
      if (!Array.isArray(list) || !list.length) return null;
      const values = new Map<string, string>();
      const options: AskQuestion["options"] = [];
      for (const o of list as unknown[]) {
        const item = typeof o === "string" ? { const: o, title: o, description: "" } : (o as { const?: unknown; title?: unknown; description?: unknown });
        if (typeof item.const !== "string") return null;
        const label = typeof item.title === "string" && item.title.trim() ? item.title.trim() : item.const;
        if (values.has(label)) return null;
        values.set(label, item.const);
        options.push({ label, description: typeof item.description === "string" ? item.description : "" });
      }
      return { values, options };
    };
    if (p.type === "boolean") {
      out.push({ key, kind: "boolean", values: new Map(), ask: { ...base, multiSelect: false, options: [{ label: YES, description: "" }, { label: NO, description: "" }] } });
    } else if (p.type === "string") {
      const c = p.enum || p.oneOf ? choices(p.oneOf ?? p.enum) : null;
      if ((p.enum || p.oneOf) && !c) return null;
      out.push(c ? { key, kind: "choice", values: c.values, ask: { ...base, multiSelect: false, options: c.options } } : { key, kind: "text", values: new Map(), ask: { ...base, multiSelect: false, options: [] } });
    } else if (p.type === "number" || p.type === "integer") {
      out.push({ key, kind: p.type, values: new Map(), ask: { ...base, multiSelect: false, options: [] } });
    } else if (p.type === "array") {
      const items = p.items as Record<string, unknown> | undefined;
      const c = choices(items?.anyOf ?? items?.enum);
      if (!c) return null;
      out.push({ key, kind: "multi", values: c.values, ask: { ...base, multiSelect: true, options: c.options } });
    } else return null;
  }
  return out;
}

/** جواب البطاقة (نص) ← قيمة الحقل؛ undefined = ما نقدر نحوّله (نرد decline) */
export function elicitationValue(field: ElicitationField, answer: string): acp.ElicitationContentValue | undefined {
  const text = answer.trim();
  switch (field.kind) {
    case "boolean":
      return text === YES ? true : text === NO ? false : undefined;
    case "choice":
      return field.values.get(text) ?? text;
    case "multi": {
      const picked = text.split(MULTI_ANSWER_SEPARATOR).map((x) => x.trim()).filter(Boolean);
      return picked.length ? picked.map((x) => field.values.get(x) ?? x) : undefined;
    }
    case "number":
    case "integer": {
      const n = Number(text);
      return text && Number.isFinite(n) && (field.kind === "number" || Number.isInteger(n)) ? n : undefined;
    }
    default:
      return text;
  }
}
