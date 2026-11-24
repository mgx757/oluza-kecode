import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isOnboardingStep, normalizeProfile, validateProfile, type OnboardingEvent, type OnboardingState, type UserProfile } from "@seework/shared";
import { atomicWriteFileSync } from "./atomic.js";
import { userDataDir } from "./datadir.js";
import { scope } from "./log.js";

/**
 * الإعداد الأول: ملفان في مجلد البيانات فقط، ولا شي يُرسل لأي جهة.
 *  - onboarding.json: الخطوة، وقت الإكمال، مجلد المشاريع الافتراضي
 *  - profile.json: الاسم والبريد (للتحية)
 */
const log = scope("store");
const stateFile = () => path.join(userDataDir(), "onboarding.json");
const profileFile = () => path.join(userDataDir(), "profile.json");

function readJson(file: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function writeJson(file: string, data: unknown) {
  mkdirSync(userDataDir(), { recursive: true });
  atomicWriteFileSync(file, JSON.stringify(data, null, 2));
}

export function readOnboarding(): OnboardingState {
  const raw = readJson(stateFile()) ?? {};
  const out: OnboardingState = { step: isOnboardingStep(raw.step) ? raw.step : 1 };
  if (typeof raw.completedAt === "number" && Number.isFinite(raw.completedAt)) out.completedAt = raw.completedAt;
  if (typeof raw.projectsDir === "string" && path.isAbsolute(raw.projectsDir)) out.projectsDir = raw.projectsDir;
  return out;
}

export function readProfile(): UserProfile | null {
  const raw = readJson(profileFile());
  if (!raw) return null;
  const p = normalizeProfile(raw);
  return Object.keys(validateProfile(p)).length ? null : p;
}

/** مجلد البيانات يقبل الكتابة؟ ملف تجريبي يُكتب ويُحذف */
export function dataDirWritable(): boolean {
  const probe = path.join(userDataDir(), `.write-probe-${process.pid}`);
  try {
    mkdirSync(userDataDir(), { recursive: true });
    writeFileSync(probe, "ok");
    rmSync(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

export const onboardingForced = () => process.env.SEEWORK_ONBOARDING === "1";

export function onboardingEvent(error?: string): OnboardingEvent {
  return {
    type: "onboarding",
    state: readOnboarding(),
    profile: readProfile(),
    dataDir: userDataDir(),
    dataDirWritable: dataDirWritable(),
    forced: onboardingForced(),
    ...(error ? { error } : {}),
  };
}

export class OnboardingError extends Error {}

/** يحفظ ما وصل من الخطوة/الملف/المجلد بعد التحقق؛ يرمي OnboardingError بسبب عربي */
export function saveOnboarding(cmd: { step?: unknown; profile?: unknown; projectsDir?: unknown }) {
  const state = readOnboarding();
  if (cmd.profile !== undefined) {
    const raw = cmd.profile && typeof cmd.profile === "object" ? (cmd.profile as Record<string, unknown>) : {};
    const errors = validateProfile(raw);
    const first = errors.name ?? errors.email;
    if (first) throw new OnboardingError(first);
    writeJson(profileFile(), { v: 1, ...normalizeProfile(raw) });
  }
  if (cmd.step !== undefined) {
    if (!isOnboardingStep(cmd.step)) throw new OnboardingError("خطوة غير معروفة.");
    state.step = cmd.step;
  }
  if (cmd.projectsDir !== undefined) {
    if (cmd.projectsDir === null || cmd.projectsDir === "") delete state.projectsDir;
    else if (typeof cmd.projectsDir !== "string" || !path.isAbsolute(cmd.projectsDir) || cmd.projectsDir.length > 1024) throw new OnboardingError("مسار المجلد غير صالح.");
    else state.projectsDir = path.resolve(cmd.projectsDir);
  }
  writeJson(stateFile(), { v: 1, ...state });
  return state;
}

export function completeOnboarding(now = Date.now()) {
  const state = readOnboarding();
  writeJson(stateFile(), { v: 1, ...state, completedAt: now });
  log.info("اكتمل الإعداد الأول");
}
