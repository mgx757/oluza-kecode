import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MAX_LIMIT_MINUTES, MAX_LIMIT_USD, type WorkLimits } from "@seework/shared";
import { userDataDir } from "./datadir.js";
import { memoryScope } from "./projectMemory.js";
import { ProjectConfigError } from "./projects.js";

/** سقف العمل لكل مشروع (تكلفة ووقت). ملف لكل مشروع مثل الفحوص، فيشتغل حتى لو المجلد مو مستودع git */
const limitsDir = () => path.join(userDataDir(), "limits");
const fileFor = (scope: string) => path.join(limitsDir(), `${scope}.json`);

const validCost = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0.01 && v <= MAX_LIMIT_USD;
const validMinutes = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= MAX_LIMIT_MINUTES;

/** حدود محفوظة في ملف: القيمة غير الصالحة تنشال */
export function cleanLimits(raw: WorkLimits | undefined): WorkLimits {
  return { ...(validCost(raw?.costUsd) ? { costUsd: raw.costUsd } : {}), ...(validMinutes(raw?.minutes) ? { minutes: raw.minutes } : {}) };
}

export function readLimits(scope: string): WorkLimits {
  try {
    return cleanLimits(JSON.parse(readFileSync(fileFor(scope), "utf8")) as WorkLimits);
  } catch {
    return {};
  }
}

/** حدود من المستخدم: القيمة غير الصالحة خطأ واضح */
export function parseLimits(value: unknown): WorkLimits {
  const v = (value && typeof value === "object" ? value : {}) as { costUsd?: unknown; minutes?: unknown };
  const limits: WorkLimits = {};
  if (v.costUsd != null) {
    if (!validCost(v.costUsd)) throw new ProjectConfigError(`يجب أن يكون حد التكلفة بين 0.01 و${MAX_LIMIT_USD} دولار.`);
    limits.costUsd = v.costUsd;
  }
  if (v.minutes != null) {
    if (!validMinutes(v.minutes)) throw new ProjectConfigError(`يجب أن يكون حد الوقت عدداً صحيحاً بين 1 و${MAX_LIMIT_MINUTES} دقيقة.`);
    limits.minutes = v.minutes;
  }
  return limits;
}

export function writeLimits(dir: string, value: unknown): WorkLimits {
  const limits = parseLimits(value);
  mkdirSync(limitsDir(), { recursive: true });
  const file = fileFor(memoryScope(dir));
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ dir, ...limits, updatedAt: Date.now() }, null, 1));
  renameSync(tmp, file);
  return limits;
}
