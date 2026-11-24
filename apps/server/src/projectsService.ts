import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { isOpenTask, type ProjectEntry, type ProjectGitInfo } from "@seework/shared";
import { projectKey } from "./brain.js";
import { detectSource, readGitInfos, webUrl } from "./projectGit.js";
import { addProject, autoRegister, listRegistry, removeProject } from "./projectRegistry.js";
import { readBoard } from "./tasks.js";

/**
 * خدمة سجل المشاريع للخادم: تدمج السجل + حالة git المخزّنة + عدّاد المهام المفتوحة.
 * القراءة المحلية لحالة git تتم عند أول ظهور للمشروع وبطلب «تحديث»؛ الباقي من الذاكرة.
 * ما فيها أي منطق موافقات أو أمان.
 */
export class ProjectsService {
  private readonly cache = new Map<string, ProjectGitInfo>();
  private inflight = new Set<string>();
  private running = new Set<Promise<void>>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly deps: {
      /** مجلدات المشاريع الأصلية للجلسات الحيّة (للتسجيل التلقائي) */
      sessionDirs: () => string[];
      broadcast: (e: { type: "projects"; projects: ProjectEntry[] }) => void;
      /** يضيف بيانات GitHub للمشاريع المطابقة (القائمة التلقائية) */
      decorate?: (entries: ProjectEntry[]) => ProjectEntry[];
      timeoutMs?: number;
    },
  ) {}

  /** توقيع آخر قائمة بُثّت (لتجنّب البث المتكرر لنفس الحالة في الفحص الدوري) */
  private sig = "";

  /** فحص دوري محلي (بدون fetch): يلتقط تغيّر السجل وحالة git من خارج SeeWork ويبثها لو تغيّرت. يرجّع دالة إيقاف */
  start(intervalMs = 30_000): () => void {
    const t = setInterval(() => void this.poll().catch(() => undefined), intervalMs);
    t.unref?.();
    return () => clearInterval(t);
  }

  async poll() {
    this.sync();
    const items = listRegistry().map((p) => ({ key: p.key, dir: p.dir }));
    const busy = items.filter((i) => !this.inflight.has(i.key));
    if (busy.length) {
      const infos = await readGitInfos(busy.map((i) => i.dir), { fetch: false, timeoutMs: this.deps.timeoutMs });
      busy.forEach((i, n) => this.cache.set(i.key, infos[n]));
    }
    const entries = this.entries();
    const sig = JSON.stringify(entries);
    if (sig === this.sig) return;
    this.sig = sig;
    this.deps.broadcast({ type: "projects", projects: entries });
  }

  /** يسجّل مجلدات الجلسات (يرجّع true لو تغيّر السجل) */
  sync(): boolean {
    return autoRegister(this.deps.sessionDirs());
  }

  entries(): ProjectEntry[] {
    this.sync();
    const out: ProjectEntry[] = [];
    for (const p of listRegistry()) {
      const git = this.cache.get(p.key) ?? null;
      const remote = git?.remote;
      const url = remote ? webUrl(remote) : null;
      const { remote: _raw, ...safeGit } = git ?? ({} as ProjectGitInfo);
      void _raw;
      let openTasks = 0;
      try {
        openTasks = readBoard(p.dir).tasks.filter(isOpenTask).length;
      } catch {
        /* لوحة تالفة: نعدّها صفراً */
      }
      out.push({
        key: p.key,
        dir: p.dir,
        name: p.name,
        addedAt: p.addedAt,
        source: detectSource(remote),
        ...(url ? { remoteUrl: url } : {}),
        git: git ? safeGit : null,
        openTasks,
        exists: existsSync(p.dir) && statSync(p.dir).isDirectory(),
      });
    }
    return this.deps.decorate ? this.deps.decorate(out) : out;
  }

  /** يبث القائمة (مؤجَّل 150ms لتجميع التغيّرات المتتالية) ويقرأ حالة git للمشاريع الجديدة */
  notify() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.deps.broadcast({ type: "projects", projects: this.entries() });
      void this.fillMissing();
    }, 150);
    this.timer.unref?.();
  }

  /** مشاريع بدون حالة git بعد: نقرأها بالتوازي مرة وحدة */
  /** ينتظر قراءات git الجارية (والناقصة) لين تخلص */
  async ensureGit() {
    await this.fillMissing();
    await Promise.all([...this.running]);
  }

  private async fillMissing() {
    const todo = listRegistry().filter((p) => !this.cache.has(p.key) && !this.inflight.has(p.key));
    if (todo.length) await this.read(todo.map((p) => ({ key: p.key, dir: p.dir })), false);
  }

  private read(items: { key: string; dir: string }[], fetch: boolean): Promise<void> {
    const p = this.readNow(items, fetch);
    this.running.add(p);
    void p.finally(() => this.running.delete(p));
    return p;
  }

  private async readNow(items: { key: string; dir: string }[], fetch: boolean) {
    for (const i of items) this.inflight.add(i.key);
    try {
      const infos = await readGitInfos(items.map((i) => i.dir), { fetch, timeoutMs: this.deps.timeoutMs });
      items.forEach((i, n) => this.cache.set(i.key, infos[n]));
    } finally {
      for (const i of items) this.inflight.delete(i.key);
    }
    this.deps.broadcast({ type: "projects", projects: this.entries() });
  }

  /** «تحديث»: مشروع واحد أو الكل بالتوازي؛ fetch = فحص الشبكة (زر الصفحة فقط) */
  async refresh(dir?: string, fetch = false) {
    this.sync();
    const all = listRegistry();
    const key = dir ? projectKey(path.resolve(dir)) : null;
    const items = (key ? all.filter((p) => p.key === key) : all).map((p) => ({ key: p.key, dir: p.dir }));
    if (items.length) await this.read(items, fetch);
  }

  add(dir: string) {
    const p = addProject(dir);
    this.cache.delete(p.key);
    this.notify();
    return p;
  }

  remove(dir: string): boolean {
    const ok = removeProject(dir);
    if (ok) this.notify();
    return ok;
  }
}
