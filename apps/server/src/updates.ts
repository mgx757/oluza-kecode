import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { RELEASES_REPO, compareVersions, isAllowedReleaseUrl, isPrereleaseVersion, type UpdateInfo, type UpdateRelease } from "@seework/shared";
import { atomicWriteFileSync } from "./atomic.js";
import { userDataDir } from "./datadir.js";
import { clip, scope } from "./log.js";

const log = scope("update");

/** أول تحقق بعد التشغيل (ما نزاحم بدء الخادم وفحص المحرّكات) */
export const FIRST_CHECK_DELAY_MS = 5_000;
/** الفاصل بين التحققات التلقائية */
export const CHECK_INTERVAL_MS = 15 * 60 * 1000;
/** مهلة طلب GitHub الواحد */
export const CHECK_TIMEOUT_MS = 10_000;
/** حد ملاحظات الإصدار المحفوظة والمعروضة */
const MAX_NOTES_CHARS = 20_000;
/** حد قائمة الإصدارات المتخطّاة (الأقدم ينحذف) */
const MAX_SKIPPED = 50;

const LATEST_URL = `https://api.github.com/repos/${RELEASES_REPO}/releases/latest`;
/** releases/latest ما يرجّع التجريبي، فنقرا آخر الإصدارات ونختار الأحدث */
const RECENT_URL = `https://api.github.com/repos/${RELEASES_REPO}/releases?per_page=20`;
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
/** السطر اللي يضيفه CI لآخر الملاحظات (scripts/release-notes.mjs) */
const SHA_LINE_RE = /^SHA256 \(SeeWork-Setup\.exe\): ([0-9a-f]{64})\s*$/m;

/** ملف الحالة: updates.json داخل مجلد البيانات */
export const updatesFile = () => path.join(userDataDir(), "updates.json");

interface Saved {
  v: 1;
  autoCheck: boolean;
  autoDownload: boolean;
  beta: boolean;
  checkedAt?: number;
  latest?: UpdateRelease;
  skipped: string[];
  /** آخر إصدار اشتغل على هذا الجهاز */
  ran?: string;
}

export interface UpdateCheckerOptions {
  /** إصدار SeeWork الشغّال */
  currentVersion: string;
  /** يُستبدل في الاختبارات */
  fetch?: typeof fetch;
  /** ملف الحالة؛ الافتراضي updatesFile() */
  file?: string;
  now?: () => number;
  /** نسخة متجر مايكروسوفت: ما تتحقق ولا تعرض إصدارات GitHub */
  store?: boolean;
}

/** إصدار من رد GitHub، أو null لو مسودة أو تجريبي أو بيانات ما نثق فيها */
export function parseRelease(raw: unknown, includePrereleases = false): UpdateRelease | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.draft === true) return null;
  if (r.prerelease === true && !includePrereleases) return null;
  const tag = typeof r.tag_name === "string" ? r.tag_name.replace(/^v/, "") : "";
  if (!VERSION_RE.test(tag)) return null;
  if (isPrereleaseVersion(tag) && !includePrereleases) return null;
  if (!isAllowedReleaseUrl(r.html_url)) {
    log.warn("رابط إصدار مرفوض من GitHub", { data: { url: clip(String(r.html_url), 200) } });
    return null;
  }
  const body = typeof r.body === "string" ? r.body.replace(/\r\n/g, "\n") : "";
  // SHA256: من digest حق الملف في GitHub لو موجود، وإلا من السطر اللي يكتبه CI في الملاحظات
  const asset = Array.isArray(r.assets) ? (r.assets as Record<string, unknown>[]).find((a) => a?.name === "SeeWork-Setup.exe") : undefined;
  const digest = typeof asset?.digest === "string" ? /^sha256:([0-9a-f]{64})$/.exec(asset.digest)?.[1] : undefined;
  const sha256 = digest ?? SHA_LINE_RE.exec(body)?.[1];
  const notes = clip(body.replace(SHA_LINE_RE, "").trim(), MAX_NOTES_CHARS);
  const publishedAt = typeof r.published_at === "string" ? r.published_at : typeof r.created_at === "string" ? r.created_at : "";
  return { version: tag, publishedAt, notes, url: r.html_url as string, ...(sha256 ? { sha256 } : {}) };
}

/**
 * يتحقق من آخر إصدار في RELEASES_REPO: بعد ثواني من start() ثم كل ربع ساعة لو التحقق التلقائي شغّال،
 * أو عند «تحقق الآن». الخادم يعرض الخبر بس، والتنزيل والتثبيت في apps/desktop/updater.cjs. عدم الاتصال وحد الطلبات يُسجَّلون بصمت
 * (بدون أي نافذة)، وآخر نتيجة ناجحة تبقى.
 */
export class UpdateChecker {
  private readonly current: string;
  private readonly fetchImpl: typeof fetch;
  private readonly file: string;
  private readonly now: () => number;
  private state: Saved;
  private readonly store: boolean;
  private updated = false;
  private error: string | undefined;
  private inflight: Promise<UpdateInfo> | null = null;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private listeners = new Set<(info: UpdateInfo) => void>();

  constructor(opts: UpdateCheckerOptions) {
    this.current = opts.currentVersion;
    this.fetchImpl = opts.fetch ?? fetch;
    this.file = opts.file ?? updatesFile();
    this.now = opts.now ?? Date.now;
    this.store = opts.store ?? process.env.SEEWORK_STORE === "1";
    this.state = this.load();
    if (this.updated) this.save();
  }

  /** يستقبل الحالة بعد كل تغيير (للبث لكل النوافذ) */
  onChange(listener: (info: UpdateInfo) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  info(): UpdateInfo {
    const { skipped, checkedAt, autoCheck, autoDownload, beta } = this.state;
    // إصدار تجريبي محفوظ من قبل ما يطفّي المستخدم الخيار: ما ينعرض
    const latest = this.state.latest && (beta || !isPrereleaseVersion(this.state.latest.version)) ? this.state.latest : undefined;
    const available = !this.store && !!latest && compareVersions(latest.version, this.current) > 0 && !skipped.includes(latest.version);
    return {
      current: this.current,
      autoCheck,
      autoDownload,
      beta,
      checking: !!this.inflight,
      ...(checkedAt ? { checkedAt } : {}),
      ...(latest ? { latest } : {}),
      available,
      ...(this.updated ? { updated: true as const } : {}),
      ...(this.store ? { store: true as const } : {}),
      skipped: [...skipped],
      ...(this.error ? { error: this.error } : {}),
    };
  }

  /** يجدول التحققات التلقائية؛ كل موعد يتأكد إن المستخدم ما أطفأ التحقق */
  start(): void {
    this.stop();
    if (this.store) return;
    const tick = () => {
      if (this.state.autoCheck) void this.check();
    };
    const first = setTimeout(() => {
      tick();
      const every = setInterval(tick, CHECK_INTERVAL_MS);
      every.unref?.();
      this.timers.push(every);
    }, FIRST_CHECK_DELAY_MS);
    first.unref?.();
    this.timers.push(first);
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  /** تحقق واحد؛ أي طلب أثناء تحقق جارٍ يشارك نفس الوعد. ما يرمي: الفشل ينحفظ في error */
  check(): Promise<UpdateInfo> {
    if (this.store) return Promise.resolve(this.info());
    if (this.inflight) return this.inflight;
    this.inflight = (async () => {
      try {
        await this.fetchLatest();
      } catch (err) {
        log.error("خطأ غير متوقع في التحقق من التحديثات", { err });
        this.fail("تعذّر التحقق من التحديثات.");
      } finally {
        this.inflight = null;
      }
      return this.emit();
    })();
    this.emit();
    return this.inflight;
  }

  skip(version: string): UpdateInfo {
    if (typeof version !== "string" || !VERSION_RE.test(version)) throw new Error("رقم الإصدار غير صالح.");
    if (!this.state.skipped.includes(version)) {
      this.state.skipped = [...this.state.skipped, version].slice(-MAX_SKIPPED);
      this.save();
    }
    log.info("تخطّى المستخدم إصداراً", { data: { version } });
    return this.emit();
  }

  setAuto(enabled: boolean): UpdateInfo {
    this.state.autoCheck = enabled === true;
    this.save();
    log.info("تغيّر التحقق التلقائي من التحديثات", { data: { enabled: this.state.autoCheck } });
    return this.emit();
  }

  setOptions(o: { autoDownload?: unknown; beta?: unknown }): UpdateInfo {
    const switched = typeof o.beta === "boolean" && o.beta !== this.state.beta;
    if (typeof o.autoDownload === "boolean") this.state.autoDownload = o.autoDownload;
    if (typeof o.beta === "boolean") this.state.beta = o.beta;
    this.save();
    log.info("تغيّرت خيارات التحديث", { data: { autoDownload: this.state.autoDownload, beta: this.state.beta } });
    if (switched) {
      // تحقق شغّال بالخيار القديم: نعيده بعده
      const running = this.inflight;
      void (running ? running.then(() => this.check()) : this.check());
    }
    return this.emit();
  }

  private async fetchLatest(): Promise<UpdateInfo> {
    const beta = this.state.beta;
    let res: Response;
    try {
      res = await this.fetchImpl(beta ? RECENT_URL : LATEST_URL, {
        headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": `SeeWork/${this.current}` },
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });
    } catch (err) {
      const timeout = (err as Error).name === "TimeoutError" || (err as Error).name === "AbortError";
      log.info(timeout ? "انتهت مهلة التحقق من التحديثات" : "تعذّر الاتصال للتحقق من التحديثات", { data: { reason: clip((err as Error).message, 200) } });
      return this.fail(timeout ? "انتهت مهلة الاتصال بـ GitHub." : "لا يوجد اتصال بالإنترنت أو GitHub لا يرد.");
    }
    if (res.status === 403 || res.status === 429) {
      const reset = Number(res.headers.get("x-ratelimit-reset"));
      log.warn("GitHub رفض طلب التحقق من التحديثات (حد الطلبات)", { data: { status: res.status, reset: Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000).toISOString() : undefined } });
      return this.fail("وصلنا إلى حد طلبات GitHub مؤقتاً؛ ستُعاد المحاولة لاحقاً.");
    }
    if (res.status === 404) {
      // ما فيه إصدار نهائي منشور بعد: نجاح بدون إصدار
      log.info("لا يوجد إصدار منشور بعد", { data: { repo: RELEASES_REPO } });
      return this.succeed(undefined);
    }
    if (!res.ok) {
      log.warn("رد غير متوقع من GitHub عند التحقق من التحديثات", { data: { status: res.status } });
      return this.fail(`رد غير متوقع من GitHub (${res.status}).`);
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch (err) {
      log.warn("رد GitHub ليس JSON صالحاً", { data: { reason: clip((err as Error).message, 200) } });
      return this.fail("رد GitHub غير صالح.");
    }
    const release = (Array.isArray(body) ? body : [body])
      .map((r) => parseRelease(r, beta))
      .filter((r) => r !== null)
      .sort((x, y) => compareVersions(y.version, x.version))[0];
    if (!release) {
      log.info("آخر إصدار منشور مسودة أو تجريبي أو غير صالح؛ تم تجاهله");
      return this.succeed(this.state.latest);
    }
    log.info("اكتمل التحقق من التحديثات", { data: { current: this.current, latest: release.version } });
    return this.succeed(release);
  }

  private succeed(latest: UpdateRelease | undefined): UpdateInfo {
    this.error = undefined;
    this.state = { ...this.state, checkedAt: this.now(), latest };
    if (!latest) delete this.state.latest;
    this.save();
    return this.info();
  }

  private fail(message: string): UpdateInfo {
    this.error = message;
    return this.info();
  }

  private emit(): UpdateInfo {
    const info = this.info();
    for (const l of this.listeners) l(info);
    return info;
  }

  private load(): Saved {
    // اللي ركّب نسخة تجريبية يستقبل اللي بعدها، إلا لو طفّاها
    const onBeta = isPrereleaseVersion(this.current);
    const fresh: Saved = { v: 1, autoCheck: true, autoDownload: true, beta: onBeta, skipped: [], ran: this.current };
    try {
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as Partial<Saved>;
      const latest = raw.latest && typeof raw.latest.version === "string" && VERSION_RE.test(raw.latest.version) && isAllowedReleaseUrl(raw.latest.url) ? raw.latest : undefined;
      this.updated = raw.ran !== this.current && (typeof raw.ran !== "string" || !VERSION_RE.test(raw.ran) || compareVersions(this.current, raw.ran) > 0);
      return {
        v: 1,
        ran: this.current,
        autoCheck: raw.autoCheck !== false,
        autoDownload: raw.autoDownload !== false,
        beta: typeof raw.beta === "boolean" ? raw.beta : onBeta,
        ...(typeof raw.checkedAt === "number" ? { checkedAt: raw.checkedAt } : {}),
        ...(latest ? { latest } : {}),
        skipped: Array.isArray(raw.skipped) ? raw.skipped.filter((v): v is string => typeof v === "string" && VERSION_RE.test(v)).slice(-MAX_SKIPPED) : [],
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.warn("تعذّرت قراءة ملف التحديثات؛ البدء من جديد", { err });
      return fresh;
    }
  }

  private save(): void {
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      atomicWriteFileSync(this.file, JSON.stringify(this.state, null, 2));
    } catch (err) {
      log.warn("تعذّر حفظ ملف التحديثات", { err });
    }
  }
}
