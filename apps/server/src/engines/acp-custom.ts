import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";
import {
  ACP_FOREIGN_ENV,
  CUSTOM_ACP_ID,
  CUSTOM_ACP_LIMITS,
  ENGINES,
  ENV_NAME,
  acpConfirmText,
  isCustomAcpEngine,
  setCustomEngines,
  type CustomAcpAgentInfo,
  type CustomAcpEngine,
} from "@kecode/shared";
import { atomicWriteFileSync } from "../atomic.js";
import { userDataDir } from "../datadir.js";
import { getLogger, scope } from "../log.js";
import { resolveCommand } from "./check.js";
import { FOREIGN_KEYS, scriptProblem, setCustomAcpSpecs, type AcpAgentSpec } from "./acp-agents.js";

const log = scope("check");

/**
 * وكلاء ACP يضيفهم المستخدم من الإعدادات بدون تعديل الكود. ينحفظون في acp-agents.json داخل مجلد بيانات Kecode
 * (مو في المستودع ولا في مجلد المشروع)، ويشتغلون بنفس المحوّل (acp.ts) ونفس الفحص (acp-probe.ts).
 *
 * الأمان:
 * - الأمر والوسائط يحتاجون تأكيداً صريحاً من المستخدم عند الإضافة وعند أي تغيير فيهم أو في متغيرات البيئة
 *   (confirm = acpConfirmText للقيم المرسلة نفسها). الملف يحفظ بصمة آخر تشغيل انوافق عليه، ولو تغيّر الملف من برا
 *   Kecode ما يشتغل الوكيل لين يتأكد من جديد (حماية من التعديل اليدوي الغلط، مو من برنامج خبيث يقدر يكتب في مجلد البيانات).
 * - الملفات التنفيذية: spawn مباشر بالوسائط كما هي. .cmd/.bat (ويندوز): عن طريق cmd.exe بوسائط حرفية وبشرط أن كل وسيط
 *   يطابق ^[\w.:-]+$ وإلا يرفض الحفظ؛ .ps1 ترفض (acp-agents.ts → customLaunch وscriptProblem).
 * - متغيرات البيئة: ما تقبل مفاتيح المزوّدين الثانيين ولا KECODE_، وacpEnvironment يشيلها كمان من بيئة Kecode.
 *   قيمها ما ترجع للواجهة ولا تنكتب في السجل.
 */

export const customAgentsFile = () => path.join(userDataDir(), "acp-agents.json");

interface StoredAgent {
  id: CustomAcpEngine;
  label: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  /** بصمة آخر أمر وافق عليه المستخدم (sha256) */
  confirmed: string;
}

export interface SaveAgentInput {
  id?: unknown;
  label: unknown;
  command: unknown;
  args: unknown;
  env: unknown;
  confirm?: unknown;
}

const CONTROL = /[\u0000-\u001f\u007f]/;

/** بصمة التشغيل (الأمر والوسائط والمتغيرات بقيمها) */
const launchHash = (a: Pick<StoredAgent, "command" | "args" | "env">) =>
  createHash("sha256")
    .update(JSON.stringify({ command: a.command, args: a.args, env: Object.entries(a.env).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)) }))
    .digest("hex");

const sameLaunch = (a: Pick<StoredAgent, "command" | "args" | "env">, b: Pick<StoredAgent, "command" | "args" | "env">) => launchHash(a) === launchHash(b);

function text(v: unknown, what: string, max: number): string {
  if (typeof v !== "string") throw new Error(`${what} لازم يكون نص.`);
  const t = v.trim();
  if (!t) throw new Error(`${what} مطلوب.`);
  if (t.length > max) throw new Error(`${what} أطول من ${max} حرف.`);
  if (CONTROL.test(t)) throw new Error(`${what} فيه أحرف تحكم غير مسموحة.`);
  return t;
}

/** الأمر: اسم في PATH (بدون فواصل مسار) أو مسار مطلق. المسار النسبي يعتمد على مجلد الجلسة فيرفض */
function checkCommand(v: unknown): string {
  const command = text(v, "الأمر", CUSTOM_ACP_LIMITS.command);
  if (path.isAbsolute(command)) return command;
  if (/[\\/]/.test(command)) throw new Error("الأمر لازم يكون اسماً في PATH (مثل my-agent) أو مساراً كاملاً، مو مساراً نسبياً.");
  if (!/^[\w.+-]+$/.test(command)) throw new Error("اسم الأمر فيه أحرف غير مسموحة. اكتب المسار الكامل لو اسم الملف فيه مسافات أو رموز.");
  return command;
}

function checkArgs(v: unknown): string[] {
  if (!Array.isArray(v)) throw new Error("الوسائط لازم تكون قائمة.");
  if (v.length > CUSTOM_ACP_LIMITS.args) throw new Error(`أكثر من ${CUSTOM_ACP_LIMITS.args} وسيط.`);
  return v.map((a, i) => {
    if (typeof a !== "string") throw new Error(`الوسيط ${i + 1} لازم يكون نص.`);
    if (a.length > CUSTOM_ACP_LIMITS.arg) throw new Error(`الوسيط ${i + 1} أطول من ${CUSTOM_ACP_LIMITS.arg} حرف.`);
    // الوسيط يمر كما هو (حتى المسافات والرموز)؛ بس السطر الجديد والـ NUL ما لهم معنى في وسيط
    if (CONTROL.test(a)) throw new Error(`الوسيط ${i + 1} فيه أحرف تحكم غير مسموحة.`);
    return a;
  });
}

function checkEnvName(k: string): void {
  if (!ENV_NAME.test(k)) throw new Error(`اسم المتغير ${k.slice(0, 60)} غير صالح (حروف إنجليزية وأرقام و_ بس، وما يبدأ برقم).`);
  if (ACP_FOREIGN_ENV.test(k) || FOREIGN_KEYS.test(k)) throw new Error(`المتغير ${k} ما يوصل لوكلاء ACP (مفتاح مزوّد ثاني أو متغير داخلي في Kecode).`);
}

/** env من الواجهة: null = يبقى القديم (لازم يكون موجوداً) */
function checkEnv(v: unknown, previous: Record<string, string> | undefined): Record<string, string> {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object" || Array.isArray(v)) throw new Error("متغيرات البيئة غير صالحة.");
  const entries = Object.entries(v as Record<string, unknown>);
  if (entries.length > CUSTOM_ACP_LIMITS.env) throw new Error(`أكثر من ${CUSTOM_ACP_LIMITS.env} متغير.`);
  const seen = new Set<string>();
  const out: Record<string, string> = {};
  for (const [k, value] of entries) {
    checkEnvName(k);
    // ويندوز ما يفرّق بين حالة الأحرف: اسمين بنفس الحروف = نفس المتغير
    const key = process.platform === "win32" ? k.toUpperCase() : k;
    if (seen.has(key)) throw new Error(`المتغير ${k} مكرر.`);
    seen.add(key);
    if (value === null) {
      if (previous?.[k] === undefined) throw new Error(`المتغير ${k} ما له قيمة محفوظة؛ اكتب قيمته.`);
      out[k] = previous[k];
      continue;
    }
    if (typeof value !== "string") throw new Error(`قيمة ${k} لازم تكون نص.`);
    if (value.length > CUSTOM_ACP_LIMITS.envValue) throw new Error(`قيمة ${k} أطول من ${CUSTOM_ACP_LIMITS.envValue} حرف.`);
    if (value.includes("\u0000")) throw new Error(`قيمة ${k} فيها حرف NUL.`);
    out[k] = value;
  }
  return out;
}

/** معرّف من الاسم: حروف إنجليزية صغيرة وأرقام، وإلا agent؛ مع رقم لو مكرر */
function newId(label: string, taken: (id: string) => boolean): CustomAcpEngine {
  const slug =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24)
      .replace(/-+$/, "") || "agent";
  for (let n = 1; ; n++) {
    const id = `acp-${slug}${n === 1 ? "" : `-${n}`}`;
    if (CUSTOM_ACP_ID.test(id) && !taken(id)) return id as CustomAcpEngine;
  }
}

function isStored(x: unknown): x is StoredAgent {
  const a = x as StoredAgent;
  return (
    !!a &&
    typeof a === "object" &&
    isCustomAcpEngine(a.id) &&
    typeof a.label === "string" &&
    typeof a.command === "string" &&
    Array.isArray(a.args) &&
    a.args.every((s) => typeof s === "string") &&
    !!a.env &&
    typeof a.env === "object" &&
    !Array.isArray(a.env) &&
    Object.values(a.env).every((s) => typeof s === "string") &&
    typeof a.confirmed === "string"
  );
}

/** الوكلاء المضافين: تحميل وحفظ وتحقق. كل تغيير ينعكس على acpAgent وENGINES فوراً */
export class CustomAcpAgents {
  private agents: StoredAgent[] = [];

  constructor(readonly file: string = customAgentsFile()) {}

  /** يقرأ الملف (لو موجود). ملف تالف ينقل جنبه باسم ثاني ونبدأ بقائمة فاضية؛ ما يرمي أبداً */
  load(): this {
    this.agents = [];
    if (existsSync(this.file)) {
      try {
        const parsed = JSON.parse(readFileSync(this.file, "utf8")) as { v?: unknown; agents?: unknown };
        if (!parsed || parsed.v !== 1 || !Array.isArray(parsed.agents)) throw new Error("صيغة غير معروفة");
        const seen = new Set<string>();
        for (const a of parsed.agents) {
          if (!isStored(a) || seen.has(a.id)) {
            log.warn("تجاهلت وكيل ACP مضاف غير صالح في الملف", { data: { file: path.basename(this.file) } });
            continue;
          }
          seen.add(a.id);
          this.agents.push({ id: a.id, label: a.label, command: a.command, args: [...a.args], env: { ...a.env }, confirmed: a.confirmed });
        }
      } catch (err) {
        const aside = `${this.file}.corrupt-${Date.now()}`;
        log.warn("ملف وكلاء ACP المضافين تالف؛ نقلته جنبه وبدأت بقائمة فاضية", { err, data: { file: path.basename(aside) } });
        try {
          renameSync(this.file, aside);
        } catch (e) {
          log.warn("تعذّر نقل الملف التالف", { err: e });
        }
      }
    }
    this.apply();
    log.info("حُمّل وكلاء ACP المضافين", { data: { count: this.agents.length } });
    return this;
  }

  list(): CustomAcpAgentInfo[] {
    return this.agents.map((a) => ({
      id: a.id,
      label: a.label,
      command: a.command,
      args: [...a.args],
      envKeys: Object.keys(a.env),
      ...(a.confirmed === launchHash(a) ? {} : { needsConfirm: true as const }),
    }));
  }

  /** يضيف (بدون id) أو يعدّل. يرمي خطأ عربي لو الإدخال غير صالح أو التأكيد ناقص */
  save(input: SaveAgentInput): { agent: CustomAcpAgentInfo; launchChanged: boolean } {
    const old = input.id === undefined || input.id === null || input.id === "" ? undefined : this.agents.find((a) => a.id === input.id);
    if (input.id !== undefined && input.id !== null && input.id !== "" && !old) throw new Error("الوكيل غير موجود (يمكن انحذف).");
    const label = text(input.label, "الاسم", CUSTOM_ACP_LIMITS.label);
    const lower = label.toLowerCase();
    if (ENGINES.some((e) => e.id !== old?.id && (e.label.toLowerCase() === lower || e.toolLabel?.toLowerCase() === lower))) throw new Error(`فيه محرّك باسم ${label}؛ اختر اسماً ثانياً.`);
    const next = { command: checkCommand(input.command), args: checkArgs(input.args), env: checkEnv(input.env, old?.env) };
    // .cmd و.bat بوسائط غير آمنة لـ cmd.exe، و.ps1: يرفض الحفظ بسبب واضح (نفس الحكم وقت التشغيل)
    // الأمر اسم في PATH (بدون امتداد) ممكن يكون ملفاً دفعياً مثل gemini.cmd من npm: نفحص اللي يلقاه PATH على ويندوز
    const target = process.platform === "win32" && !path.isAbsolute(next.command) ? (resolveCommand(next.command) ?? next.command) : next.command;
    const problem = scriptProblem(label, next.command, next.args) ?? scriptProblem(label, target, next.args);
    if (problem) throw new Error(problem);

    const needsConfirm = !old || !sameLaunch(old, next) || old.confirmed !== launchHash(old);
    if (needsConfirm) {
      const expected = acpConfirmText({ command: next.command, args: next.args, envKeys: Object.keys(next.env) });
      if (input.confirm !== expected) throw new Error("أمر تشغيل الوكيل يحتاج تأكيدك الصريح قبل الحفظ.");
    }
    const agent: StoredAgent = { id: old?.id ?? newId(label, (id) => ENGINES.some((e) => e.id === id) || this.agents.some((a) => a.id === id)), label, ...next, confirmed: launchHash(next) };
    const list = old ? this.agents.map((a) => (a.id === old.id ? agent : a)) : [...this.agents, agent];
    this.write(list);
    this.agents = list;
    this.apply();
    // أسماء المتغيرات بس، والأمر نفسه (اختاره المستخدم ويفيد في السجل)؛ القيم أبداً
    log.info(old ? "تعدّل وكيل ACP مضاف" : "انضاف وكيل ACP", { engine: agent.id, data: { command: path.basename(agent.command), args: agent.args.length, env: Object.keys(agent.env).join(","), confirmed: needsConfirm } });
    return { agent: this.list().find((a) => a.id === agent.id)!, launchChanged: needsConfirm };
  }

  /** يحذف وكيلاً؛ false لو ما كان موجوداً */
  remove(id: unknown): boolean {
    const list = this.agents.filter((a) => a.id !== id);
    if (list.length === this.agents.length) return false;
    this.write(list);
    this.agents = list;
    this.apply();
    log.info("انحذف وكيل ACP مضاف", { engine: String(id) });
    return true;
  }

  /** مواصفات التشغيل للمحوّل والفحص */
  specs(): AcpAgentSpec[] {
    return this.agents.map((a) => ({
      engine: a.id,
      label: a.label,
      commands: [a.command],
      args: [...a.args],
      installCommand: "",
      loginCommand: "",
      stripEnv: FOREIGN_KEYS,
      projectConfig: [],
      custom: true,
      env: { ...a.env },
      ...(a.confirmed === launchHash(a) ? {} : { unconfirmed: true as const }),
    }));
  }

  private write(list: StoredAgent[]) {
    mkdirSync(path.dirname(this.file), { recursive: true });
    atomicWriteFileSync(this.file, JSON.stringify({ v: 1, agents: list }, null, 2) + "\n");
  }

  private apply() {
    setCustomAcpSpecs(this.specs());
    setCustomEngines(this.agents);
    // قيم المتغيرات ممكن تكون مفاتيح: تنمسح حرفياً لو طلعت في أي سطر سجل (مثلاً في stderr الوكيل)
    for (const a of this.agents) for (const v of Object.values(a.env)) if (v.length >= 8) getLogger().addSecret(v);
  }
}
