/** بيانات وهمية للقطات (scripts/shots.mjs): جلسة فيها محادثة، تعديل ملف، تعديل ملفين، وأمر Bash ينتظر الموافقة */
export const SESSION_ID = "s-shots";
const now = Date.UTC(2026, 11, 13, 9, 0, 0);
const base = (id, dir, status, lastActivity) => ({
  id,
  cwd: dir,
  engine: "claude-code",
  status,
  workspace: { mode: "direct", originalDir: dir, git: true },
  usage: { inputTokens: 1200, outputTokens: 800, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0.04 },
  createdAt: now - 3600e3,
  lastActivity,
});
export const sessions = [
  base(SESSION_ID, "C:\\projects\\seework-demo", "awaiting-approval", now),
  base("s-other", "C:\\projects\\another-project-with-a-long-name", "idle", now - 7200e3),
];

const lines = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join("\n");
const longLine = "export const veryLongConfigurationValue = computeSomethingExpensive(alpha, beta, gamma, delta, epsilon, zeta, eta, theta);";
const before = lines(30, (i) => `const value${i} = ${i};`);
const after = before.replace("const value11 = 11;", `const value11 = 42;\n${longLine}`).replace("const value19 = 19;\n", "");
const cssBefore = lines(12, (i) => `.row-${i} { padding: ${i}px; }`);
const cssAfter = cssBefore.replace(".row-4 { padding: 4px; }", ".row-4 { padding: 4px; margin-inline: auto; }");

let seq = 0;
const ev = (e) => ({ ...e, sessionId: SESSION_ID, seq: ++seq });
export const events = [
  ev({ type: "user-text", text: "عدّل ملف الإعدادات وشغّل الاختبارات بعدها" }),
  ev({ type: "assistant-text", text: "تمام. بقرأ الملف أولاً ثم أعدّل القيمة المطلوبة، وبعدها أشغّل `pnpm test` للتأكد إن كل شي سليم.\n\nهذا نص أطول شوي عشان نشوف كيف يلتف السطر على شاشة الجوال الضيقة." }),
  ev({ type: "tool-use", tool: "Read", summary: "src/config.ts" }),
  ev({ type: "edit-request", edit: { id: "e1", tool: "Edit", filePath: "C:\\projects\\seework-demo\\src\\config.ts", before, after } }),
  ev({ type: "edit-request", edit: { id: "e2", tool: "Edit", filePath: "C:\\projects\\seework-demo\\src\\styles\\layout.css", before: cssBefore, after: cssAfter, more: [{ tool: "Write", filePath: "C:\\projects\\seework-demo\\src\\styles\\mobile.css", before: "", after: lines(6, (i) => `@media (max-width: 760px) { .x${i} { display: none; } }`) }] } }),
  ev({ type: "tool-request", request: { id: "r1", tool: "Bash", input: { command: "pnpm -r --no-bail test -- --reporter=verbose", description: "تشغيل الاختبارات" } } }),
];

/** لوحة المهام لكل مشروع (ترجع لأمر get-tasks) */
const taskList = {
  "C:\\projects\\seework-demo": [
    { id: "t1", title: "توحيد ملف الإعدادات", detail: "نقل القيم الثابتة إلى config.ts مع اختبارات.", createdAt: now - 5 * 3600e3, sessionId: SESSION_ID },
    { id: "t2", title: "تحسين تخطيط الجوال", detail: "إخفاء العناصر الثانوية تحت 760px.", createdAt: now - 4 * 3600e3 },
    { id: "t3", title: "تنظيف سجل الأخطاء", createdAt: now - 6 * 3600e3, doneAt: now - 3600e3 },
  ],
  "C:\\projects\\another-project-with-a-long-name": [
    { id: "t4", title: "مراجعة صلاحيات المستودع", detail: "التأكد من أن السحب التلقائي يقرأ فقط.", createdAt: now - 3 * 3600e3, sessionId: "s-other" },
    { id: "t5", title: "كتابة دليل التشغيل", createdAt: now - 2 * 3600e3 },
  ],
};
export const tasksFor = (sessionId) => {
  const s = sessions.find((x) => x.id === sessionId);
  const dir = s?.cwd ?? "";
  return { type: "tasks", sessionId, scope: dir.toLowerCase(), dir, tasks: taskList[dir] ?? [] };
};

/** جلسات إضافية لسكن SeeWork فقط (عشان لقطات classic/v2 تبقى مثل المرجع): نسخة مستقلة فيها تغييرات، وجلسة انحفظت واندمجت */
const wt = (id, branch, state, status, lastActivity) => ({
  ...base(id, "C:\\projects\\seework-demo", status, lastActivity),
  workspace: { mode: "worktree", originalDir: "C:\\projects\\seework-demo", git: true, worktreePath: `C:\\seework-data\\worktrees\\${id}`, branch, baseBranch: "main", state },
});
export const seeworkSessions = [
  wt("s-wt", "seework/rtl-shell", "active", "idle", now - 600e3),
  wt("s-merged", "seework/a4f9c12", "merged", "idle", now - 3 * 3600e3),
];
export const changesFor = (sessionId) => ({
  type: "workspace-changes",
  sessionId,
  files: sessionId === "s-wt"
    ? [
        { path: "src/screens/Projects.tsx", status: "modified", before: lines(8, (i) => `const row${i} = ${i};`), after: lines(8, (i) => `const row${i} = ${i};`).replace("const row3 = 3;", "const row3 = 30;\nconst rowExtra = true;") },
        { path: "src/screens/Overview.tsx", status: "modified", before: "export const a = 1;\nexport const b = 2;", after: "export const a = 1;\nexport const b = 3;" },
        { path: "electron/main.cjs", status: "added", before: "", after: "module.exports = {};" },
      ]
    : [],
});

/**
 * بطاقات SeeWork (السؤال، والخطة، والتفويض) بجلستين مستقلتين عن باقي اللقطات (ما تغيّر لقطات classic/v2 ولا شجرة المشاريع):
 * s-cards: تفويض انتهى، وسؤالين من الوكيل، وطلب تفويض ينتظر. s-plan: خطة مقترحة (الجلسة جاهزة عشان أزرارها تشتغل).
 * نصوص عربية مع إنجليزي طويل وكود، عشان نشوف الالتفاف والاتجاه.
 */
export const CARDS_SESSION_ID = "s-cards";
export const PLAN_SESSION_ID = "s-plan";
const longEn = "Normalize every incoming path with path.resolve(root, target) and reject anything that escapes the workspace root, including symlinks under node_modules/.pnpm/some-very-long-package-name@1.2.3/node_modules.";
const planText = [
  "١. تطبيع المسارات وحظر التنقل للخلف `..` قبل تنفيذ أي أمر.",
  `٢. تحديث دالة التحقق في \`src/permission-policy.mjs\`: ${longEn}`,
  "٣. إضافة حالات اختبار في `tests/permissions-github.test.mjs`:",
  "",
  "```ts",
  "export const allowPath = (root: string, target: string) => path.resolve(root, target).startsWith(path.resolve(root) + path.sep);",
  "```",
].join("\n");
export const cardSessions = [
  base(CARDS_SESSION_ID, "C:\\projects\\seework-demo", "awaiting-answer", now),
  { ...base(PLAN_SESSION_ID, "C:\\projects\\seework-demo", "idle", now - 60e3), pendingPlan: { id: "p1", text: planText } },
];
let cardSeq = 0;
const cev = (e) => ({ ...e, sessionId: CARDS_SESSION_ID, seq: ++cardSeq });
export const cardEvents = [
  cev({ type: "user-text", text: "راجع سياسة الصلاحيات وخلّ Codex يتأكد من الاختبارات" }),
  cev({ type: "delegation-start", id: "d1", engine: "codex", mode: "review", source: "ui", task: `راجع التغييرات في سياسة الصلاحيات. ${longEn}`, by: "claude-code" }),
  cev({ type: "tool-use", tool: "Read", summary: "src/permission-policy.mjs", sub: "d1" }),
  cev({ type: "delegation-result", id: "d1", engine: "codex", mode: "review", ok: true, text: "التغيير سليم. ملاحظة وحدة: `allowPath` لازم تقارن بعد `fs.realpath` عشان الروابط الرمزية.", files: [], commands: ["pnpm test --filter permissions"], durationMs: 94_000 }),
  cev({ type: "question-request", id: "q1", questions: [
    { header: "النطاق", question: `وين أطبّق التحقق؟ Which folders should the check cover when ${longEn.slice(0, 80)}…`, multiSelect: false, options: [
      { label: "src/ فقط", description: "أسرع، ويغطي كود التطبيق بس." },
      { label: "All workspace packages (packages/shared/src/permissions/policy-loader.ts too)", description: "Covers every package in the pnpm workspace, including generated code." },
    ] },
    { header: "الاختبارات", question: "أي اختبارات أضيف؟", multiSelect: true, options: [
      { label: "مسارات بـ ..", description: "" },
      { label: "روابط رمزية", description: "symlink → outside root" },
      { label: "مسارات ويندوز", description: "C:\\Users\\name\\..\\..\\Windows" },
    ] },
  ] }),
  cev({ type: "delegation-request", id: "dq1", from: "claude-code", engine: "codex", mode: "execute", task: `نفّذ الخطوة ٢ من الخطة: ${longEn}\n\n\`\`\`sh\npnpm --filter @seework/server test -- permissions\n\`\`\`` }),
];

/** حالة المحرّكات لسكن SeeWork (صفحة الوكلاء) */
export const seeworkEngines = {
  type: "engines-status",
  checkedAt: now,
  statuses: [
    { engine: "claude-code", state: "ready", version: "2.1.0" },
    { engine: "codex", state: "ready", version: "0.80.0" },
    { engine: "opencode", state: "not-installed", installCommand: "npm i -g opencode-ai" },
  ],
};
