import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { SKILL_MAX_BYTES, skillInvoke, type SkillDetail, type SkillEngine, type SkillEntry, type SkillRoot, type SkillSource } from "@kecode/shared";

/**
 * اكتشاف المهارات (قراءة فقط). الجذور المعروفة بس:
 *   Claude Code: ~/.claude/skills (شخصي)، <مشروع>/.claude/skills (لكل مشروع مسجّل)، ~/.claude/plugins/…/skills (إضافات)
 *   Codex: ~/.codex/skills
 * كل مسار يُحلّ (realpath) ويُحصر داخل جذره؛ رابط رمزي يخرج من الجذر ما يُقرأ.
 */

export const SKILL_FILE = "SKILL.md";
const MAX_DESC = 400;
const MAX_FILES = 300;
const MAX_FILE_DEPTH = 4;
const PLUGIN_WALK_DEPTH = 8;
const PLUGIN_WALK_BUDGET = 20_000;

// ---------------------------------------------------------------- frontmatter

export interface Frontmatter {
  data: [string, string][];
  body: string;
}

const unquote = (v: string) => {
  const t = v.trim();
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) return t.slice(1, -1);
  return t;
};

/** قراءة YAML frontmatter بسيطة (مفتاح: قيمة، نص متعدد الأسطر | و>، قوائم تُعرض كما هي). غير الصالح = بدون frontmatter */
export function parseFrontmatter(text: string): Frontmatter {
  const src = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  if (!src.startsWith("---\n")) return { data: [], body: src };
  const lines = src.split("\n");
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (/^---\s*$/.test(lines[i])) {
      end = i;
      break;
    }
  }
  if (end < 0) return { data: [], body: src };
  const data: [string, string][] = [];
  const block = lines.slice(1, end);
  for (let i = 0; i < block.length; i++) {
    const m = /^([A-Za-z0-9_.-]+):[ \t]*(.*)$/.exec(block[i]);
    if (!m) continue;
    const key = m[1];
    let value = m[2].trim();
    const rest: string[] = [];
    while (i + 1 < block.length && (/^[ \t]+\S/.test(block[i + 1]) || /^[ \t]*$/.test(block[i + 1]) || /^-[ \t]/.test(block[i + 1]))) rest.push(block[++i]);
    while (rest.length && !rest[rest.length - 1].trim()) rest.pop();
    const indented = rest.map((l) => l.replace(/^[ \t]+/, ""));
    if (/^[|>][+-]?$/.test(value)) value = indented.join(value.startsWith("|") ? "\n" : " ").trim();
    else if (!value) value = indented.join("\n").trim();
    else if (indented.length) value = `${unquote(value)} ${indented.join(" ")}`.trim();
    else value = unquote(value);
    data.push([key, value]);
  }
  return { data, body: lines.slice(end + 1).join("\n").replace(/^\n+/, "") };
}

const fm = (data: [string, string][], key: string) => data.find(([k]) => k === key)?.[1];

/** أول فقرة غير فاضية (وصف احتياطي لو ما فيه description) */
function firstParagraph(body: string): string {
  for (const para of body.split(/\n{2,}/)) {
    const t = para
      .split("\n")
      .filter((l) => !/^#{1,6}\s/.test(l))
      .join(" ")
      .trim();
    if (t) return t;
  }
  return "";
}

// ---------------------------------------------------------------- المسارات

/** realpath أو null لو ما انحل */
function real(p: string): string | null {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
}

/** `child` داخل `parent` (أو يساويه) بعد الحل؛ يتعامل مع حالة الأحرف في ويندوز */
export function isInside(parent: string, child: string): boolean {
  const norm = (x: string) => (process.platform === "win32" ? x.toLowerCase() : x);
  const rel = path.relative(norm(parent), norm(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** ملفات المجلد (أسماء نسبية وأحجام) بعمق وعدد محدودين؛ الروابط الرمزية تُتجاهل */
export function listFiles(dir: string): { name: string; size: number }[] {
  const out: { name: string; size: number }[] = [];
  const walk = (d: string, rel: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= MAX_FILES) return;
      const name = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (depth < MAX_FILE_DEPTH && e.name !== "node_modules" && e.name !== ".git") walk(path.join(d, e.name), name, depth + 1);
      } else if (e.isFile()) {
        try {
          out.push({ name, size: statSync(path.join(d, e.name)).size });
        } catch {
          /* اختفى أثناء القراءة */
        }
      }
    }
  };
  walk(dir, "", 0);
  // SKILL.md أول شي
  return out.sort((a, b) => (a.name === SKILL_FILE ? -1 : b.name === SKILL_FILE ? 1 : 0));
}

// ---------------------------------------------------------------- الاكتشاف

export interface SkillProject {
  key: string;
  name: string;
  dir: string;
}

export interface DiscoverInput {
  home: string;
  projects: SkillProject[];
}

interface Internal {
  entry: SkillEntry;
  /** المجلد الحقيقي للمهارة */
  dir: string;
  /** الجذر الحقيقي اللي تنحصر فيه */
  root: string;
}

export function skillRoots(input: DiscoverInput): SkillRoot[] {
  const r = (label: string, p: string): SkillRoot => ({ label, path: p, exists: existsSync(p) });
  return [
    r("Claude Code — شخصي", path.join(input.home, ".claude", "skills")),
    r("Claude Code — إضافات", path.join(input.home, ".claude", "plugins")),
    r("Codex", path.join(input.home, ".codex", "skills")),
    ...input.projects.map((p) => r(`مشروع ${p.name}`, path.join(p.dir, ".claude", "skills"))),
  ];
}

/** مهارات الجذر: كل مجلد فرعي فيه SKILL.md */
function scanRoot(rootPath: string, base: Pick<SkillEntry, "source" | "engine" | "project" | "plugin">, confineTo: string | null = null): Internal[] {
  const root = real(rootPath);
  if (!root) return [];
  const confine = confineTo ?? root;
  let names: string[];
  try {
    names = readdirSync(root, { withFileTypes: true })
      .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith("."))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
  const out: Internal[] = [];
  for (const dirName of names) {
    const lexical = path.join(root, dirName);
    if (!existsSync(path.join(lexical, SKILL_FILE))) continue;
    out.push(readOne(lexical, dirName, root, confine, base));
  }
  return out;
}

function readOne(lexical: string, dirName: string, root: string, confine: string, base: Pick<SkillEntry, "source" | "engine" | "project" | "plugin">): Internal {
  const dir = real(lexical) ?? lexical;
  const mk = (over: Partial<SkillEntry>): SkillEntry => ({
    id: createHash("sha1").update(dir.toLowerCase()).digest("hex").slice(0, 12),
    name: dirName,
    dirName,
    description: "",
    path: dir,
    fileCount: 0,
    invoke: skillInvoke(base.engine, dirName, base.plugin),
    ...base,
    ...over,
  });
  const fail = (error: string) => ({ entry: mk({ error }), dir, root: confine });
  if (!isInside(confine, dir)) return fail("المهارة رابط يشير إلى خارج مجلد المهارات؛ ما نقرأها.");
  const file = real(path.join(dir, SKILL_FILE));
  if (!file || !isInside(dir, file)) return fail("ملف SKILL.md رابط يشير إلى خارج مجلد المهارة؛ ما نقرأه.");
  let size = 0;
  try {
    const st = lstatSync(file);
    if (!st.isFile()) return fail("SKILL.md مو ملف عادي.");
    size = st.size;
  } catch {
    return fail("تعذّرت قراءة SKILL.md.");
  }
  const fileCount = listFiles(dir).length;
  if (size > SKILL_MAX_BYTES) return { entry: mk({ fileCount, error: `ملف SKILL.md أكبر من ${SKILL_MAX_BYTES / 1024}KB (${Math.ceil(size / 1024)}KB)؛ ما نقرأه.` }), dir, root: confine };
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return fail("تعذّرت قراءة SKILL.md.");
  }
  const { data, body } = parseFrontmatter(text);
  const name = fm(data, "name")?.trim() || dirName;
  const description = (fm(data, "description") ?? firstParagraph(body)).replace(/\s+/g, " ").trim().slice(0, MAX_DESC);
  return { entry: mk({ name, description, fileCount, invoke: skillInvoke(base.engine, name, base.plugin) }), dir, root: confine };
}

/** مجلدات `skills` داخل ~/.claude/plugins بعمق وميزانية محدودين (بدون node_modules) */
function pluginSkillDirs(pluginsRoot: string): string[] {
  const out: string[] = [];
  let budget = PLUGIN_WALK_BUDGET;
  const walk = (d: string, depth: number) => {
    if (depth > PLUGIN_WALK_DEPTH || budget-- <= 0) return;
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name === "node_modules" || e.name === ".git") continue;
      const p = path.join(d, e.name);
      if (e.name === "skills") out.push(p);
      else walk(p, depth + 1);
    }
  };
  walk(pluginsRoot, 0);
  return out;
}

/** اسم الإضافة: plugin.json في أقرب مجلد أعلى، وإلا اسم المجلد الأب */
function pluginName(skillsDir: string, pluginsRoot: string): string {
  let cur = path.dirname(skillsDir);
  for (let i = 0; i < 3 && isInside(pluginsRoot, cur) && cur !== pluginsRoot; i++) {
    try {
      const j = JSON.parse(readFileSync(path.join(cur, ".claude-plugin", "plugin.json"), "utf8")) as { name?: unknown };
      if (typeof j.name === "string" && j.name.trim()) return j.name.trim();
    } catch {
      /* ما فيه plugin.json هنا */
    }
    cur = path.dirname(cur);
  }
  return path.basename(path.dirname(skillsDir));
}

const RANK: Record<SkillSource, number> = { user: 0, project: 1, plugin: 2 };

/** الأسماء المكررة داخل نفس المحرّك. Claude Code: الشخصي يغطّي المشروع والمشروع يغطّي الإضافة */
export function markDuplicates(entries: SkillEntry[]) {
  const groups = new Map<string, SkillEntry[]>();
  for (const e of entries) {
    if (e.error) continue;
    const k = `${e.engine}\n${e.name.toLowerCase()}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(e);
  }
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const best = g[0].engine === "claude-code" ? Math.min(...g.map((e) => RANK[e.source])) : null;
    const winners = best === null ? [] : g.filter((e) => RANK[e.source] === best);
    const decided = winners.length === 1 && winners.length < g.length;
    for (const e of g) e.duplicate = { count: g.length, ...(decided ? { first: e === winners[0] } : {}) };
  }
}

/** كل المهارات من الجذور المعروفة */
export function discoverSkills(input: DiscoverInput): Internal[] {
  const all: Internal[] = [];
  all.push(...scanRoot(path.join(input.home, ".claude", "skills"), { source: "user", engine: "claude-code" }));
  for (const p of input.projects) all.push(...scanRoot(path.join(p.dir, ".claude", "skills"), { source: "project", engine: "claude-code", project: { key: p.key, name: p.name } }));
  const pluginsRoot = real(path.join(input.home, ".claude", "plugins"));
  if (pluginsRoot) {
    const seen = new Set<string>();
    for (const sd of pluginSkillDirs(pluginsRoot)) {
      const rd = real(sd);
      // مجلد skills نفسه رابط يطلع من جذر الإضافات: ما نقرأه
      if (!rd || !isInside(pluginsRoot, rd) || seen.has(rd)) continue;
      seen.add(rd);
      all.push(...scanRoot(sd, { source: "plugin", engine: "claude-code", plugin: pluginName(sd, pluginsRoot) }, pluginsRoot));
    }
  }
  all.push(...scanRoot(path.join(input.home, ".codex", "skills"), { source: "user", engine: "codex" }));
  // نفس المجلد الحقيقي مرّ من أكثر من جذر (رابط): مرة وحدة
  const byId = new Map<string, Internal>();
  for (const i of all) if (!byId.has(i.entry.id)) byId.set(i.entry.id, i);
  const list = [...byId.values()];
  markDuplicates(list.map((i) => i.entry));
  return list;
}

// ---------------------------------------------------------------- الخدمة (كاش)

export interface SkillsDeps {
  home?: () => string;
  projects: () => SkillProject[];
  /** يفتح مجلداً في مدير الملفات (يُحقن في الاختبار) */
  open?: (dir: string) => Promise<void>;
}

export class SkillsService {
  private cache: Map<string, Internal> | null = null;
  private roots: SkillRoot[] = [];
  private at = 0;

  constructor(private readonly deps: SkillsDeps) {}

  private home = () => this.deps.home?.() ?? os.homedir();

  /** القائمة من الكاش؛ refresh = فحص جديد */
  list(refresh = false): { skills: SkillEntry[]; roots: SkillRoot[]; at: number } {
    if (!this.cache || refresh) {
      const input = { home: this.home(), projects: this.deps.projects() };
      const found = discoverSkills(input);
      this.cache = new Map(found.map((i) => [i.entry.id, i]));
      this.roots = skillRoots(input);
      this.at = Date.now();
    }
    const skills = [...this.cache.values()].map((i) => i.entry).sort((a, b) => a.name.localeCompare(b.name) || a.source.localeCompare(b.source));
    return { skills, roots: this.roots, at: this.at };
  }

  /** مهارة معروفة في الكاش فقط (الواجهة ما ترسل مسارات) */
  private known(id: string): Internal | undefined {
    if (!this.cache) this.list();
    return typeof id === "string" ? this.cache!.get(id) : undefined;
  }

  /** التفاصيل: نعيد التحقق من الحصر والحجم وقت القراءة (الملف ممكن يتغيّر بعد الفحص) */
  detail(id: string): SkillDetail {
    const k = this.known(id);
    if (!k) throw new Error("المهارة غير موجودة؛ حدّث القائمة.");
    const base = { id, path: k.dir, file: path.join(k.dir, SKILL_FILE), frontmatter: [] as [string, string][], files: [] as { name: string; size: number }[], body: "" };
    if (k.entry.error) return { ...base, error: k.entry.error };
    const dir = real(k.dir);
    const file = dir ? real(path.join(dir, SKILL_FILE)) : null;
    if (!dir || !file || !isInside(k.root, dir) || !isInside(dir, file)) return { ...base, error: "المسار ما عاد داخل مجلد المهارات؛ حدّث القائمة." };
    let st;
    try {
      st = statSync(file);
    } catch {
      return { ...base, error: "الملف ما عاد موجوداً؛ حدّث القائمة." };
    }
    if (!st.isFile()) return { ...base, error: "SKILL.md مو ملف عادي." };
    if (st.size > SKILL_MAX_BYTES) return { ...base, error: `ملف SKILL.md أكبر من ${SKILL_MAX_BYTES / 1024}KB؛ ما نقرأه.` };
    const { data, body } = parseFrontmatter(readFileSync(file, "utf8"));
    return { ...base, path: dir, file, body, frontmatter: data, files: listFiles(dir) };
  }

  async openFolder(id: string): Promise<void> {
    const k = this.known(id);
    if (!k) throw new Error("المهارة غير موجودة؛ حدّث القائمة.");
    const dir = real(k.dir);
    if (!dir || !isInside(k.root, dir)) throw new Error("المسار ما عاد داخل مجلد المهارات.");
    await (this.deps.open ?? openInFileManager)(dir);
  }
}

/** مدير الملفات حسب النظام؛ المسار وسيط منفصل (ما يمر عبر صدفة) */
function openInFileManager(dir: string): Promise<void> {
  const [cmd, args] = process.platform === "win32" ? ["explorer.exe", [dir]] : process.platform === "darwin" ? ["open", [dir]] : ["xdg-open", [dir]];
  return new Promise((resolve, reject) => {
    // explorer.exe يرجّع 1 حتى لو نجح؛ نكتفي بأن العملية انطلقت
    const child = execFile(cmd, args as string[], { windowsHide: true }, () => {});
    child.once("error", reject);
    child.once("spawn", () => resolve());
    child.unref();
  });
}
