// DEMO: remove before release
// بيانات تجريبية لصفحة «نظرة عامة» (SEEWORK_DEMO=1 فقط). في الذاكرة بالكامل: ما تُكتب في مجلد البيانات
// ولا في سجل النشاط ولا تختلط ببيانات حقيقية. عشوائية ثابتة (seed) والأوقات نسبة لـ now.
import type { ActivityRecord, Overview, ProjectEntry, ProjectSchedule, SessionInfo, Task, TaskList, TaskStatus } from "@seework/shared";
import { buildOverview, type OverviewDeps } from "../overview.js";

// DEMO: remove before release
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

// DEMO: remove before release
/** عشوائية ثابتة (mulberry32) */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// DEMO: remove before release
/** الدعوة الوحيدة المسموحة: تفعيل الوضع التجريبي في التطوير فقط */
export const demoEnabled = () => process.env.SEEWORK_DEMO === "1" && process.env.NODE_ENV !== "production";

interface DemoProject {
  key: string;
  name: string;
  source: ProjectEntry["source"];
  branch: string;
  changed: number;
  tasks: [string, TaskStatus, ("claude-code" | "codex")?, string?][];
}

// DEMO: remove before release
const PROJECTS: DemoProject[] = [
  {
    key: "demo-zarx",
    name: "zarx",
    source: "github",
    branch: "feat/payments",
    changed: 6,
    tasks: [
      ["إضافة بوابة دفع Stripe", "running"],
      ["كتابة اختبارات وحدة لخدمة الفواتير", "review"],
      ["إصلاح خطأ التقريب في ضريبة القيمة المضافة", "failed", "claude-code", "فشل أمر pnpm test (3 اختبارات)"],
      ["إرسال إيصال بريدي بعد الدفع", "blocked"],
      ["توثيق واجهة /v1/charges", "done"],
    ],
  },
  {
    key: "demo-oluza-cms",
    name: "oluza-cms",
    source: "local",
    branch: "main",
    changed: 2,
    tasks: [
      ["بناء محرر المقالات (Markdown)", "running", "codex"],
      ["دعم اللغة العربية في البحث", "review"],
      ["إضافة صلاحيات الأدوار", "new"],
      ["ترحيل جدول المستخدمين", "stopped", "claude-code", "أُوقفت المهمة."],
      ["تحسين سرعة تحميل الصور", "queued"],
    ],
  },
  {
    key: "demo-oluza-shell",
    name: "oluza-shell",
    source: "github",
    branch: "feat/command-bar",
    changed: 0,
    tasks: [
      ["شريط الأوامر: الأوامر الأخيرة", "running"],
      ["توحيد ألوان الوضع الفاتح", "review"],
      ["تجاوب الجوال للشريط الجانبي", "new"],
      ["اختبارات RTL للهيكل", "done"],
    ],
  },
  {
    key: "demo-atlas-commerce",
    name: "atlas-commerce",
    source: "local",
    branch: "develop",
    changed: 11,
    tasks: [
      ["سلة التسوق: حفظ العناصر بين الجلسات", "new"],
      ["ربط شركة الشحن", "blocked"],
      ["تقرير المبيعات الأسبوعي", "done"],
    ],
  },
];

// DEMO: remove before release
/** مجموعة نتائج جاهزة للصفحة: بدون أي قراءة من المخازن الحقيقية */
export function buildDemoOverview(now: number = Date.now(), seed = 7): Overview {
  const rand = rng(seed);
  const between = (lo: number, hi: number) => lo + rand() * (hi - lo);
  const list: TaskList = { id: "l1", name: "المهام", createdAt: now - 20 * DAY };

  const boards = new Map<string, Task[]>();
  const sessionOfTask = new Map<string, string>();
  for (const p of PROJECTS) {
    const tasks: Task[] = p.tasks.map(([title, status, engine, error], i) => {
      const id = `${p.key}-t${i + 1}`;
      const updatedAt = now - Math.round(between(8, 60 * 20)) * MIN;
      const t: Task = { id, listId: "l1", title, description: "", engine: engine ?? "claude-code", approvalMode: "protected", status, createdAt: now - 10 * DAY, updatedAt, ...(error ? { error } : {}) };
      if (status === "running" || status === "review" || status === "failed" || status === "stopped") {
        t.sessionId = `demo-s-${id}`;
        sessionOfTask.set(id, t.sessionId);
      }
      return t;
    });
    // blocked على مهمة فاشلة: تظهر في «يحتاج انتباهك»
    if (p.key === "demo-zarx") tasks[3].dependsOn = [tasks[2].id];
    // blocked عادي على مهمة جديدة: ما تظهر
    if (p.key === "demo-atlas-commerce") tasks[1].dependsOn = [tasks[0].id];
    boards.set(p.key, tasks);
  }

  const entries: ProjectEntry[] = PROJECTS.map((p, i) => ({
    key: p.key,
    dir: `/demo/${p.name}`,
    name: p.name,
    addedAt: now - (30 - i) * DAY,
    source: p.source,
    ...(p.source === "github" ? { remoteUrl: `https://github.com/oluza/${p.name}` } : {}),
    git: { isRepo: true, branch: p.branch, changed: p.changed, checkedAt: now, lastCommitAt: now - (i + 1) * 3 * HOUR },
    openTasks: (boards.get(p.key) ?? []).filter((t) => ["new", "queued", "blocked", "running", "review"].includes(t.status)).length,
    exists: true,
  }));
  const dirToKey = new Map(entries.map((e) => [e.dir, e.key]));

  const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 };
  const sess = (id: string, project: string, engine: SessionInfo["engine"], status: SessionInfo["status"], mode: "manual" | "protected", task: Task | undefined, ago: number, title?: string): SessionInfo =>
    ({
      id,
      cwd: `/demo/${project}`,
      workspace: { mode: "worktree", originalDir: `/demo/${project}`, git: true },
      engine,
      status,
      usage,
      createdAt: now - ago * MIN - 40 * MIN,
      ...(title ? { title } : {}),
      lastActivity: now - ago * MIN,
      approvalMode: mode,
      ...(task ? { task: { id: task.id, title: task.title } } : {}),
    }) as SessionInfo;
  const find = (key: string, i: number) => boards.get(key)![i];
  const t1 = find("demo-zarx", 0);
  const t2 = find("demo-oluza-cms", 0);
  const t3 = find("demo-oluza-shell", 0);
  // 3 موافقات + سؤال واحد موزّعة على الجلسات الشغّالة
  const turns = (engine: "claude-code" | "codex", days = 7) => {
    const out: { ts: number; startTs: number; costUsd?: number }[] = [];
    for (let d = 0; d < days; d++) {
      const ts = now - d * DAY - Math.round(between(1, 5) * HOUR);
      const startTs = ts - Math.round(between(6, 45)) * MIN;
      out.push(engine === "claude-code" ? { ts, startTs, costUsd: Math.round(between(0.2, 1.8) * 100) / 100 } : { ts, startTs });
    }
    return out;
  };
  const steps = (cwd: string, list: [number, string, string][]) => list.map(([ago, tool, summary]) => ({ at: now - ago * 1000, tool, summary: summary.startsWith("src") ? `${cwd}/${summary}` : summary }));
  const stripeBefore = ["export async function charge(amount: number) {", "  return null;", "}"].join("\n");
  const stripeAfter = ["import Stripe from \"stripe\";", "", "const stripe = new Stripe(process.env.STRIPE_KEY!);", "", "export async function charge(amount: number) {", "  const intent = await stripe.paymentIntents.create({ amount, currency: \"sar\" });", "  return intent.id;", "}"].join("\n");
  const s1 = sessionOfTask.get(t1.id)!;
  const s2 = sessionOfTask.get(t2.id)!;
  const sessions: ReturnType<OverviewDeps["sessions"]> = [
    {
      info: sess(s1, "zarx", "claude-code", "awaiting-approval", "manual", t1, 3),
      pending: { approvals: 3, questions: 0 },
      lastLine: "pnpm add stripe @stripe/stripe-js",
      turns: turns("claude-code"),
      since: now - 14 * MIN,
      steps: steps("/demo/zarx", [[20, "Edit", "src/payments/stripe.ts"], [95, "Read", "src/payments/invoice.ts"], [260, "Bash", "pnpm test"]]),
      decisions: [
        { id: "demo-d1", at: now - 6 * MIN, tool: "edit", input: {}, edit: { id: "demo-d1", tool: "Edit", filePath: "/demo/zarx/src/payments/stripe.ts", before: stripeBefore, after: stripeAfter } },
        { id: "demo-d2", at: now - 4 * MIN, tool: "Bash", input: { command: "pnpm add stripe @stripe/stripe-js" } },
        { id: "demo-d3", at: now - 2 * MIN, tool: "Bash", input: { command: "rm -rf dist && pnpm build" } },
      ],
    },
    {
      info: sess(s2, "oluza-cms", "codex", "awaiting-answer", "protected", t2, 9),
      pending: { approvals: 1, questions: 1 },
      lastLine: "هل نبقي دعم Markdown القديم أم نحذفه؟",
      turns: turns("codex"),
      since: now - 31 * MIN,
      steps: steps("/demo/oluza-cms", [[45, "Read", "/demo/.env.local"], [180, "Edit", "src/editor/Markdown.tsx"], [400, "Shell", "pnpm test"]]),
      decisions: [{ id: "demo-d4", at: now - 5 * MIN, tool: "Read", input: { file_path: "/demo/.env.local" } }],
    },
    {
      info: sess(sessionOfTask.get(t3.id)!, "oluza-shell", "claude-code", "running", "protected", t3, 1),
      pending: { approvals: 0, questions: 0 },
      lastLine: "Editing src/shell/CommandBar.tsx",
      turns: turns("claude-code", 3),
      since: now - 8 * MIN,
      steps: steps("/demo/oluza-shell", [[8, "Edit", "src/shell/CommandBar.tsx"], [70, "Grep", "useCommandBar"], [140, "Read", "src/shell/CommandBar.tsx"]]),
    },
    // جلسات خلصت في نسخ مستقلة وما انراجعت (نصيحة «راجعها»)
    { info: sess("demo-s-done-1", "zarx", "claude-code", "idle", "protected", undefined, 90, "اختبارات الويب"), pending: { approvals: 0, questions: 0 }, lastLine: "", turns: turns("claude-code", 2) },
    { info: sess("demo-s-done-2", "oluza-cms", "codex", "idle", "protected", undefined, 300, "ترحيل البيانات"), pending: { approvals: 0, questions: 0 }, lastLine: "", turns: turns("codex", 5) },
  ];

  const schedules: Record<string, ProjectSchedule> = {
    "/demo/zarx": { listId: "l1", time: "09:00", timeZone: "Asia/Riyadh", enabled: true, nextRun: now + 7 * HOUR },
    "/demo/atlas-commerce": { listId: "l1", time: "23:00", timeZone: "Asia/Riyadh", enabled: true, nextRun: now + 20 * HOUR },
  };

  // 25 حدث خلال آخر 3 أيام (الأحدث أولاً)
  const titles = PROJECTS.flatMap((p) => boards.get(p.key)!.map((t) => ({ p, t })));
  const kinds: ((i: number, at: number) => ActivityRecord)[] = [
    (i, at) => ({ at, type: "task-status", project: titles[i % titles.length].p.key, taskId: titles[i % titles.length].t.id, title: titles[i % titles.length].t.title, from: "running", to: "review" }),
    (i, at) => ({ at, type: "task-status", project: titles[i % titles.length].p.key, taskId: titles[i % titles.length].t.id, title: titles[i % titles.length].t.title, from: "queued", to: "running" }),
    (_i, at) => ({ at, type: "review-decision", project: "demo-oluza-shell", decision: "approved" }),
    (_i, at) => ({ at, type: "merge-done", project: "demo-oluza-shell", target: "main" }),
    (_i, at) => ({ at, type: "brain-changed", project: "demo-zarx", scope: "project", added: ["قواعد الدفع"], changed: [], removed: [] }),
    (_i, at) => ({ at, type: "schedule-run", project: "demo-zarx", result: "started", tasks: 2 }),
    (_i, at) => ({ at, type: "command-executed", project: "demo-oluza-cms", reqId: "demo", kind: "create_task", summary: "إنشاء مهمة: إضافة صلاحيات الأدوار", values: "" }),
    (i, at) => ({ at, type: "task-status", project: titles[i % titles.length].p.key, taskId: titles[i % titles.length].t.id, title: titles[i % titles.length].t.title, from: "review", to: "done" }),
  ];
  const events: ActivityRecord[] = Array.from({ length: 25 }, (_, i) => kinds[Math.floor(rand() * kinds.length)](i, now - Math.round((i / 25) * 3 * DAY * (0.6 + rand() * 0.4)) - 2 * MIN)).sort((a, b) => b.at - a.at);

  const o = buildOverview({
    now: () => now,
    projects: () => entries,
    board: (dir) => ({ lists: [list], tasks: boards.get(dirToKey.get(dir) ?? "") ?? [] }),
    sessions: () => sessions,
    schedule: (dir) => schedules[dir] ?? null,
    recent: (limit) => events.slice(0, limit),
    // atlas-commerce بدون قواعد (نصيحة «أضف قواعد»)
    brainDocs: (dir) => (dir && dir !== "/demo/atlas-commerce" ? 1 : 0),
  });
  return { ...o, demo: true };
}
