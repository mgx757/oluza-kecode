import path from "node:path";
import type { SeeWorkToolSpec } from "./engines/types.js";
import { git } from "./git.js";
import { redactSecrets } from "./log.js";
import { askApproval } from "./sessionAsk.js";
import type { Session } from "./session.js";
import { diffTrees, locateRepo, restoreChanges, takeSnapshot, type RepoLocation } from "./snapshot.js";

/**
 * أدوات SeeWork اللي تعتمد على git (مجلد الجلسة مستودع):
 * - checkpoint وdiff_since وrestore_checkpoint: نقاط رجوع يتحكم فيها الوكيل. اللقطة tree في مخزن كائنات git بدون أي مرجع
 *   وبدون لمس index المستخدم أو فروعه (snapshot.ts). الرجوع يغيّر ملفات، فيمر على بطاقة موافقة.
 * - repo_map وfind_symbol: فهم الكود بمخرجات مختصرة (git ls-files وgit grep، داخل مجلد الجلسة بس).
 */

type Reply = { text: string; isError: boolean };
const ok = (text: string): Reply => ({ text, isError: false });
const fail = (text: string): Reply => ({ text, isError: true });

export const MAX_CHECKPOINTS = 20;
/** أقصى نص diff يرجع من diff_since */
const MAX_DIFF_REPLY = 14_000;
/** أقصى أسطر repo_map */
const MAX_MAP_LINES = 300;
/** أقصى نتائج find_symbol (لكل من التعريفات والاستخدامات) */
const MAX_SYMBOL_HITS = 40;
const SNAPSHOT_MS = 30_000;
const GIT_MS = 30_000;

const pathProp = { type: "string" as const, description: "Optional: a file or folder inside the session folder, relative to it." };

export function gitToolSpecs(): SeeWorkToolSpec[] {
  return [
    {
      name: "checkpoint",
      description: [
        "Save a checkpoint of every file in the session folder before a risky or large change, without touching git's index, branches or history.",
        "Use diff_since to see what changed after it, and restore_checkpoint to go back if the approach fails.",
        `Returns an id such as c1. Up to ${MAX_CHECKPOINTS} per session.`,
      ].join(" "),
      inputSchema: { type: "object", properties: { label: { type: "string", description: "A few words on what comes next, for example \"before the router rewrite\"." } }, additionalProperties: false },
    },
    {
      name: "diff_since",
      description: "Show what changed in the session folder since a checkpoint: the list of changed files, then the diff (cut when long).",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", description: "The checkpoint id, for example c1." }, path: pathProp, stat_only: { type: "boolean", description: "Only list the changed files, without the diff." } },
        required: ["id"],
        additionalProperties: false,
      },
    },
    {
      name: "restore_checkpoint",
      description: [
        "Put every file in the session folder back the way it was at a checkpoint: changed and deleted files get their old content, and files added since are removed.",
        "It asks the user first. Any change made after the checkpoint is lost, including the user's own.",
      ].join(" "),
      inputSchema: { type: "object", properties: { id: { type: "string", description: "The checkpoint id, for example c1." } }, required: ["id"], additionalProperties: false },
    },
    {
      name: "repo_map",
      description: [
        "A compact map of the project: its folders with file counts, and the files near the top, from git (ignored files are left out).",
        "Use it at the start to find your way around instead of listing folders one by one.",
      ].join(" "),
      inputSchema: {
        type: "object",
        properties: { path: pathProp, depth: { type: "integer", description: "How many folder levels to show (default 2, max 4)." } },
        additionalProperties: false,
      },
    },
    {
      name: "find_symbol",
      description: [
        "Find where a function, class, type, variable or method is defined in the project, and optionally where it is used.",
        "Works for common languages (TypeScript, JavaScript, Python, Go, Rust, Java, C#, and others) with text patterns, so check the lines it returns.",
      ].join(" "),
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "The exact identifier, for example startServer." },
          references: { type: "boolean", description: "Also list where it is used (whole-word matches)." },
          path: pathProp,
        },
        required: ["name"],
        additionalProperties: false,
      },
    },
  ];
}

export const GIT_TOOL_NAMES = new Set(gitToolSpecs().map((t) => t.name));

const obj = (args: unknown): Record<string, unknown> => (args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const int = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : undefined);

export function callGitTool(s: Session, name: string, args: unknown, signal: AbortSignal): Promise<Reply> {
  const a = obj(args);
  switch (name) {
    case "checkpoint":
      return checkpoint(s, a);
    case "diff_since":
      return diffSince(s, a);
    case "restore_checkpoint":
      return restoreCheckpoint(s, a, signal);
    case "repo_map":
      return repoMap(s, a);
    case "find_symbol":
      return findSymbol(s, a);
  }
  return Promise.resolve(fail(`Unknown SeeWork tool: ${name}`));
}

// ------------------------------------------------------------------ مسارات

/** مسار نسبي داخل مجلد الجلسة بصيغة git (شرطات /)؛ null = برّا المجلد أو غير صالح */
export function insidePath(p: string | undefined): string | null {
  if (p === undefined) return "";
  const raw = p.trim().replace(/\\/g, "/");
  if (!raw || raw === "." || raw === "./") return "";
  if (path.isAbsolute(raw) || /^[a-zA-Z]:/.test(raw) || raw.startsWith("/")) return null;
  const norm = path.posix.normalize(raw).replace(/\/$/, "");
  if (norm === "." ) return "";
  if (norm === ".." || norm.startsWith("../") || norm.startsWith(":") || /[*?[\]]/.test(norm) || norm.split("/").includes(".git")) return null;
  return norm;
}

async function repo(s: Session): Promise<RepoLocation> {
  const loc = await locateRepo(s.cwd);
  if (!loc) throw new Error("The session folder is not a git repository, so this tool is not available.");
  return loc;
}

// ------------------------------------------------------------------ checkpoints

interface Checkpoint { id: string; tree: string; label?: string; at: number }
const checkpoints = new WeakMap<Session, { since: number | undefined; map: Map<string, Checkpoint> }>();

function checkpointsOf(s: Session): Map<string, Checkpoint> {
  const kept = checkpoints.get(s);
  // نقاط قبل تحديث النسخة من الفرع الأصلي انتهت
  let map = kept?.since === s.movedAt ? kept?.map : undefined;
  if (!map) {
    map = new Map();
    // بعد إعادة تشغيل الخادم: من سجل الجلسة
    for (const e of (s.store?.readEvents(s.id) ?? []).slice(s.movedAt ?? 0)) {
      if (e.type === "agent-checkpoint" && e.action === "saved") map.set(e.id, { id: e.id, tree: e.tree, ...(e.label ? { label: e.label } : {}), at: Date.now() });
    }
    checkpoints.set(s, { since: s.movedAt, map });
  }
  return map;
}

const describeCp = (c: Checkpoint) => `${c.id}${c.label ? ` ("${c.label}")` : ""}`;

async function checkpoint(s: Session, a: Record<string, unknown>): Promise<Reply> {
  const map = checkpointsOf(s);
  if (map.size >= MAX_CHECKPOINTS) return fail(`This session already has ${MAX_CHECKPOINTS} checkpoints.`);
  await repo(s);
  const tree = await takeSnapshot(s.cwd, SNAPSHOT_MS);
  const id = `c${map.size + 1}`;
  const label = str(a.label)?.trim().replace(/\s+/g, " ").slice(0, 120) || undefined;
  const cp: Checkpoint = { id, tree, ...(label ? { label: redactSecrets(label) } : {}), at: Date.now() };
  map.set(id, cp);
  s.publish({ type: "agent-checkpoint", sessionId: s.id, id, tree, action: "saved", ...(cp.label ? { label: cp.label } : {}) });
  return ok(`Saved checkpoint ${describeCp(cp)}.`);
}

function findCp(s: Session, id: unknown): Checkpoint | Reply {
  const c = typeof id === "string" ? checkpointsOf(s).get(id.trim()) : undefined;
  if (!c) {
    const ids = [...checkpointsOf(s).keys()];
    return fail(`No checkpoint "${String(id)}". ${ids.length ? `Checkpoints: ${ids.join(", ")}.` : "Save one with checkpoint first."}`);
  }
  return c;
}

const clipDiff = (t: string) => (t.length > MAX_DIFF_REPLY ? `${t.slice(0, MAX_DIFF_REPLY)}\n… (diff cut; use path to see one file)` : t);

async function diffSince(s: Session, a: Record<string, unknown>): Promise<Reply> {
  const c = findCp(s, a.id);
  if ("isError" in c) return c;
  const sub = insidePath(str(a.path));
  if (sub === null) return fail("path must be inside the session folder, relative to it.");
  const loc = await repo(s);
  const now = await takeSnapshot(s.cwd, SNAPSHOT_MS);
  const changes = (await diffTrees(loc, c.tree, now)).filter((x) => !sub || x.path === sub || x.path.startsWith(`${sub}/`));
  if (!changes.length) return ok(`Nothing changed since ${describeCp(c)}${sub ? ` in ${sub}` : ""}.`);
  const mark = { added: "A", modified: "M", deleted: "D" } as const;
  const list = changes.slice(0, 200).map((x) => `${mark[x.status]} ${x.path}`).join("\n") + (changes.length > 200 ? `\n… and ${changes.length - 200} more` : "");
  const head = `${changes.length} file(s) changed since ${describeCp(c)}:\n${list}`;
  if (a.stat_only === true) return ok(head);
  const spec = `${loc.prefix}${sub}` || ".";
  const r = await git(["diff", "--no-color", "--no-ext-diff", "--no-renames", c.tree, now, "--", spec], { cwd: loc.top, timeoutMs: GIT_MS });
  return ok(`${head}\n\n${clipDiff(redactSecrets(r.stdout.toString("utf8")))}`);
}

async function restoreCheckpoint(s: Session, a: Record<string, unknown>, signal: AbortSignal): Promise<Reply> {
  const c = findCp(s, a.id);
  if ("isError" in c) return c;
  const block = s.workspaceOpBlock;
  if (block) return fail(block);
  const loc = await repo(s);
  const now = await takeSnapshot(s.cwd, SNAPSHOT_MS);
  const changes = await diffTrees(loc, c.tree, now);
  if (!changes.length) return ok(`Nothing to restore: the files already match ${describeCp(c)}.`);
  const files = changes.slice(0, 40).map((x) => `${x.status === "added" ? "remove" : "restore"} ${x.path}`);
  if (changes.length > 40) files.push(`… and ${changes.length - 40} more`);
  const decision = await askApproval(s, {
    kind: "tool",
    tool: "RestoreCheckpoint",
    input: { description: `Put ${changes.length} file(s) back as they were at checkpoint ${describeCp(c)}. Changes made after it are lost.`, checkpoint: c.id, files },
    signal,
  }, { engine: s.engine, planning: () => s.planning, active: () => !s.closed, engineSessionId: () => s.engineSessionId });
  if (!decision.approved) return fail(`The user did not approve the restore${decision.reason ? `: ${decision.reason}` : "."}`);
  const count = await restoreChanges(loc, c.tree, await takeSnapshot(s.cwd, SNAPSHOT_MS));
  s.publish({ type: "agent-checkpoint", sessionId: s.id, id: c.id, tree: c.tree, action: "restored", files: count, ...(c.label ? { label: c.label } : {}) });
  s.log.info("رجّع الوكيل الملفات لنقطة رجوع", { data: { id: c.id, files: count } });
  return ok(`Restored ${count} file(s) to ${describeCp(c)}.`);
}

// ------------------------------------------------------------------ repo_map

async function lsFiles(s: Session, sub: string): Promise<string[]> {
  const r = await git(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", sub || "."], { cwd: s.cwd, timeoutMs: GIT_MS });
  return [...new Set(r.stdout.toString("utf8").split("\0").filter(Boolean))].sort();
}

async function repoMap(s: Session, a: Record<string, unknown>): Promise<Reply> {
  const sub = insidePath(str(a.path));
  if (sub === null) return fail("path must be inside the session folder, relative to it.");
  await repo(s);
  const depth = Math.min(4, Math.max(1, int(a.depth) ?? 2));
  const files = await lsFiles(s, sub);
  if (!files.length) return ok(sub ? `No files under ${sub}.` : "The session folder has no files git can see.");
  const base = sub ? `${sub}/` : "";
  const rel = files.map((f) => (f.startsWith(base) ? f.slice(base.length) : f));
  // عدّاد الملفات لكل مجلد حتى العمق المطلوب، والملفات المباشرة لكل مجلد معروض
  const dirCount = new Map<string, number>();
  const shownFiles = new Map<string, string[]>();
  for (const f of rel) {
    const parts = f.split("/");
    for (let d = 1; d < parts.length && d <= depth; d++) {
      const dir = parts.slice(0, d).join("/");
      dirCount.set(dir, (dirCount.get(dir) ?? 0) + 1);
    }
    const parent = parts.length - 1 <= depth ? parts.slice(0, -1).join("/") : null;
    if (parent !== null) shownFiles.set(parent, [...(shownFiles.get(parent) ?? []), parts.at(-1)!]);
  }
  const lines: string[] = [`${sub || "."} (${files.length} files)`];
  const walk = (dir: string, level: number) => {
    const indent = "  ".repeat(level);
    const children = [...dirCount.keys()].filter((d) => d.split("/").length === level + 1 && (dir === "" || d.startsWith(`${dir}/`))).sort();
    for (const d of children) {
      lines.push(`${indent}${d.split("/").at(-1)}/ (${dirCount.get(d)})`);
      if (level + 1 < depth) walk(d, level + 1);
    }
    const own = shownFiles.get(dir) ?? [];
    const cap = level === 0 ? 40 : 12;
    for (const f of own.slice(0, cap)) lines.push(`${indent}${f}`);
    if (own.length > cap) lines.push(`${indent}… ${own.length - cap} more files`);
  };
  walk("", 0);
  const out = lines.length > MAX_MAP_LINES ? [...lines.slice(0, MAX_MAP_LINES), `… (${lines.length - MAX_MAP_LINES} more lines; use path or a smaller depth)`] : lines;
  return ok(out.join("\n"));
}

// ------------------------------------------------------------------ find_symbol

/** أنماط التعريف (git grep -E، POSIX ERE): الاسم يتحقق قبل إنه حروف وأرقام بس */
export function definitionPattern(name: string): string {
  const n = name.replace(/\$/g, "\\$");
  const kw = "(function\\*?|class|interface|type|enum|struct|trait|impl|def|fn|func|module|namespace|record|object|protocol|const|let|var|val)";
  return [
    `(^|[^A-Za-z0-9_$])${kw}[[:space:]]+${n}([^A-Za-z0-9_$]|$)`,
    // Go: func (r *T) Name(
    `func[[:space:]]*\\([^)]*\\)[[:space:]]*${n}[[:space:]]*\\(`,
    // name = function / name = (...) => / name: function
    `(^|[^A-Za-z0-9_$.])${n}[[:space:]]*[:=][[:space:]]*(async[[:space:]]+)?(function|\\([^)]*\\)[[:space:]]*(:[^=]*)?=>|[A-Za-z0-9_$]+[[:space:]]*=>)`,
    // methods: name(args) {   (مع كلمات مثل public وstatic وasync)
    `^[[:space:]]*((public|private|protected|static|async|override|readonly|export|default|get|set)[[:space:]]+)*${n}[[:space:]]*(<[^>]*>)?\\([^;]*\\)[^;]*\\{[[:space:]]*$`,
  ].join("|");
}

const SYMBOL = /^[A-Za-z_$][A-Za-z0-9_$]{0,99}$/;

function grepLines(out: Buffer): { file: string; line: number; text: string }[] {
  return out.toString("utf8").split("\n").filter(Boolean).map((l) => {
    const m = /^(.*?):(\d+):(.*)$/.exec(l);
    return m ? { file: m[1]!, line: Number(m[2]), text: m[3]!.trim() } : { file: l, line: 0, text: "" };
  });
}

const clipLine = (t: string) => redactSecrets(t.length > 200 ? `${t.slice(0, 200)}…` : t);

async function findSymbol(s: Session, a: Record<string, unknown>): Promise<Reply> {
  const name = str(a.name)?.trim() ?? "";
  if (!SYMBOL.test(name)) return fail("name must be a single identifier (letters, digits, _ or $).");
  const sub = insidePath(str(a.path));
  if (sub === null) return fail("path must be inside the session folder, relative to it.");
  await repo(s);
  const spec = ["--", sub || "."];
  // المسارات نسبةً لمجلد الجلسة
  const common = ["grep", "-n", "-I", "--untracked", "--no-color"];
  const defs = await git([...common, "-E", "-e", definitionPattern(name), ...spec], { cwd: s.cwd, allowFail: true, timeoutMs: GIT_MS });
  const def = grepLines(defs.stdout).filter((h) => !/^\s*(\/\/|#|\*|\/\*)/.test(h.text));
  const lines: string[] = [];
  if (def.length) {
    lines.push(`Definitions of ${name} (${def.length}):`);
    for (const h of def.slice(0, MAX_SYMBOL_HITS)) lines.push(`${h.file}:${h.line}: ${clipLine(h.text)}`);
    if (def.length > MAX_SYMBOL_HITS) lines.push(`… ${def.length - MAX_SYMBOL_HITS} more`);
  } else lines.push(`No definition of ${name} found.`);
  if (a.references === true) {
    const refs = await git([...common, "-w", "-F", "-e", name, ...spec], { cwd: s.cwd, allowFail: true, timeoutMs: GIT_MS });
    const defKeys = new Set(def.map((h) => `${h.file}:${h.line}`));
    const use = grepLines(refs.stdout).filter((h) => !defKeys.has(`${h.file}:${h.line}`));
    const filesN = new Set(use.map((h) => h.file)).size;
    lines.push("", use.length ? `Uses of ${name} (${use.length} in ${filesN} file(s)):` : `No other uses of ${name} found.`);
    for (const h of use.slice(0, MAX_SYMBOL_HITS)) lines.push(`${h.file}:${h.line}: ${clipLine(h.text)}`);
    if (use.length > MAX_SYMBOL_HITS) lines.push(`… ${use.length - MAX_SYMBOL_HITS} more`);
  }
  return ok(lines.join("\n"));
}
