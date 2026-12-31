import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { userDataDir } from "../datadir.js";
import { clip, scope } from "../log.js";

const log = scope("remote");

/** مجلد بيانات الوصول البعيد (الأجهزة والإعداد والشهادة) */
export const remoteDir = () => path.join(userDataDir(), "remote");

/** المجلد للمستخدم بس (0700؛ في ويندوز تعتمد الحماية على ACL مجلد المستخدم مثل باقي مجلد البيانات) */
export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    log.debug("تعذّر ضبط صلاحيات مجلد الوصول البعيد (chmod)");
  }
}

/** كتابة ذرّية بصلاحيات 0600: ملف مؤقت ثم rename */
export function writePrivateFile(file: string, data: string): void {
  ensurePrivateDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, data, { mode: 0o600 });
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  try {
    chmodSync(file, 0o600);
  } catch {
    // ويندوز: ACL المجلد
  }
}

/** جهاز مقترن: المفتاح العام بس (SPKI بـ base64url)، وما فيه أي سر */
export interface StoredDevice {
  id: string;
  name: string;
  kind: string;
  spki: string;
  createdAt: number;
  lastSeenAt?: number;
  lastAddress?: string;
}

export const MAX_DEVICES = 20;
export const MAX_DEVICE_NAME = 60;

const validDevice = (d: unknown): d is StoredDevice => {
  const x = d as StoredDevice;
  return !!x && typeof x.id === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(x.id) && typeof x.spki === "string" && x.spki.length > 0 && typeof x.name === "string" && typeof x.kind === "string" && typeof x.createdAt === "number";
};

/** يقص اسم الجهاز: سطر واحد بدون حروف تحكم */
export function cleanName(name: unknown, fallback: string): string {
  const s = typeof name === "string" ? name.replace(/[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ").trim() : "";
  return clip(s || fallback, MAX_DEVICE_NAME);
}

/** الأجهزة المقترنة في devices.json داخل مجلد الوصول البعيد. ملف تالف = ما فيه أجهزة (مع تحذير)، ما نخترع أجهزة */
export class DeviceStore {
  private devices = new Map<string, StoredDevice>();
  readonly file: string;

  constructor(dir = remoteDir()) {
    this.file = path.join(dir, "devices.json");
    this.load();
  }

  list(): StoredDevice[] {
    return [...this.devices.values()].sort((a, b) => a.createdAt - b.createdAt).map((d) => ({ ...d }));
  }

  get(id: string): StoredDevice | undefined {
    const d = this.devices.get(id);
    return d ? { ...d } : undefined;
  }

  add(input: { name: string; kind: string; spki: string }, address?: string): StoredDevice {
    if (this.devices.size >= MAX_DEVICES) throw new Error(`وصلت إلى الحد (${MAX_DEVICES} جهاز). اسحب صلاحية جهاز قديم أولاً.`);
    const id = randomBytes(16).toString("base64url");
    const now = Date.now();
    const device: StoredDevice = { id, name: cleanName(input.name, input.kind || "جهاز"), kind: cleanName(input.kind, "جهاز"), spki: input.spki, createdAt: now, lastSeenAt: now, ...(address ? { lastAddress: address } : {}) };
    this.devices.set(id, device);
    this.save();
    return { ...device };
  }

  remove(id: string): boolean {
    if (!this.devices.delete(id)) return false;
    this.save();
    return true;
  }

  rename(id: string, name: unknown): StoredDevice {
    const d = this.devices.get(id);
    if (!d) throw new Error("الجهاز غير موجود (ربما سُحبت صلاحيته).");
    d.name = cleanName(name, d.kind);
    this.save();
    return { ...d };
  }

  /** آخر ظهور وعنوان (عند كل اتصال وانقطاع) */
  touch(id: string, address?: string): void {
    const d = this.devices.get(id);
    if (!d) return;
    d.lastSeenAt = Date.now();
    if (address) d.lastAddress = address;
    this.save();
  }

  private load() {
    try {
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as { v?: number; devices?: unknown[] };
      for (const d of Array.isArray(raw.devices) ? raw.devices : []) if (validDevice(d)) this.devices.set(d.id, d);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.warn("تعذّرت قراءة قائمة الأجهزة؛ البدء بدون أجهزة", { err });
    }
  }

  private save() {
    try {
      writePrivateFile(this.file, JSON.stringify({ v: 1, devices: [...this.devices.values()] }, null, 2));
    } catch (err) {
      log.error("تعذّر حفظ قائمة الأجهزة", { err });
      throw new Error("تعذّر حفظ قائمة الأجهزة.");
    }
  }
}
