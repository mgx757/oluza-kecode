import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ToolkitItem, ToolkitKind, ToolkitScope } from "@seework/shared";
import { sharedClaudeDir } from "./claudeConfig.js";
import { redactSecrets } from "./log.js";
import { listMcp } from "./mcpServers.js";
import { readMcpJson } from "./projectTrust.js";

/**
 * مركز التخصيص: كل اللي مركّب للمحرّكات من ملفاتها، للمستخدم كله ولمشروع واحد. قراءة بس، وما نشغّل شي.
 * خوادم MCP: الاسم والبرنامج أو النطاق بس، لأن وسائطها ومتغيّراتها ممكن فيها مفاتيح.
 */
export const MAX_ITEMS_PER_FOLDER = 300;
const HEAD_BYTES = 16 * 1024;
const MAX_JSON_BYTES = 20 * 1024 * 1024;
const MAX_DESCRIPTION = 300;
const MAX_DEPTH = 4;

export const codexDir = () => process.env.CODEX_HOME || path.join(os.homedir(), ".codex");

function entries(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

/** أول الملف بس: الوصف في رأسه، والباقي ممكن يكون كبير */
function head(file: string): string | null {
  try {
    if (!statSync(file).isFile()) return null;
    const fd = openSync(file, "r");
    try {
      const buf = Buffer.alloc(HEAD_BYTES);
      return buf.toString("utf8", 0, readSync(fd, buf, 0, HEAD_BYTES, 0)).replace(/^\uFEFF/, "");
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** name وdescription وmodel من رأس الملف (YAML بسيط: سطر واحد، أو نص على أسطر بعد | أو >) */
export function readHead(text: string): { name?: string; description?: string; model?: string } {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return {};
  const out: Record<string, string> = {};
  for (let i = 1; i < lines.length && !/^(---|\.\.\.)\s*$/.test(lines[i]!); i++) {
    const m = /^(name|description|model)\s*:\s*(.*)$/.exec(lines[i]!);
    if (!m) continue;
    let value = m[2]!.trim();
    if (value === "" || /^[|>][+-]?$/.test(value)) {
      const parts: string[] = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1]!)) parts.push(lines[++i]!.trim());
      value = parts.join(" ");
    } else if (/^'.*'$/.test(value)) value = value.slice(1, -1).replaceAll("''", "'");
    else if (/^".*"$/.test(value)) {
      try {
        value = String(JSON.parse(value));
      } catch {
        value = value.slice(1, -1);
      }
    }
    if (value) out[m[1]!] = value;
  }
  return out;
}

const clean = (s: string) => {
  const one = redactSecrets(s.replace(/\s+/g, " ").trim());
  return one.length > MAX_DESCRIPTION ? `${one.slice(0, MAX_DESCRIPTION)}…` : one;
};

type Base = Pick<ToolkitItem, "engine" | "scope">;

function fromFile(kind: ToolkitKind, fallback: string, file: string, base: Base): ToolkitItem | null {
  const text = head(file);
  if (text === null) return null;
  const h = readHead(text);
  // الأمر اسمه من مساره دائماً، والباقي من رأس الملف
  const name = kind === "command" ? fallback : (h.name ?? fallback);
  return { kind, name: clean(name), ...base, file, ...(h.description ? { description: clean(h.description) } : {}), ...(h.model ? { model: clean(h.model) } : {}) };
}

function markdownFiles(kind: ToolkitKind, dir: string, base: Base): ToolkitItem[] {
  const out: ToolkitItem[] = [];
  const walk = (d: string, prefix: string, depth: number) => {
    for (const e of entries(d)) {
      if (out.length >= MAX_ITEMS_PER_FOLDER) return;
      if (e.isDirectory() && depth < MAX_DEPTH) walk(path.join(d, e.name), `${prefix}${e.name}:`, depth + 1);
      else if (e.isFile() && /\.md$/i.test(e.name)) {
        const item = fromFile(kind, prefix + e.name.replace(/\.md$/i, ""), path.join(d, e.name), base);
        if (item) out.push(item);
      }
    }
  };
  walk(dir, "", 0);
  return out;
}

function skills(dir: string, base: Base): ToolkitItem[] {
  return entries(dir)
    .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith("."))
    .slice(0, MAX_ITEMS_PER_FOLDER)
    .flatMap((e) => fromFile("skill", e.name, path.join(dir, e.name, "SKILL.md"), base) ?? []);
}

function json(file: string): Record<string, unknown> {
  try {
    if (statSync(file).size > MAX_JSON_BYTES) return {};
    const v = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
const record = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** البرنامج (بدون مساره ووسائطه) أو نطاق الرابط */
function mcpTarget(raw: Record<string, unknown>): string | undefined {
  if (typeof raw.url === "string") {
    try {
      return new URL(raw.url).host;
    } catch {
      return undefined;
    }
  }
  return typeof raw.command === "string" ? raw.command.split(/[\\/]/).pop() : undefined;
}

function mcp(name: string, raw: Record<string, unknown>, file: string, base: Base): ToolkitItem {
  const target = mcpTarget(raw);
  return { kind: "mcp", name: clean(name), ...base, file, ...(target ? { description: clean(target) } : {}) };
}

/** أسماء خوادم config.toml وبرامجها: نقرا رؤوس الأقسام وسطرين بس، بدون مكتبة TOML */
export function codexMcp(text: string): { name: string; raw: Record<string, unknown> }[] {
  const out: { name: string; raw: Record<string, unknown> }[] = [];
  let current: { name: string; raw: Record<string, unknown> } | null = null;
  for (const line of text.split(/\r?\n/)) {
    const section = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (section) {
      const m = /^mcp_servers\.(?:"([^"]+)"|'([^']+)'|([\w-]+))$/.exec(section[1]!.trim());
      current = m ? { name: (m[1] ?? m[2] ?? m[3])!, raw: {} } : null;
      if (current) out.push(current);
      continue;
    }
    const kv = current && /^\s*(command|url)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/.exec(line);
    if (kv) current!.raw[kv[1]!] = kv[3] ?? kv[2]!.replace(/\\\\/g, "\\");
  }
  return out;
}

function plugins(dir: string): ToolkitItem[] {
  const file = path.join(dir, "plugins", "installed_plugins.json");
  const enabled = record(json(path.join(dir, "settings.json")).enabledPlugins);
  return Object.entries(record(json(file).plugins))
    .slice(0, MAX_ITEMS_PER_FOLDER)
    .map(([id, v]) => {
      const version = record(Array.isArray(v) ? v[0] : v).version;
      const at = id.lastIndexOf("@");
      const from = [at > 0 ? id.slice(at + 1) : "", typeof version === "string" ? version : ""].filter(Boolean).join(" · ");
      return { kind: "plugin" as const, name: clean(at > 0 ? id.slice(0, at) : id), engine: "claude-code" as const, scope: "user" as const, file, ...(from ? { description: clean(from) } : {}), ...(enabled[id] === true ? {} : { off: true as const }) };
    });
}

function claudeFolder(dir: string, scope: ToolkitScope): ToolkitItem[] {
  const base: Base = { engine: "claude-code", scope };
  return [...skills(path.join(dir, "skills"), base), ...markdownFiles("agent", path.join(dir, "agents"), base), ...markdownFiles("command", path.join(dir, "commands"), base)];
}

/** اللي مركّب للمستخدم، ومعه حق المشروع لو انعطى مجلده */
export function listToolkit(projectDir?: string): ToolkitItem[] {
  const claude = sharedClaudeDir();
  const codex = codexDir();
  // Claude عند SeeWork ما يقرا settings.json ولا .claude.json حق المستخدم (claudeConfig.ts)، فالإضافات والخوادم هناك ما تشتغل هنا
  const items = [...claudeFolder(claude, "user"), ...listMcp(), ...plugins(claude).map((i) => ({ ...i, outside: true as const }))];
  // ~/.claude.json جنب المجلد الافتراضي، وداخله لو المجلد متغيّر بـ CLAUDE_CONFIG_DIR
  const own = path.join(claude, ".claude.json");
  const claudeJson = existsSync(own) ? own : path.join(path.dirname(claude), ".claude.json");
  for (const [name, raw] of Object.entries(record(json(claudeJson).mcpServers))) items.push({ ...mcp(name, record(raw), claudeJson, { engine: "claude-code", scope: "user" }), outside: true });

  const codexBase: Base = { engine: "codex", scope: "user" };
  items.push(...skills(path.join(codex, "skills"), codexBase), ...markdownFiles("command", path.join(codex, "prompts"), codexBase));
  const toml = path.join(codex, "config.toml");
  try {
    for (const s of codexMcp(readFileSync(toml, "utf8"))) items.push(mcp(s.name, s.raw, toml, codexBase));
  } catch {
    // ما فيه إعداد Codex
  }

  if (projectDir) {
    const base: Base = { engine: "claude-code", scope: "project" };
    items.push(...claudeFolder(path.join(projectDir, ".claude"), "project"));
    const file = path.join(projectDir, ".mcp.json");
    for (const s of readMcpJson(projectDir).servers) items.push(mcp(s.name, s.raw, file, base));
    items.push(...skills(path.join(projectDir, ".agents", "skills"), { engine: "codex", scope: "project" }));
  }
  return items;
}
