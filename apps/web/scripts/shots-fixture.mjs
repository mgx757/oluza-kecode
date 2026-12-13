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
  base(SESSION_ID, "C:\\projects\\kecode-demo", "awaiting-approval", now),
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
  ev({ type: "edit-request", edit: { id: "e1", tool: "Edit", filePath: "C:\\projects\\kecode-demo\\src\\config.ts", before, after } }),
  ev({ type: "edit-request", edit: { id: "e2", tool: "Edit", filePath: "C:\\projects\\kecode-demo\\src\\styles\\layout.css", before: cssBefore, after: cssAfter, more: [{ tool: "Write", filePath: "C:\\projects\\kecode-demo\\src\\styles\\mobile.css", before: "", after: lines(6, (i) => `@media (max-width: 760px) { .x${i} { display: none; } }`) }] } }),
  ev({ type: "tool-request", request: { id: "r1", tool: "Bash", input: { command: "pnpm -r --no-bail test -- --reporter=verbose", description: "تشغيل الاختبارات" } } }),
];

/** لوحة المهام لكل مشروع (ترجع لأمر get-tasks) */
const taskList = {
  "C:\\projects\\kecode-demo": [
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
