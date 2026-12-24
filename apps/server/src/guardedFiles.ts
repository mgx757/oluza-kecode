import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { git, splitZ } from "./git.js";

/**
 * ملفات تقرر وش ينشغّل على الجهاز، بدون ما يشوف المستخدم أمراً جديداً:
 *  - تعريف الفحوص والبناء: سكربت test في package.json، وvitest.config.ts، وMakefile… (definesChecks)
 *  - أشياء تشتغل لحالها لاحقاً: hooks وCI وإعدادات الوكلاء والمحرر (تدخل في isGuardedFile بس)
 *
 * الوصول الجزئي يسأل قبل تعديلها (approvalScope.ts)، والفحوص المعتمدة تسأل لو تغيّر تعريفها (checkGuard.ts).
 *
 * الحد المعروف: الكود العادي وملفات الاختبار نفسها تنشغّل مع الفحص بطبيعته، فما تدخل هنا.
 */

const CHECK_NAMES: readonly RegExp[] = [
  // JavaScript: السكربتات، والإعدادات اللي تنقرأ ككود (vitest.config.ts وjest.setup.js و.eslintrc.cjs و.npmrc)
  /^(?:package|nx|project|turbo|lerna|rush)\.json$/,
  /^pnpm-workspace\.yaml$|^\.pnpmfile\.[cm]?js$|^bunfig\.toml$|^deno\.jsonc?$/,
  /\.(?:config|workspace|setup)\.(?:[cm]?[jt]sx?|json)$/,
  /^\.[\w-]+rc(?:\.\w+)?$/,
  // مشغّلات المهام
  /^(?:gnu)?makefile$|\.mk$|^\.?justfile$|^taskfile\.ya?ml$|^\.?mise\.toml$|^rakefile$|^gemfile$/,
  // Python
  /^(?:pyproject\.toml|setup\.(?:py|cfg)|tox\.ini|pytest\.ini|noxfile\.py|conftest\.py)$/,
  // Rust وJVM و.NET وغيرها
  /^cargo\.toml$|^build\.rs$|^cmakelists\.txt$|\.cmake$|^mix\.exs$|^package\.swift$|^composer\.json$/,
  /\.gradle(?:\.kts)?$|^gradle\.properties$|^(?:gradlew|mvnw)(?:\.(?:bat|cmd))?$|^pom\.xml$/,
  /\.(?:cs|fs|vb)proj$|^directory\.\w+\.(?:props|targets)$/,
  /^(?:build|workspace|module)(?:\.bazel)?$|\.bzl$/,
];
const CHECK_DIRS = /(?:^|\/)(?:\.cargo|\.mvn|gradle\/wrapper|\.yarn\/(?:releases|plugins))\//;

const AUTORUN_NAMES = /^(?:\.mcp\.json|opencode\.jsonc?|\.?lefthook\.ya?ml|\.pre-commit-config\.yaml|\.gitlab-ci\.yml|\.travis\.yml|azure-pipelines\.ya?ml|jenkinsfile)$/;
const AUTORUN_DIRS =
  /(?:^|\/)(?:\.husky|\.githooks|\.github|\.gitlab|\.circleci|\.buildkite|\.vscode|\.idea|\.devcontainer|\.claude|\.codex|\.cursor|\.gemini|\.grok|\.opencode|\.agents|\.copilot|\.qwen|\.kiro|\.windsurf|node_modules)\//;

const normalize = (rel: string) => rel.replace(/\\/g, "/").toLowerCase();
const nameOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** ملف يحدد وش تشغّل الفحوص (المسار نسبي من مجلد الجلسة) */
export function definesChecks(rel: string): boolean {
  const p = normalize(rel);
  return CHECK_NAMES.some((r) => r.test(nameOf(p))) || CHECK_DIRS.test(p);
}

/** ملف ما ينعدّل بدون سؤال في الوصول الجزئي */
export function isGuardedFile(rel: string): boolean {
  const p = normalize(rel);
  return definesChecks(p) || AUTORUN_NAMES.test(nameOf(p)) || AUTORUN_DIRS.test(p);
}

// ------------------------------------------------------------------ البصمة

export interface CheckFiles {
  digest: string;
  /** مسار الملف ← بصمة محتواه */
  files: ReadonlyMap<string, string>;
}

/** مجلد بدون git: نمشي من الجذر للأعمق، وبحد حتى ما نعلّق على مجلد ضخم */
const MAX_WALK_ENTRIES = 20_000;

function walk(cwd: string): string[] {
  const out: string[] = [];
  const dirs = [""];
  let seen = 0;
  for (let i = 0; i < dirs.length && seen < MAX_WALK_ENTRIES; i++) {
    let entries;
    try {
      entries = readdirSync(path.join(cwd, dirs[i]!), { withFileTypes: true });
    } catch {
      continue;
    }
    seen += entries.length;
    for (const e of entries) {
      const rel = `${dirs[i]}${e.name}`;
      if (e.isDirectory()) {
        if (e.name !== "node_modules" && e.name !== ".git") dirs.push(`${rel}/`);
      } else out.push(rel);
    }
  }
  return out;
}

async function projectFiles(cwd: string): Promise<string[]> {
  try {
    const r = await git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd, allowFail: true, timeoutMs: 30_000 });
    if (r.code === 0) return splitZ(r.stdout);
  } catch {
    // بدون git، أو ما رد في وقته
  }
  return walk(cwd);
}

/** إضافة حزمة أو رفع إصدار ما يغيّر أمر الفحص، والتثبيت نفسه يمر على موافقة: ما نسأل عشانها */
const IGNORED_KEYS = ["version", "dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];

function relevant(rel: string, body: Buffer): Buffer | string {
  if (nameOf(normalize(rel)) !== "package.json") return body;
  try {
    const json = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
    for (const k of IGNORED_KEYS) delete json[k];
    return JSON.stringify(json);
  } catch {
    return body;
  }
}

/** بصمة كل الملفات اللي تحدد وش تشغّل الفحوص في المجلد. ما ترمي */
export async function checkFiles(cwd: string): Promise<CheckFiles> {
  const names = [...new Set((await projectFiles(cwd)).filter(definesChecks))].sort();
  const files = new Map<string, string>();
  for (let i = 0; i < names.length; i += 32) {
    const part = names.slice(i, i + 32);
    // ملف محذوف أو ما ينقرأ: ما يدخل، فحذفه يغيّر البصمة
    const bodies = await Promise.all(part.map((f) => readFile(path.join(cwd, f)).catch(() => null)));
    bodies.forEach((b, k) => b && files.set(part[k]!, createHash("sha256").update(relevant(part[k]!, b)).digest("hex").slice(0, 32)));
  }
  return { digest: createHash("sha256").update(JSON.stringify([...files])).digest("hex"), files };
}

/** الملفات اللي تغيّرت أو انضافت أو انحذفت بين بصمتين */
export function changedCheckFiles(before: CheckFiles["files"], after: CheckFiles["files"]): string[] {
  return [...new Set([...before.keys(), ...after.keys()])].filter((f) => before.get(f) !== after.get(f)).sort();
}
