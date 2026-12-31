import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { engineCaps, type Engine } from "@seework/shared";
import type { McpServerState, ProjectHook, ProjectMcpServer, ProjectTrustInfo, TrustDecision, TrustEngine, TrustEntry } from "@seework/shared";
import { atomicWriteFileSync } from "./atomic.js";
import { claudeConfigDir } from "./claudeConfig.js";
import { userDataDir } from "./datadir.js";
import { AGENT_KEYS, SKILL_KEYS } from "./engines/frontmatter-allowlist.js";
import type { ProjectLaunch } from "./engines/types.js";
import { scope, type ScopedLogger } from "./log.js";
import { readProjectHooks, type HookDef } from "./projectHooks.js";

/**
 * الثقة بمجلد المشروع (سكلز Claude ووكلاؤه وأوامره وخوادم MCP حقته).
 *
 * المشكلة: settingSources فيه "project" يحمّل .claude/settings.json حق المستودع، وقواعد allow وhooks فيه تتخطى
 * بطاقة الموافقة (docs/audit-2026-10.md البند 1). فما نخلي Claude يقرأ مجلد المشروع أبداً: نبني «مجلداً نظيفاً»
 * خاصاً بالجلسة في مجلد البيانات، فيه .claude/{skills,agents,commands} بس، والـ frontmatter منقّى (القائمة المسموحة
 * في engines/frontmatter-allowlist.ts)، ونعطيه لـ Claude بـ projectConfigRoot. ولا ننسخ أي settings.json ولا
 * settings.local.json ولا .mcp.json. خوادم MCP نقرأها بأنفسنا من .mcp.json ونمرر الموافَق عليها بس (mcpServers).
 *
 * القرار ينحفظ لكل مجلد أصلي (جذر المستودع، مو مسار الـ worktree):
 *   <مجلد البيانات>/trust/<بصمة المسار>.json  { v: 1, root, decision, decidedAt, mcp: { <اسم>: { hash, approved } }, hooks: { <id>: { key, approved } } }
 * بصمة الخادم (hash) من تعريفه كاملاً في .mcp.json: أي تغيير في الأمر أو الوسائط أو البيئة يحتاج موافقة جديدة.
 */

const log = scope("trust");

/** حد حجم مجلد السكل الواحد (فيه سكربتات وملفات مرجعية) */
export const MAX_SKILL_BYTES = 5 * 1024 * 1024;
/** حد حجم المجلد النظيف كله */
export const MAX_PROJECT_CONFIG_BYTES = 20 * 1024 * 1024;
/** حد حجم ملف الوكيل أو الأمر */
const MAX_MD_BYTES = 256 * 1024;
/** ما ننسخها أبداً، في أي مكان داخل الشجرة */
const NEVER_COPY = new Set(["settings.json", "settings.local.json", ".mcp.json", ".git"]);

export const trustDir = () => path.join(userDataDir(), "trust");
/** المجلد النظيف لجلسة: يُبنى من جديد عند كل تشغيل لعملية Claude، وينحذف مع الجلسة */
export const cleanConfigDir = (sessionId: string) => path.join(userDataDir(), "project-config", sessionId);

/** المسار بفواصل / (picomatch في claudeMdExcludes) */
const fwd = (p: string) => p.split(path.sep).join("/");

function realOr(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/** جذر المستودع (أقرب مجلد فيه .git، ملف أو مجلد)، أو المجلد نفسه لو مو git: هذا اللي ينحفظ له القرار */
export function trustRoot(dir: string): string {
  const start = realOr(dir);
  for (let d = start; ; d = path.dirname(d)) {
    if (existsSync(path.join(d, ".git"))) return d;
    if (path.dirname(d) === d) return start;
  }
}

function rootKey(root: string): string {
  const norm = path.resolve(root);
  return createHash("sha256").update(process.platform === "win32" ? norm.toLowerCase() : norm).digest("hex").slice(0, 32);
}

const trustFile = (root: string, engine: TrustEngine) => path.join(trustDir(), `${engine === "opencode" ? "opencode-" : ""}${rootKey(root)}.json`);

// ---------------------------------------------------------------- frontmatter

/**
 * يخلي مفاتيح الـ frontmatter المسموحة بس (المفتاح يبدأ من أول السطر، وأسطره التابعة مزاحة أو عناصر قائمة).
 * يرجع null لو الـ frontmatter مفتوح وما انقفل: ما نخمّن كيف بيقراه Claude، فالملف ما ينسخ.
 */
export function sanitizeFrontmatter(text: string, allowed: readonly string[]): { text: string; removed: string[] } | null {
  const body = text.replace(/^﻿/, "");
  const nl = body.includes("\r\n") ? "\r\n" : "\n";
  const lines = body.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return { text, removed: [] };
  const end = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l));
  if (end < 0) return null;
  const keep: string[] = [];
  const removed: string[] = [];
  let current: string | null = null;
  let keeping = false;
  for (const line of lines.slice(1, end)) {
    const m = /^(["']?)([^\s"':#][^"':]*?)\1\s*:/.exec(line);
    if (m) {
      current = m[2];
      keeping = allowed.includes(current);
      if (!keeping && !removed.includes(current)) removed.push(current);
    } else if (!/^\s/.test(line) && !/^-/.test(line) && line.trim() !== "") {
      // سطر من أول العمود ومو مفتاح (YAML بصيغة ثانية): نحذفه
      keeping = false;
      if (!line.trim().startsWith("#")) removed.push(line.trim().slice(0, 40));
      continue;
    }
    if (keeping || (current === null && line.trim() === "")) keep.push(line);
  }
  return { text: ["---", ...keep, ...lines.slice(end)].join(nl), removed };
}

// ---------------------------------------------------------------- .mcp.json

interface McpEntry {
  name: string;
  raw: Record<string, unknown>;
  hash: string;
}

/** JSON بترتيب مفاتيح ثابت (للبصمة) */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}

export const mcpHash = (raw: unknown) => createHash("sha256").update(stable(raw)).digest("hex").slice(0, 32);

/** خوادم .mcp.json في المجلد؛ error لو الملف موجود وتالف */
export function readMcpJson(dir: string): { servers: McpEntry[]; error?: string } {
  const file = path.join(dir, ".mcp.json");
  if (!existsSync(file)) return { servers: [] };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { mcpServers?: unknown };
    const list = parsed?.mcpServers;
    if (!list || typeof list !== "object" || Array.isArray(list)) return { servers: [], error: "لا يحتوي ملف .mcp.json على mcpServers بالشكل المتوقع." };
    return {
      servers: Object.entries(list as Record<string, unknown>)
        .filter(([, raw]) => raw && typeof raw === "object" && !Array.isArray(raw))
        .map(([name, raw]) => ({ name, raw: raw as Record<string, unknown>, hash: mcpHash(raw) })),
    };
  } catch (err) {
    return { servers: [], error: `تعذّرت قراءة .mcp.json: ${(err as Error).message}` };
  }
}

const quoteArg = (a: string) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);

function display(e: McpEntry, state: McpServerState): ProjectMcpServer {
  const r = e.raw;
  const kind = typeof r.type === "string" ? r.type : typeof r.url === "string" ? "http" : "stdio";
  const args = Array.isArray(r.args) ? r.args.map(String) : [];
  const env = r.env && typeof r.env === "object" ? Object.keys(r.env as object) : [];
  return {
    name: e.name,
    kind,
    ...(typeof r.command === "string" ? { command: [r.command, ...args].map(quoteArg).join(" ") } : {}),
    ...(typeof r.url === "string" ? { url: r.url } : {}),
    ...(env.length ? { envKeys: env } : {}),
    state,
  };
}

function stateOf(e: McpEntry, rec: TrustRecord | null): McpServerState {
  const saved = rec?.mcp[e.name];
  if (!saved) return "new";
  if (saved.hash !== e.hash) return "changed";
  return saved.approved ? "approved" : "declined";
}

/**
 * ${VAR} و${VAR:-بديل} مثل Claude Code لما يقرأ .mcp.json.
 * CLAUDE_PROJECT_DIR = مجلد الجلسة (وCLI نفسه يعطيها مجلد الإعدادات النظيف بسبب projectConfigRoot، وهذا مو المقصود).
 */
function expand(v: unknown, vars: Record<string, string | undefined>): unknown {
  if (typeof v === "string") return v.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_, name: string, def?: string) => vars[name] ?? process.env[name] ?? def ?? "");
  if (Array.isArray(v)) return v.map((x) => expand(x, vars));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expand(x, vars)]));
  return v;
}

/**
 * مشغّل خوادم stdio: الـ CLI يشغّلها في مجلد الإعدادات النظيف (projectConfigRoot) ولا يقبل حقل cwd في التعريف،
 * فنلفّها بسكربت صغير يشغّل الأمر الأصلي في مجلد الجلسة. الوسائط: <cwd> <CLAUDE_PROJECT_DIR> <الأمر> <وسائطه...>
 */
const LAUNCHER_SOURCE = String.raw`import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
const [cwd, projectDir, command, ...args] = process.argv.slice(2);
const env = { ...process.env, CLAUDE_PROJECT_DIR: process.env.SEEWORK_MCP_KEEP_PROJECT_DIR === "1" ? process.env.CLAUDE_PROJECT_DIR : projectDir };
delete env.SEEWORK_MCP_KEEP_PROJECT_DIR;
// ويندوز: spawn بدون shell ما يلقى npx وأمثاله (.cmd)؛ نحل الأمر من PATH بأنفسنا
function resolveCommand(cmd) {
  if (process.platform !== "win32") return { file: cmd, shell: false };
  const exts = (env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  const dirs = path.isAbsolute(cmd) || /[\\/]/.test(cmd) ? [""] : [...(env.PATH || env.Path || "").split(";")];
  for (const d of dirs) for (const e of ["", ...exts]) {
    const f = path.resolve(d, cmd + e);
    if (path.extname(f) && existsSync(f)) return { file: f, shell: /\.(cmd|bat)$/i.test(f) };
  }
  return { file: cmd, shell: false };
}
const r = resolveCommand(command);
const q = (a) => (/[\s"&|<>^%]/.test(a) ? '"' + a.replace(/"/g, '""') + '"' : a);
const child = r.shell
  ? spawn(q(r.file), args.map(q), { cwd, env, stdio: "inherit", shell: true, windowsHide: true })
  : spawn(r.file, args, { cwd, env, stdio: "inherit", windowsHide: true });
child.on("error", (err) => { console.error("seework-mcp-launch: " + err.message); process.exit(127); });
child.on("exit", (code, sig) => process.exit(code ?? (sig ? 1 : 0)));
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => child.kill(s));
`;

/** يكتب المشغّل في مجلد البيانات (يُعاد كتابته بس لو تغيّر) ويرجع مساره */
function ensureLauncher(): string {
  const file = path.join(userDataDir(), "bin", "mcp-launch.mjs");
  try {
    if (readFileSync(file, "utf8") === LAUNCHER_SOURCE) return file;
  } catch {
    // ما انكتب بعد
  }
  mkdirSync(path.dirname(file), { recursive: true });
  atomicWriteFileSync(file, LAUNCHER_SOURCE);
  return file;
}

/**
 * تعريف الخادم بصيغة mcpServers في SDK (الحقول المعروفة بس). sessionDir = مجلد عمل الجلسة (الـ worktree أو المجلد المباشر).
 * stdio: cwd الخادم = مجلد الجلسة، أو cwd نسبي محسوب منه، أو المطلق كما هو. البصمة (mcpHash) تبقى على raw المكتوب
 * في .mcp.json، فتغيير طريقة التشغيل هنا ما يلغي الموافقات القديمة.
 */
export function toSdkServer(raw: Record<string, unknown>, sessionDir: string): Record<string, unknown> {
  const r = expand(raw, { CLAUDE_PROJECT_DIR: sessionDir }) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of ["type", "command", "args", "env", "url", "headers"]) if (r[k] !== undefined) out[k] = r[k];
  const stdio = typeof r.command === "string" && (r.type === undefined || r.type === "stdio");
  if (!stdio) return out;
  const cwd = typeof r.cwd === "string" && r.cwd.trim() ? path.resolve(sessionDir, r.cwd) : sessionDir;
  const env = out.env as Record<string, string> | undefined;
  return {
    ...out,
    command: process.execPath,
    args: [ensureLauncher(), cwd, sessionDir, String(r.command), ...(Array.isArray(r.args) ? r.args.map(String) : [])],
    // لو الخادم حدد CLAUDE_PROJECT_DIR بنفسه في env نحترمه
    ...(env && typeof env.CLAUDE_PROJECT_DIR === "string" ? { env: { ...env, SEEWORK_MCP_KEEP_PROJECT_DIR: "1" } } : {}),
  };
}

// ---------------------------------------------------------------- التخزين

interface TrustRecord {
  v: 1;
  root: string;
  decision: TrustDecision;
  decidedAt: number;
  mcp: Record<string, { hash: string; approved: boolean }>;
  hooks: Record<string, { key: string; approved: boolean }>;
}

function hookState(h: HookDef, rec: TrustRecord | null): McpServerState {
  const saved = rec?.hooks[h.id];
  if (!saved) return "new";
  if (saved.key !== h.key) return "changed";
  return saved.approved ? "approved" : "declined";
}

const showHook = (h: HookDef, rec: TrustRecord | null): ProjectHook => ({
  key: h.key, event: h.event, ...(h.matcher ? { matcher: h.matcher } : {}), command: h.command, files: h.files, state: hookState(h, rec),
});

export function readTrust(root: string, engine: TrustEngine = "claude-code"): TrustRecord | null {
  const file = trustFile(root, engine);
  if (!existsSync(file)) return null;
  try {
    const r = JSON.parse(readFileSync(file, "utf8")) as Partial<TrustRecord>;
    if (r.v !== 1 || (r.decision !== "trusted" && r.decision !== "untrusted")) return null;
    const mcp: TrustRecord["mcp"] = {};
    for (const [name, m] of Object.entries(r.mcp ?? {})) if (m && typeof m.hash === "string") mcp[name] = { hash: m.hash, approved: m.approved === true };
    const hooks: TrustRecord["hooks"] = {};
    for (const [id, h] of Object.entries(r.hooks ?? {})) if (h && typeof h.key === "string") hooks[id] = { key: h.key, approved: h.approved === true };
    return { v: 1, root: typeof r.root === "string" ? r.root : root, decision: r.decision, decidedAt: Number(r.decidedAt) || 0, mcp, hooks };
  } catch (err) {
    log.warn("تعذّرت قراءة قرار الثقة؛ يُعتبر المجلد بدون قرار", { err });
    return null;
  }
}

/**
 * يحفظ قرار الثقة. mcp = اسم الخادم ← وافق عليه، والبصمة نحسبها من .mcp.json الحالي في المجلد (ما نصدّق بصمة من الواجهة).
 * hookChoices بـ key اللي انعرض: لو تغيّر الأمر أو السكربت من وقتها ما يطابق، فيبقى بدون موافقة.
 * خوادم ما انذكرت تبقى على قرارها السابق. القرار «بدون إعدادات المشروع» ما يحفظ موافقات خوادم.
 */
export function writeTrust(root: string, decision: TrustDecision, mcp: Record<string, boolean> = {}, mcpDir = root, engine: TrustEngine = "claude-code", hookChoices: Record<string, boolean> = {}): void {
  const prev = readTrust(root, engine);
  const servers = engine === "claude-code" ? readMcpJson(mcpDir).servers : [];
  const next: TrustRecord["mcp"] = decision === "trusted" ? { ...(prev?.mcp ?? {}) } : {};
  if (decision === "trusted") {
    for (const [name, approved] of Object.entries(mcp)) {
      const e = servers.find((s) => s.name === name);
      if (e) next[name] = { hash: e.hash, approved: approved === true };
    }
  }
  const hooks: TrustRecord["hooks"] = decision === "trusted" ? { ...(prev?.hooks ?? {}) } : {};
  if (decision === "trusted" && Object.keys(hookChoices).length)
    for (const h of readProjectHooks(mcpDir).hooks) if (Object.hasOwn(hookChoices, h.key)) hooks[h.id] = { key: h.key, approved: hookChoices[h.key] === true };
  mkdirSync(trustDir(), { recursive: true });
  atomicWriteFileSync(trustFile(root, engine), JSON.stringify({ v: 1, root: path.resolve(root), decision, decidedAt: Date.now(), mcp: next, hooks } satisfies TrustRecord, null, 2));
  const approved = Object.values(next).filter((m) => m.approved).length;
  log.info("حُفظ قرار الثقة بالمجلد", { data: { decision, mcpApproved: approved } });
}

export function forgetTrust(root: string, engine: TrustEngine = "claude-code"): void {
  rmSync(trustFile(root, engine), { force: true });
  log.info("حُذف قرار الثقة بالمجلد");
}

export function listTrust(): TrustEntry[] {
  let files: string[];
  try {
    files = readdirSync(trustDir()).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  const out: TrustEntry[] = [];
  for (const f of files) {
    try {
      const r = JSON.parse(readFileSync(path.join(trustDir(), f), "utf8")) as { root?: unknown };
      if (typeof r.root !== "string") continue;
      const engine = f.startsWith("opencode-") ? "opencode" : "claude-code";
      if (path.basename(trustFile(r.root, engine)) !== f) continue;
      const rec = readTrust(r.root, engine);
      if (!rec) continue;
      const missing = !existsSync(rec.root);
      const mcp = missing || engine === "opencode" ? [] : readMcpJson(rec.root).servers.map((e) => display(e, stateOf(e, rec)));
      const hooks = missing || engine === "opencode" ? [] : readProjectHooks(rec.root).hooks.map((h) => showHook(h, rec));
      out.push({ root: rec.root, decision: rec.decision, decidedAt: rec.decidedAt, mcp, ...(hooks.length ? { hooks } : {}), ...(engine === "opencode" ? { engine } : {}), ...(missing ? { missing: true } : {}) });
    } catch {
      // ملف تالف: نتجاهله
    }
  }
  return out.sort((a, b) => b.decidedAt - a.decidedAt);
}

// ---------------------------------------------------------------- القراءة والنسخ

interface Plan {
  /** مسارات نسبية لـ .claude داخل المجلد: مجلد سكل كامل، أو ملف وكيل/أمر */
  skills: { name: string; dir: string; bytes: number }[];
  agents: string[];
  commands: string[];
}

const isLink = (p: string) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return true;
  }
};

/** ملفات .md تحت مجلد (بدون روابط رمزية ولا الملفات الممنوعة) */
function mdFiles(dir: string, rel = ""): string[] {
  let list;
  try {
    list = readdirSync(path.join(dir, rel), { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const d of list) {
    if (NEVER_COPY.has(d.name.toLowerCase())) continue;
    const r = path.join(rel, d.name);
    if (d.isSymbolicLink()) continue;
    if (d.isDirectory()) out.push(...mdFiles(dir, r));
    else if (d.isFile() && d.name.toLowerCase().endsWith(".md")) out.push(r);
  }
  return out;
}

/** حجم مجلد (يتوقف لما يتعدى الحد) */
function dirBytes(dir: string, limit: number): number {
  let total = 0;
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (total > limit) return;
      if (e.isSymbolicLink() || NEVER_COPY.has(e.name.toLowerCase())) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) total += statSync(p).size;
    }
  };
  try {
    walk(dir);
  } catch {
    return Infinity;
  }
  return total;
}

function plan(dir: string): Plan {
  const base = path.join(dir, ".claude");
  const skills: Plan["skills"] = [];
  const skillsDir = path.join(base, "skills");
  try {
    for (const d of readdirSync(skillsDir, { withFileTypes: true })) {
      if (!d.isDirectory() || d.isSymbolicLink()) continue;
      const sdir = path.join(skillsDir, d.name);
      if (!existsSync(path.join(sdir, "SKILL.md")) || isLink(path.join(sdir, "SKILL.md"))) continue;
      skills.push({ name: d.name, dir: sdir, bytes: dirBytes(sdir, MAX_SKILL_BYTES) });
    }
  } catch {
    // ما فيه مجلد سكلز
  }
  const agents = isLink(path.join(base, "agents")) ? [] : mdFiles(path.join(base, "agents"));
  const commands = isLink(path.join(base, "commands")) ? [] : mdFiles(path.join(base, "commands"));
  return { skills, agents, commands };
}

function strippedCount(file: string, keys: readonly string[]): number {
  try {
    const r = sanitizeFrontmatter(readFileSync(file, "utf8"), keys);
    return r ? r.removed.length : 1;
  } catch {
    return 0;
  }
}

/** ملخص ما بينحمّل من المجلد (لنافذة الثقة)؛ dir = المجلد اللي اختاره المستخدم */
export function inspectProject(dir: string): ProjectTrustInfo {
  const root = trustRoot(dir);
  const rec = readTrust(root);
  const p = plan(dir);
  const mcp = readMcpJson(dir);
  const hooks = readProjectHooks(dir);
  const base = path.join(dir, ".claude");
  let stripped = 0;
  for (const s of p.skills) if (s.bytes <= MAX_SKILL_BYTES) stripped += strippedCount(path.join(s.dir, "SKILL.md"), SKILL_KEYS);
  for (const a of p.agents) stripped += strippedCount(path.join(base, "agents", a), AGENT_KEYS);
  for (const c of p.commands) stripped += strippedCount(path.join(base, "commands", c), SKILL_KEYS);
  return {
    root,
    decision: rec?.decision ?? null,
    skills: p.skills.length,
    agents: p.agents.length,
    commands: p.commands.length,
    mcp: mcp.servers.map((e) => display(e, stateOf(e, rec))),
    strippedKeys: stripped,
    oversize: p.skills.filter((s) => s.bytes > MAX_SKILL_BYTES).map((s) => s.name),
    ...(mcp.error ? { mcpError: mcp.error } : {}),
    ...(hooks.hooks.length ? { hooks: hooks.hooks.map((h) => showHook(h, rec)) } : {}),
    ...(hooks.unsupported ? { unsupportedHooks: hooks.unsupported } : {}),
  };
}

export function inspectOpenCodeProject(dir: string): ProjectTrustInfo {
  const root = trustRoot(dir);
  return { engine: "opencode", root, decision: readTrust(root, "opencode")?.decision ?? null,
    skills: 0, agents: 0, commands: 0, mcp: [], strippedKeys: 0, oversize: [] };
}

/** ينسخ مجلد سكل كامل (بدون روابط رمزية ولا الملفات الممنوعة)؛ SKILL.md يُكتب منقّى */
function copySkill(src: string, dest: string, sanitizedSkill: string) {
  const walk = (rel: string) => {
    mkdirSync(path.join(dest, rel), { recursive: true });
    for (const e of readdirSync(path.join(src, rel), { withFileTypes: true })) {
      if (e.isSymbolicLink() || NEVER_COPY.has(e.name.toLowerCase())) continue;
      const r = path.join(rel, e.name);
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) {
        if (r === "SKILL.md") writeFileSync(path.join(dest, r), sanitizedSkill);
        else copyFileSync(path.join(src, r), path.join(dest, r));
      }
    }
  };
  walk("");
}

export interface BuildResult {
  /** مفاتيح انحذفت من الـ frontmatter (الملف نسبي لـ .claude) */
  removed: { file: string; keys: string[] }[];
  /** ما انحمّل لأنه تعدى الحد أو الـ frontmatter فيه ما انقفل */
  skipped: { file: string; reason: "size" | "frontmatter" }[];
  skills: number;
  agents: number;
  commands: number;
}

/** يبني المجلد النظيف من .claude حق المجلد src (من جديد كل مرة) */
export function buildCleanConfig(src: string, dest: string): BuildResult {
  rmSync(dest, { recursive: true, force: true });
  const out: BuildResult = { removed: [], skipped: [], skills: 0, agents: 0, commands: 0 };
  const base = path.join(src, ".claude");
  const target = path.join(dest, ".claude");
  mkdirSync(target, { recursive: true });
  const p = plan(src);
  let budget = MAX_PROJECT_CONFIG_BYTES;
  const note = (file: string, r: ReturnType<typeof sanitizeFrontmatter>) => {
    if (r?.removed.length) out.removed.push({ file: fwd(file), keys: r.removed });
  };
  for (const s of p.skills) {
    const file = path.join("skills", s.name, "SKILL.md");
    if (s.bytes > MAX_SKILL_BYTES || s.bytes > budget) {
      out.skipped.push({ file: fwd(path.join("skills", s.name)), reason: "size" });
      continue;
    }
    const r = sanitizeFrontmatter(readFileSync(path.join(s.dir, "SKILL.md"), "utf8"), SKILL_KEYS);
    if (!r) {
      out.skipped.push({ file: fwd(file), reason: "frontmatter" });
      continue;
    }
    note(file, r);
    copySkill(s.dir, path.join(target, "skills", s.name), r.text);
    budget -= s.bytes;
    out.skills++;
  }
  const copyMd = (kind: "agents" | "commands", keys: readonly string[]) => {
    for (const rel of p[kind]) {
      const file = path.join(kind, rel);
      const from = path.join(base, file);
      const size = statSync(from).size;
      if (size > MAX_MD_BYTES || size > budget) {
        out.skipped.push({ file: fwd(file), reason: "size" });
        continue;
      }
      const r = sanitizeFrontmatter(readFileSync(from, "utf8"), keys);
      if (!r) {
        out.skipped.push({ file: fwd(file), reason: "frontmatter" });
        continue;
      }
      note(file, r);
      mkdirSync(path.dirname(path.join(target, file)), { recursive: true });
      writeFileSync(path.join(target, file), r.text);
      budget -= size;
      out[kind]++;
    }
  };
  copyMd("agents", AGENT_KEYS);
  copyMd("commands", SKILL_KEYS);
  return out;
}

/**
 * CLAUDE.md اللي يحمّله Claude بنفسه لما settingSources فيه "project": كل ما داخل مجلد الجلسة، وملفات المجلدات الأعلى.
 * نستبعدها لأن SeeWork يقرأ CLAUDE.md بنفسه (instructions.ts، والاستيراد محصور داخل المجلد)، فينحمّل مرة وحدة.
 * مجلد إعدادات Claude اللي تشتغل به الجلسة (userConfigDir) ما نلمسه: نسخة CLAUDE.md حق المستخدم فيه تبقى. أما ~/.claude
 * نفسه فهو مجلد أعلى عادي للمشاريع تحت مجلد المستخدم، وينستبعد حتى ما ينحمّل CLAUDE.md مرتين.
 */
export function claudeMdExcludes(cwd: string, userConfigDir = claudeConfigDir()): string[] {
  const real = realOr(cwd);
  const userDir = realOr(userConfigDir);
  const inUser = (p: string) => {
    const rel = path.relative(userDir, p);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  };
  const out = [`${fwd(real)}/**`];
  for (let d = path.dirname(real); ; d = path.dirname(d)) {
    for (const f of ["CLAUDE.md", "CLAUDE.local.md", path.join(".claude", "CLAUDE.md"), path.join(".claude", "rules")]) {
      const p = path.join(d, f);
      if (inUser(p)) continue;
      out.push(f.endsWith("rules") ? `${fwd(p)}/**` : fwd(p));
    }
    if (path.dirname(d) === d) break;
  }
  // ويندوز: حرف القرص ممكن يجي صغير أو كبير
  if (process.platform === "win32") return [...new Set(out.flatMap((p) => [p, p.replace(/^[a-z]:/i, (x) => x.toUpperCase()), p.replace(/^[a-z]:/i, (x) => x.toLowerCase())]))];
  return out;
}

/**
 * يجهّز تشغيل Claude لجلسة: null = بدون إعدادات المشروع (ما فيه قرار، أو «بدون إعدادات المشروع»).
 * notices = أسطر للمستخدم (خادم MCP تغيّر أمره، سكل أكبر من الحد…). originalDir = المجلد اللي اختاره المستخدم.
 */
/** ما يحتاجه تشغيل المحرّك من قرار الثقة بالمجلد، حسب نوع الثقة في قدراته (EngineCaps.trust) */
export function trustOptions(engine: Engine): { projectLaunch?: typeof prepareProjectLaunch; projectTrusted?: (dir: string) => boolean } {
  const kind = engineCaps(engine).trust;
  if (kind === "claude") return { projectLaunch: prepareProjectLaunch };
  if (kind === "project") return { projectTrusted: (dir) => readTrust(trustRoot(dir), engine as TrustEngine)?.decision === "trusted" };
  return {};
}

export function prepareProjectLaunch(opts: { sessionId: string; cwd: string; originalDir: string; log?: ScopedLogger }): { launch: ProjectLaunch | null; notices: string[] } {
  const slog = opts.log ?? log;
  const rec = readTrust(trustRoot(opts.originalDir));
  if (rec?.decision !== "trusted") return { launch: null, notices: [] };
  const notices: string[] = [];
  const dest = cleanConfigDir(opts.sessionId);
  const built = buildCleanConfig(opts.cwd, dest);
  for (const r of built.removed) slog.info("حُذفت مفاتيح من frontmatter", { data: { file: r.file, keys: r.keys.join(", ") } });
  for (const s of built.skipped) slog.warn("لم يُحمَّل من إعدادات المشروع", { data: { file: s.file, reason: s.reason } });
  const tooBig = built.skipped.filter((s) => s.reason === "size").map((s) => s.file);
  const broken = built.skipped.filter((s) => s.reason === "frontmatter").map((s) => s.file);
  if (tooBig.length) notices.push(`لم يُحمَّل من المشروع لأنه أكبر من الحد: ${tooBig.join("، ")}.`);
  if (broken.length) notices.push(`لم يُحمَّل من المشروع لأن الـ frontmatter فيه غير مغلق: ${broken.join("، ")}.`);

  const mcpServers: Record<string, Record<string, unknown>> = {};
  const mcp = readMcpJson(opts.cwd);
  if (mcp.error) notices.push(`${mcp.error} لم تُشغَّل خوادم MCP الخاصة بالمشروع.`);
  for (const e of mcp.servers) {
    const state = stateOf(e, rec);
    if (state === "approved") mcpServers[e.name] = toSdkServer(e.raw, opts.cwd);
    else if (state === "changed") notices.push(`تغيّر أمر خادم MCP «${e.name}» بعد موافقتك، فلم يُشغَّل. وافق عليه من جديد من الإعدادات (المجلدات الموثوقة).`);
    else if (state === "new") notices.push(`خادم MCP «${e.name}» في المشروع ولم توافق عليه، فلم يُشغَّل.`);
  }
  // من نسخة الجلسة: hook أضافه أو عدّله الوكيل ما له موافقة، فما يشتغل
  const found = readProjectHooks(opts.cwd);
  if (found.error) notices.push(found.error);
  const states = found.hooks.map((h) => ({ h, state: hookState(h, rec) }));
  const hooks = states.filter((x) => x.state === "approved").map((x) => x.h);
  const waiting = states.filter((x) => x.state === "new" || x.state === "changed").length;
  if (waiting) notices.push(`في المشروع hooks لم توافق عليها أو تغيّرت، فلم تُشغَّل: ${waiting}. راجعها من الإعدادات (المجلدات الموثوقة).`);
  slog.info("إعدادات المشروع للجلسة", { data: { skills: built.skills, agents: built.agents, commands: built.commands, mcp: Object.keys(mcpServers).length, stripped: built.removed.length } });
  return { launch: { configRoot: dest, mcpServers, hooks, claudeMdExcludes: claudeMdExcludes(opts.cwd) }, notices };
}
