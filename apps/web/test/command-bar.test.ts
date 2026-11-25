import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { COMMAND_PAGES, type CommandAction, type CommandBarEvent, type CommandContextProject } from "@seework/shared";
import { actionCommands, appendDoc, editAction, loadRecent, pushRecent, routeOf, saveRecent, withChoice } from "../src/commandBarModel";
import { PAGES } from "../src/nav";
import { AppShell, type ShellProps } from "../src/shell/AppShell";
import { ActionCard } from "../src/shell/CommandBar";

const projects: CommandContextProject[] = [{ key: "k1", name: "zarx", dir: "C:\\p\\zarx", lists: [{ id: "default", name: "المهام" }, { id: "L2", name: "الأسبوع" }] }];
const task: Extract<CommandAction, { kind: "create_task" }> = { id: "a1", kind: "create_task", project: "k1", title: "اكتب الاختبارات", description: "d", acceptanceCriteria: ["تمر"], engine: "claude-code", list: "الأسبوع", dependsOn: [] };

const render = (over: Partial<ShellProps> = {}) =>
  renderToStaticMarkup(
    createElement(AppShell, {
      route: { page: "tasks" },
      onNavigate: () => {},
      crumbs: ["seework", "المهام"],
      connected: true,
      waiting: 0,
      searchItems: [], onPickSearch: () => {},
      theme: "light",
      onTheme: () => {},
      claudeAuth: { info: { mode: "apiKey", keySaved: true, keyHint: "abcd" }, at: 0 },
      send: () => true,
      children: createElement("p", null, "x"),
      ...over,
    }),
  );

describe("شريط الأوامر: الهيكل", () => {
  it("مكان قرص الحساب: حقل بنجمة ✦ ونص المثال وزر إرسال معطّل وهو فاضي، واختصار Ctrl+J", () => {
    const html = render();
    const actions = html.slice(html.indexOf("vx-top-actions"));
    expect(actions).toContain('class="vx-cmd"');
    expect(actions).toContain("اطلب من SeeWork… مثلاً: سجّل مهمة في zarx");
    expect(actions).toMatch(/class="vx-cmd-send"[^>]*disabled=""|disabled=""[^>]*class="vx-cmd-send"/);
    expect(actions).toContain('aria-keyshortcuts="Control+J"');
    expect(html).not.toContain("vx-user-pill");
  });

  it("الحساب انتقل لأسفل الشريط الجانبي (صورة رمزية بوصف الحساب)", () => {
    const html = render();
    const top = html.slice(html.indexOf("vx-topbar"), html.indexOf("vx-layout"));
    expect(top).not.toContain("الحساب:");
    const bottom = html.slice(html.indexOf("vx-sidebar-bottom"));
    expect(bottom).toContain('aria-label="الحساب: Claude، مفتاح API ••••abcd"');
    expect(bottom).toContain('aria-haspopup="menu"');
  });

  it("Ctrl+J يركّز الشريط وCtrl+K يبقى للبحث", () => {
    const src = readFileSync(new URL("../src/shell/AppShell.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/k === "k"[\s\S]*SEARCH_EVENT\(\)/);
    expect(src).toMatch(/k === "j"[\s\S]*FOCUS_EVENT/);
  });

  it("العرض 320 → 480 عند التركيز (200ms --ease)، والجوال (<700px) أيقونة تفتح لوحاً بعرض الشاشة", () => {
    const css = readFileSync(new URL("../src/shell/shell-vx.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.vx-cmd \{[^}]*width: 320px;/);
    expect(css).toMatch(/\.vx-cmd-pill \{[^}]*transition: width 200ms var\(--ease\)/);
    expect(css).toMatch(/\.vx-cmd:is\(:focus-within, \[data-open="true"\]\) \.vx-cmd-pill \{[^}]*width: var\(--vx-cmd-w, 480px\)/);
    const mobile = css.slice(css.indexOf("@media (max-width: 700px)"), css.indexOf("@media (max-width: 375px)"));
    expect(mobile).toMatch(/\.vx-cmd-trigger \{ display: grid/);
    expect(mobile).toMatch(/\.vx-cmd\[data-sheet="true"\] \{ position: fixed; inset-block-start: 0; inset-inline: 0/);
  });

  it("صفحات open_page = صفحات التطبيق", () => {
    expect([...COMMAND_PAGES]).toEqual(PAGES);
  });
});

describe("شريط الأوامر: البطاقة → أوامر التطبيق الموجودة", () => {
  it("التعديل في البطاقة هو اللي يُنفَّذ: task-save بالقيم بعد التعديل والقائمة الموجودة بمعرّفها", () => {
    const edited = editAction(task, { title: "اكتب اختبارات الدمج", engine: "codex", acceptanceCriteria: ["تمر", " ", "بدون تحذيرات"] });
    const x = actionCommands(edited, projects);
    expect(x).toEqual({
      commands: [{ type: "task-save", path: "C:\\p\\zarx", task: { listId: "L2", title: "اكتب اختبارات الدمج", description: "d", acceptance: "- تمر\n- بدون تحذيرات", engine: "codex", approvalMode: "protected" } }],
    });
  });

  it("قائمة باسم جديد → newList، وبدون قائمة → الأولى", () => {
    expect(actionCommands(editAction(task, { list: "سبرنت 3" }), projects)).toMatchObject({ commands: [{ task: { listId: "", newList: "سبرنت 3" } }] });
    expect(actionCommands(editAction(task, { list: "" }), projects)).toMatchObject({ commands: [{ task: { listId: "default" } }] });
  });

  it("التشغيل والجلسة: task-run وtask-run-many وstart-session (مع الرسالة الأولى)", () => {
    expect(actionCommands({ id: "b", kind: "run_task", project: "k1", taskId: "t1", title: "T" }, projects)).toEqual({ commands: [{ type: "task-run", path: "C:\\p\\zarx", taskId: "t1" }] });
    expect(actionCommands({ id: "c", kind: "run_list", project: "k1", listId: "L2", list: "الأسبوع", taskIds: ["t1", "t2"] }, projects)).toEqual({ commands: [{ type: "task-run-many", path: "C:\\p\\zarx", taskIds: ["t1", "t2"] }] });
    expect(actionCommands({ id: "d", kind: "start_session", project: "k1", engine: "claude-code", prompt: "ابدأ", mode: "direct" }, projects)).toEqual({
      commands: [{ type: "start-session", cwd: "C:\\p\\zarx", engine: "claude-code", isolation: "direct", prompt: "ابدأ" }],
    });
  });

  it("العقل: يضيف الوثيقة على الموجود (ما يستبدل)", () => {
    const x = actionCommands({ id: "e", kind: "add_brain_doc", scope: "project", project: "k1", title: " قواعد ", content: "c" }, projects);
    expect(x).toEqual({ brain: { scope: "project", path: "C:\\p\\zarx", title: "قواعد", content: "c" } });
    const docs = appendDoc([{ id: "old", title: "o", content: "x", updatedAt: 1 }], { title: "قواعد", content: "c" }, "new", 5);
    expect(docs.map((d) => d.id)).toEqual(["old", "new"]);
    expect(actionCommands({ id: "f", kind: "add_brain_doc", scope: "global", title: "عامة", content: "" }, [])).toEqual({ brain: { scope: "global", title: "عامة", content: "" } });
  });

  it("حقول ناقصة أو مشروع غير معروف = خطأ وما فيه أمر", () => {
    expect(actionCommands(editAction(task, { title: "  " }), projects)).toEqual({ error: "عنوان المهمة مطلوب." });
    expect(actionCommands(editAction(task, { project: "nope" }), projects)).toEqual({ error: "اختر المشروع." });
    expect(actionCommands({ id: "d", kind: "start_session", project: "k1", engine: "claude-code", prompt: " ", mode: "worktree" }, projects)).toEqual({ error: "اكتب رسالة البداية." });
  });

  it("البطاقة تعرض كل الحقول وأزرار «تنفيذ» و«تعديل» و«إلغاء»، و«تعديل» يحوّلها لحقول", () => {
    const props = { action: task, projects, onChange: () => {}, onEdit: () => {}, onExecute: () => {}, onCancel: () => {} };
    const view = renderToStaticMarkup(createElement(ActionCard, { ...props, status: { state: "idle" } }));
    for (const s of ["المشروع", "zarx", "العنوان", "اكتب الاختبارات", "الوصف", "معايير القبول", "• تمر", "المحرّك", "Claude", "القائمة", "الأسبوع", "تعتمد على", "تنفيذ", "تعديل", "إلغاء"]) expect(view, s).toContain(s);
    expect(view).not.toContain("<input");
    const edit = renderToStaticMarkup(createElement(ActionCard, { ...props, status: { state: "editing" } }));
    expect(edit).toContain("<input");
    expect(edit).toContain("<select");
    const done = renderToStaticMarkup(createElement(ActionCard, { ...props, status: { state: "executed" } }));
    expect(done).toContain("نُفّذ");
    expect(done).not.toContain(">تنفيذ<");
  });
});

describe("شريط الأوامر: الاختيارات والصفحات والأوامر الأخيرة", () => {
  it("نقر اختيار يعيد الطلب مع التوضيح", () => {
    expect(withChoice("سجّل مهمة في zarx ", "المشروع: zarx-web")).toBe("سجّل مهمة في zarx\nالمشروع: zarx-web");
  });

  it("open_page → مسار الواجهة بمرشّحاته", () => {
    expect(routeOf({ page: "activity", project: "k1", group: "tasks" })).toEqual({ page: "activity", filter: { project: "k1", group: "tasks" } });
    expect(routeOf({ page: "workspace" })).toEqual({ page: "workspace", tab: "sessions" });
    expect(routeOf({ page: "review", session: "s1" })).toEqual({ page: "review", session: "s1" });
    expect(routeOf({ page: "brain" })).toEqual({ page: "brain" });
  });

  it("آخر 10 أوامر، الأحدث أولاً بدون تكرار، وتنحفظ", () => {
    let list: string[] = [];
    for (let i = 0; i < 12; i++) list = pushRecent(list, `أمر ${i}`);
    list = pushRecent(list, "أمر 5");
    expect(list).toHaveLength(10);
    expect(list[0]).toBe("أمر 5");
    expect(list.filter((x) => x === "أمر 5")).toHaveLength(1);
    const store = new Map<string, string>();
    saveRecent(list, { setItem: (k, v) => void store.set(k, v) });
    expect(loadRecent({ getItem: (k) => store.get(k) ?? null })).toEqual(list);
    expect(loadRecent({ getItem: () => "garbage{" })).toEqual([]);
  });

  it("نوع النتيجة يغطي الحالات: غير مسجّل والمهلة", () => {
    const e: CommandBarEvent[] = [
      { type: "command-bar", reqId: "r", state: "not-signed-in", error: "x" },
      { type: "command-bar", reqId: "r", state: "timeout", error: "y" },
    ];
    expect(e.map((x) => x.state)).toEqual(["not-signed-in", "timeout"]);
  });
});
