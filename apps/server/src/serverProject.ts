import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { EMPTY_POLICY, engineCaps, type ClientCommand, type Engine } from "@seework/shared";
import { checkPickFolder, type NativePick } from "./nativeFolder.js";
import { listDir } from "./dirs.js";
import { clip } from "./log.js";
import { ProjectConfigError, writeMergeGuard, writeProjectConfig } from "./projects.js";
import { forgetTrust, inspectOpenCodeProject, inspectProject, listTrust, trustRoot, writeTrust } from "./projectTrust.js";
import type { Session } from "./session.js";
import { locateRepo } from "./snapshot.js";
import { deleteSecret, listSecrets, saveSecret, SecretError } from "./projectSecrets.js";
import { memoryScope } from "./projectMemory.js";
import { readLimits, writeLimits } from "./workLimits.js";
import { readMergeNotes, writeMergeNotes } from "./mergeNotes.js";
import { readPackagesChoice, writePackagesChoice } from "./packages.js";
import { readPolicy, writePolicy } from "./projectPolicy.js";
import { inspectFolder } from "./workspace.js";
import type { ServerCtx, Reply } from "./serverContext.js";
import { scope } from "./log.js";
import { listToolkit } from "./toolkit.js";
import { addMcp, removeMcp, setMcp } from "./mcpServers.js";
import { readToolkitFile, saveToolkitFile, readInstructions, saveInstructions } from "./toolkitEdit.js";

const log = scope("server");

export const sameRoot = (a: string, b: string) => (process.platform === "win32" ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b));
/** تغيّر قرار الثقة لمجلد: الجلسات الحيّة عليه تكتب سطراً (ومعه زر إعادة التشغيل لو عمليتها شغّالة) */
export const notifyTrust = (sessions: Map<string, Session>, root: string, engine: Engine) => {
  for (const s of sessions.values()) if (s.engine === engine && s.trustRoot && sameRoot(s.trustRoot, root)) s.trustChanged();
};
/** مجلد في قائمة قرارات الثقة، أو مجلد موجود: ما نكتب قرار لمسار عشوائي */
const checkTrustRoot = (raw: unknown): string => {
  const root = path.resolve(String(raw ?? ""));
  if (listTrust().some((e) => sameRoot(e.root, root))) return root;
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`المجلد غير موجود: ${root}`);
  return trustRoot(root);
};
export const mcpChoices = (raw: unknown): Record<string, boolean> => {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("قرارات خوادم MCP غير صالحة.");
  return Object.fromEntries(Object.entries(raw as Record<string, unknown>).map(([k, v]) => [k, v === true]));
};

const PROJECT_COMMANDS = new Set<string>(["list-dir", "pick-folder-native", "inspect-folder", "list-toolkit", "read-toolkit", "save-toolkit", "read-instructions", "save-instructions", "add-mcp", "set-mcp", "remove-mcp", "list-trust", "set-trust", "forget-trust", "set-project-config", "save-secret", "delete-secret"]);
export type ProjectCommand = Extract<ClientCommand, { type: "list-dir" | "pick-folder-native" | "inspect-folder" | "list-toolkit" | "read-toolkit" | "save-toolkit" | "read-instructions" | "save-instructions" | "add-mcp" | "set-mcp" | "remove-mcp" | "list-trust" | "set-trust" | "forget-trust" | "set-project-config" | "save-secret" | "delete-secret" }>;
export const isProjectCommand = (cmd: ClientCommand): cmd is ProjectCommand => PROJECT_COMMANDS.has(cmd.type);

const secretsInfo = (dir: string) => {
  try {
    return { list: listSecrets(memoryScope(dir)) };
  } catch (err) {
    log.warn("تعذّرت قراءة قائمة أسرار المشروع", { err });
    return { list: [], error: "تعذّرت قراءة ملف أسرار المشروع." };
  }
};
const policyInfo = (dir: string) => readPolicy(memoryScope(dir)) ?? { ...EMPTY_POLICY, broken: true as const };

/** أوامر المجلدات والثقة وإعداد المشروع: ردودها للطالب بس إلا ما ينبث صراحة */
export async function handleProjectCommand(ctx: ServerCtx, cmd: ProjectCommand, reply: Reply) {
  const { sessions, nativePicker, engines } = ctx;
  if (cmd.type === "list-dir") {
    // نرد على اللي طلب فقط، ما نبث لكل النوافذ
    const listing = await listDir(cmd.path);
    if (listing.error) log.warn("تعذّر سرد مجلد", { data: { path: listing.path, error: listing.error } });
    return reply(listing);
  }

  if (cmd.type === "pick-folder-native") {
    const problem = checkPickFolder(cmd as Record<string, unknown>);
    if (problem) throw new Error(problem);
    // نرد على الطالب فقط. الفشل (غير ويندوز، أو تعذّر النافذة) يرجع كـ error والواجهة تفتح متصفح المجلدات الداخلي
    const r = await nativePicker(cmd.initial).catch((e: unknown) => ({ path: null, error: (e as Error).message }) as NativePick);
    if (r.error) log.warn("تعذّرت نافذة اختيار المجلد الأصلية", { data: { reason: clip(r.error, 200) } });
    return reply({ type: "native-folder", path: r.path, ...(r.error ? { error: r.error } : {}) });
  }

  if (cmd.type === "inspect-folder") {
    const dir = path.resolve(String(cmd.path ?? ""));
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return reply({ type: "folder-info", info: { path: dir, git: false, reason: `المجلد غير موجود: ${dir}` } });
    return reply({ type: "folder-info", info: { ...(await inspectFolder(dir, await engines.currentGitProblem())), limits: readLimits(memoryScope(dir)), mergeNotes: readMergeNotes(memoryScope(dir)), packages: readPackagesChoice(memoryScope(dir)), policy: policyInfo(dir), secrets: secretsInfo(dir), trust: inspectProject(dir), openCodeTrust: inspectOpenCodeProject(dir) } });
  }

  if (cmd.type === "list-toolkit") {
    const dir = typeof cmd.dir === "string" && path.isAbsolute(cmd.dir) ? path.resolve(cmd.dir) : undefined;
    return reply({ type: "toolkit", ...(cmd.dir !== undefined ? { dir: String(cmd.dir) } : {}), items: listToolkit(dir) });
  }

  if (cmd.type === "read-toolkit") {
    const file = String(cmd.file ?? "");
    try {
      return reply({ type: "toolkit-file", file, content: readToolkitFile(file, cmd.dir) });
    } catch (err) {
      return reply({ type: "toolkit-file", file, error: (err as Error).message });
    }
  }

  if (cmd.type === "read-instructions" || cmd.type === "save-instructions") {
    const dir = String(cmd.dir ?? "");
    try {
      if (cmd.type === "save-instructions") saveInstructions(dir, cmd.name, cmd.text, cmd.hash);
      return reply({ type: "instructions", dir, files: readInstructions(dir), ...(cmd.type === "save-instructions" ? { saved: cmd.name } : {}) });
    } catch (err) {
      return reply({ type: "instructions", dir, error: (err as Error).message });
    }
  }
  if (cmd.type === "save-toolkit") {
    try {
      return reply({ type: "toolkit-saved", file: saveToolkitFile(cmd.draft) });
    } catch (err) {
      return reply({ type: "toolkit-saved", error: (err as Error).message });
    }
  }

  if (cmd.type === "add-mcp" || cmd.type === "set-mcp" || cmd.type === "remove-mcp") {
    try {
      if (cmd.type === "add-mcp") addMcp(cmd.draft);
      else if (cmd.type === "set-mcp") setMcp(cmd.name, cmd.on === true);
      else removeMcp(cmd.name);
      return reply({ type: "toolkit-saved" });
    } catch (err) {
      return reply({ type: "toolkit-saved", error: (err as Error).message });
    }
  }

  if (cmd.type === "list-trust") return reply({ type: "trust-list", entries: listTrust() });

  if (cmd.type === "set-trust" || cmd.type === "forget-trust") {
    const engine = cmd.engine ?? "claude-code";
    if (!engineCaps(engine).trust) throw new Error("المحرّك لا يدعم قرار الثقة.");
    const root = checkTrustRoot(cmd.root);
    if (cmd.type === "forget-trust") forgetTrust(root, engine);
    else {
      if (cmd.decision !== "trusted" && cmd.decision !== "untrusted") throw new Error("قرار الثقة غير معروف.");
      // البصمة من .mcp.json الحالي في المجلد الأصلي؛ الموافقات السابقة على خوادم ما انذكرت تبقى
      writeTrust(root, cmd.decision, engineCaps(engine).trust === "claude" ? mcpChoices(cmd.mcp) : {}, root, engine, engineCaps(engine).trust === "claude" ? mcpChoices(cmd.hooks) : {});
    }
    notifyTrust(sessions, root, engine);
    return reply({ type: "trust-list", entries: listTrust() });
  }

  if (cmd.type === "save-secret" || cmd.type === "delete-secret") {
    const dir = path.resolve(String(cmd.path ?? ""));
    if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`المجلد غير موجود: ${dir}`);
    let error: string | undefined;
    try {
      if (cmd.type === "save-secret") saveSecret(memoryScope(dir), dir, cmd);
      else deleteSecret(memoryScope(dir), dir, cmd.name);
    } catch (err) {
      // سبب المخزن ما فيه القيمة، بس نقصّه احتياطاً
      error = err instanceof SecretError ? err.message : `تعذّر الوصول إلى مخزن كلمات المرور في النظام: ${clip((err as Error).message, 200)}`;
      log.warn("رُفض سر للمشروع", { data: { command: cmd.type, reason: error } });
    }
    const info = await inspectFolder(dir, await engines.currentGitProblem());
    return reply({ type: "folder-info", info: { ...info, limits: readLimits(memoryScope(dir)), mergeNotes: readMergeNotes(memoryScope(dir)), packages: readPackagesChoice(memoryScope(dir)), policy: policyInfo(dir), secrets: { ...secretsInfo(dir), ...(error ? { error } : {}) }, trust: inspectProject(dir), openCodeTrust: inspectOpenCodeProject(dir) } });
  }

  if (cmd.type === "set-project-config") {
    const dir = path.resolve(String(cmd.path ?? ""));
    if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`المجلد غير موجود: ${dir}`);
    const loc = await locateRepo(dir).catch(() => null);
    // السقف لأي مجلد؛ النسخ وفحص الدمج للمستودعات بس
    if (!loc && (cmd.copyFiles !== undefined || cmd.mergeGuard !== undefined)) throw new Error("المجلد ليس مستودع git، فليس له إعداد نسخ ملفات.");
    let error: string | undefined;
    let guardError: string | undefined;
    let limitsError: string | undefined;
    let policyError: string | undefined;
    // النمط أو الحد المرفوض يرجع للمستخدم بسببه؛ غيره خطأ حقيقي
    const attempt = (fn: () => void): string | undefined => {
      try {
        fn();
      } catch (err) {
        if (!(err instanceof ProjectConfigError)) throw err;
        log.warn("رُفض إعداد المشروع", { data: { reason: err.message } });
        return err.message;
      }
    };
    if (cmd.limits !== undefined) limitsError = attempt(() => writeLimits(dir, cmd.limits));
    if (cmd.mergeNotes !== undefined) writeMergeNotes(dir, cmd.mergeNotes);
    if (cmd.packages !== undefined) writePackagesChoice(dir, cmd.packages);
    if (cmd.policy !== undefined) policyError = attempt(() => writePolicy(dir, cmd.policy));
    if (loc && cmd.copyFiles !== undefined) error = attempt(() => writeProjectConfig(loc.top, cmd.copyFiles));
    if (loc && cmd.mergeGuard !== undefined) guardError = attempt(() => writeMergeGuard(loc.top, cmd.mergeGuard));
    const info = await inspectFolder(dir, await engines.currentGitProblem());
    if (error && info.copy) info.copy.error = error;
    if (guardError && info.mergeGuard) info.mergeGuard.error = guardError;
    info.limits = { ...readLimits(memoryScope(dir)), ...(limitsError ? { error: limitsError } : {}) };
    info.mergeNotes = readMergeNotes(memoryScope(dir));
    info.packages = readPackagesChoice(memoryScope(dir));
    info.policy = { ...policyInfo(dir), ...(policyError ? { error: policyError } : {}) };
    info.secrets = secretsInfo(dir);
    return reply({ type: "folder-info", info });
  }
}
