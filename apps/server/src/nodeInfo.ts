import { execFile } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { scope } from "./log.js";
import { trustRoot } from "./projectTrust.js";
import type { Session } from "./session.js";

const log = scope("project");

/**
 * إصدار Node: مشروع يطلب إصدار، والأوامر تشتغل على إصدار ثاني، فتفشل المكتبات الأصلية (NODE_MODULE_VERSION) بدون سبب واضح.
 * نقرأ المطلوب من ملفات المشروع، ونقارنه بأول node في PATH (اللي تستخدمه الفحوص والتثبيت وأوامر الوكيل).
 */

export interface NodeOnPath { file: string; version: string }

/** كل نسخ node في PATH بالترتيب؛ أول وحدة هي اللي تشتغل */
export function nodeFiles(env: NodeJS.ProcessEnv = process.env): string[] {
  const name = process.platform === "win32" ? "node.exe" : "node";
  const seen = new Set<string>();
  const out: string[] = [];
  for (const dir of (env.PATH ?? env.Path ?? "").split(path.delimiter)) {
    const clean = dir.trim().replace(/^"|"$/g, "");
    if (!clean || !path.isAbsolute(clean)) continue;
    const file = path.join(clean, name);
    if (!existsSync(file)) continue;
    let real = file;
    try {
      real = realpathSync(file);
    } catch {
      /* نستخدم المسار كما هو */
    }
    const key = process.platform === "win32" ? real.toLowerCase() : real;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(file);
  }
  return out;
}

const versionOf = (file: string) =>
  new Promise<string | null>((resolve) => {
    execFile(file, ["-p", "process.versions.node"], { windowsHide: true, timeout: 10_000 }, (err, stdout) => resolve(!err && /^\d+\.\d+\.\d+/.test(stdout.trim()) ? stdout.trim() : null));
  });

const FRESH_MS = 60_000;
let cached: { at: number; key: string; value: Promise<NodeOnPath[]> } | null = null;
/** نسخ node في PATH مع إصداراتها (nvm يبدّلها والخادم شغّال، فما نحفظها إلا دقيقة) */
export function nodesOnPath(): Promise<NodeOnPath[]> {
  const files = nodeFiles().slice(0, 6);
  const key = files.join("|");
  if (!cached || cached.key !== key || Date.now() - cached.at > FRESH_MS)
    cached = { at: Date.now(), key, value: Promise.all(files.map(async (file) => ({ file, version: await versionOf(file) }))).then((l) => l.filter((x): x is NodeOnPath => !!x.version)) };
  return cached.value;
}

// ------------------------------------------------------------------ المطلوب

export interface RequiredNode { range: string; source: string }

const firstLine = (file: string) => readFileSync(file, "utf8").split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith("#")) ?? "";

/** إصدار Node اللي يطلبه المشروع: من مجلد الجلسة ثم جذر المستودع */
export function requiredNode(cwd: string, root: string): RequiredNode | null {
  for (const dir of [...new Set([path.resolve(cwd), path.resolve(root)])]) {
    for (const name of [".nvmrc", ".node-version"]) {
      try {
        const range = firstLine(path.join(dir, name)).slice(0, 60);
        if (range) return { range, source: name };
      } catch {
        /* ما فيه ملف */
      }
    }
    try {
      const p = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { volta?: { node?: unknown }; engines?: { node?: unknown } };
      if (typeof p.volta?.node === "string") return { range: p.volta.node.slice(0, 60), source: "package.json (volta)" };
      if (typeof p.engines?.node === "string") return { range: p.engines.node.slice(0, 60), source: "package.json (engines)" };
    } catch {
      /* ما فيه package.json أو ما ينقرأ */
    }
  }
  return null;
}

type V = [number, number, number];
const cmp = (a: V, b: V) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** هل الإصدار داخل النطاق؟ null = صيغة ما نفهمها (مثل lts/*)، فما ننبّه عنها */
export function satisfiesNode(version: string, range: string): boolean | null {
  const have = version.split(".").map(Number) as V;
  if (have.length < 3 || have.some(Number.isNaN)) return null;
  let known = true;
  const any = range.split("||").map((part) => {
    const text = part.trim().replace(/([<>=^~]+)\s+/g, "$1");
    const span = /^v?(\d+(?:\.\d+){0,2})\s+-\s+v?(\d+(?:\.\d+){0,2})$/.exec(text);
    const tests = span ? [`>=${span[1]}`, `<=${span[2]}`] : text.split(/\s+/);
    return tests.every((t) => {
      if (t === "*" || t === "x") return true;
      const m = /^(>=|<=|>|<|=|\^|~)?v?(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?$/i.exec(t);
      if (!m) {
        known = false;
        return false;
      }
      const num = (s?: string) => (s === undefined || /[x*]/i.test(s) ? undefined : Number(s));
      const [major, minor, patch] = [Number(m[2]), num(m[3]), num(m[4])];
      const low: V = [major, minor ?? 0, patch ?? 0];
      // نهاية الجزء الناقص: 20 = كل 20، و20.1 = كل 20.1
      const next: V = minor === undefined ? [major + 1, 0, 0] : patch === undefined ? [major, minor + 1, 0] : [major, minor, patch + 1];
      switch (m[1]) {
        case ">=": return cmp(have, low) >= 0;
        case ">": return cmp(have, next) >= 0;
        case "<": return cmp(have, low) < 0;
        case "<=": return cmp(have, next) < 0;
        case "^": return cmp(have, low) >= 0 && cmp(have, major === 0 ? next : [major + 1, 0, 0]) < 0;
        case "~": return cmp(have, low) >= 0 && cmp(have, minor === undefined ? [major + 1, 0, 0] : [major, minor + 1, 0]) < 0;
        default: return cmp(have, low) >= 0 && cmp(have, next) < 0;
      }
    });
  });
  if (any.some(Boolean)) return true;
  return known ? false : null;
}

const told = new Set<string>();
/** عند بداية الجلسة: لو إصدار Node ما يناسب المشروع، سطر واحد في المحادثة وسطر للوكيل. يشتغل في الخلفية وما يأخّر البداية */
export async function checkNodeVersion(s: Session): Promise<void> {
  try {
    const need = requiredNode(s.cwd, trustRoot(s.cwd));
    if (!need) return;
    const nodes = await nodesOnPath();
    if (!nodes.length || s.closed || satisfiesNode(nodes[0].version, need.range) !== false) return;
    const other = nodes.slice(1).find((n) => satisfiesNode(n.version, need.range));
    s.nodeNote = `This project asks for Node ${need.range} (${need.source}), but commands here run on Node ${nodes[0].version}. Native packages built for another version may fail to load. If that happens, tell the user instead of reinstalling Node.`;
    s.log.info("إصدار Node لا يناسب المشروع", { data: { required: need.range, source: need.source, version: nodes[0].version, onPath: nodes.length } });
    // التنبيه مرة لكل مشروع من تشغيل SeeWork؛ سطر الوكيل في كل جلسة
    const key = [s.memory.scope, need.range, nodes[0].version].join("|");
    if (told.has(key)) return;
    told.add(key);
    const start = `يطلب المشروع Node ${need.range} (من ${need.source})، والأوامر هنا تعمل على ${nodes[0].version}، فقد تفشل بعض المكتبات.`;
    s.publish({ type: "notice", sessionId: s.id, text: other ? `${start} الإصدار ${other.version} موجود لديك في ${path.dirname(other.file)}، لكن الإصدار الآخر يسبقه في PATH.` : `${start} بدّل إصدار Node على جهازك.` });
  } catch (err) {
    log.warn("تعذّر فحص إصدار Node", { err });
  }
}
