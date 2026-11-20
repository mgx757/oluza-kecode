import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";
import { atomicWriteFileSync } from "./atomic.js";
import { userDataDir } from "./datadir.js";
import { NODE_ID } from "./github.js";
import { scope } from "./log.js";

/**
 * هوية المشروع البعيد (مستودع GitHub بدون نسخة محلية): بصمة معرّف GitHub الثابت (node id)،
 * بنفس شكل مفاتيح المشاريع المحلية (32 حرف hex) عشان مخازن العقل والمهام تشتغل عليها.
 *
 * لما ينسخ المستودع (أو يطابق مشروعاً محلياً بـ origin) نحفظ الربط node id → مفتاح المشروع المحلي
 * (مفتاح أول commit)، وننقل مخازن المفتاح البعيد للمحلي عشان العقل والمهام والجداول تكمل:
 *   <مجلد البيانات>/github-identity.json   { v: 1, map: { "<node id>": "<مفتاح محلي>" } }
 * النقل ما يكتب فوق مخزن محلي موجود: لو الاثنين موجودين يبقى البعيد مكانه ونسجّل تعارض.
 */

const log = scope("project");

export const remoteKey = (nodeId: string) => createHash("sha256").update("gh:" + nodeId).digest("hex").slice(0, 32);

const KEY = /^[0-9a-f]{32}$/;
const identityFile = () => path.join(userDataDir(), "github-identity.json");

/** المخازن اللي مفتاحها مفتاح المشروع (ملف <مفتاح>.json في كل مجلد) */
export const keyedStores = () => ["brain/projects", "tasks", "review", "schedules"].map((d) => path.join(userDataDir(), ...d.split("/")));

export function readIdentityMap(): Record<string, string> {
  try {
    const raw = (JSON.parse(readFileSync(identityFile(), "utf8")) as { map?: unknown }).map;
    if (!raw || typeof raw !== "object") return {};
    const out: Record<string, string> = {};
    for (const [id, key] of Object.entries(raw as Record<string, unknown>)) if (NODE_ID.test(id) && typeof key === "string" && KEY.test(key)) out[id] = key;
    return out;
  } catch {
    return {};
  }
}

/** مفتاح المشروع لمستودع: المحلي لو انربط، وإلا البعيد */
export const keyForRepo = (nodeId: string, map = readIdentityMap()) => map[nodeId] ?? remoteKey(nodeId);

export interface LinkResult {
  /** المخازن اللي انتقلت (اسم المجلد) */
  moved: string[];
  /** مخازن موجودة للمفتاحين (ما انلمست) */
  conflicts: string[];
  /** الربط كان محفوظاً بنفس القيمة وما فيه شي ينقل */
  unchanged: boolean;
}

/**
 * يربط مستودعاً بمشروع محلي وينقل مخازنه. آمن للتكرار: الربط الموجود بنفس القيمة ما يعيد الكتابة.
 * dir = مسار المشروع المحلي (يتحدّث في المخازن اللي تحفظ آخر مسار، مثل المهام والجداول).
 */
export function linkIdentity(nodeId: string, localKey: string, dir: string): LinkResult {
  const res: LinkResult = { moved: [], conflicts: [], unchanged: false };
  if (!NODE_ID.test(nodeId) || !KEY.test(localKey)) return res;
  const rk = remoteKey(nodeId);
  if (rk === localKey) return res;
  for (const store of keyedStores()) {
    const src = path.join(store, `${rk}.json`);
    if (!existsSync(src)) continue;
    const dst = path.join(store, `${localKey}.json`);
    const name = path.relative(userDataDir(), store).replace(/\\/g, "/");
    if (existsSync(dst)) {
      res.conflicts.push(name);
      continue;
    }
    try {
      mkdirSync(store, { recursive: true });
      renameSync(src, dst);
      retargetDir(dst, dir);
      res.moved.push(name);
    } catch (err) {
      log.warn("تعذّر نقل مخزن المشروع البعيد", { data: { store: name, reason: (err as Error).message } });
    }
  }
  const map = readIdentityMap();
  if (map[nodeId] === localKey && !res.moved.length) return { ...res, unchanged: true };
  if (map[nodeId] !== localKey) {
    map[nodeId] = localKey;
    mkdirSync(userDataDir(), { recursive: true });
    atomicWriteFileSync(identityFile(), JSON.stringify({ v: 1, map }, null, 2));
  }
  log.info("انربط مستودع GitHub بمشروع محلي", { data: { moved: res.moved.join(", "), conflicts: res.conflicts.join(", ") } });
  return res;
}

/** المخزن اللي يحفظ آخر مسار للمشروع (dir) يتحدّث للمسار المحلي */
export function retargetDir(file: string, dir: string) {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    if (raw && typeof raw === "object" && "dir" in raw) atomicWriteFileSync(file, JSON.stringify({ ...raw, dir: path.resolve(dir) }, null, 2));
  } catch {
    /* ملف بدون JSON صالح: نخليه */
  }
}

/** يحدّث آخر مسار معروف في كل مخازن مشروع (بعد نقل مجلده)؛ المفتاح نفسه ما يتغيّر */
export function retargetStores(key: string, dir: string) {
  if (!KEY.test(key)) return;
  for (const store of keyedStores()) {
    const file = path.join(store, `${key}.json`);
    if (existsSync(file)) retargetDir(file, dir);
  }
}
