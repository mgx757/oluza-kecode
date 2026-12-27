import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { emptyUsage, type ChangedFile, type ServerEvent, type SessionInfo } from "@seework/shared";
import { closedCopyNote, unusableReason } from "../src/sessionUi";
import { groupProjects } from "../src/sidebarModel";
import { DELETE_UNCONFIRMED_MESSAGE, emptyState, reducer, settleDeletes } from "../src/useServer";
import { DeleteSessionDialog } from "../src/Workspace";

const session = (id: string, originalDir: string, extra: Partial<SessionInfo> = {}): SessionInfo => ({
  id,
  cwd: `C:\data\wt\${id}`,
  workspace: { mode: "worktree", originalDir, git: true, worktreePath: `C:\data\wt\${id}`, branch: `seework/${id}`, baseBranch: "main", state: "active" },
  engine: "claude-code",
  status: "idle",
  usage: emptyUsage(),
  createdAt: 1,
  lastActivity: 2,
  ...extra,
});

const file = (path: string, status: ChangedFile["status"] = "modified"): ChangedFile => ({ path, status, before: "", after: "" });

const render = (props: Partial<Parameters<typeof DeleteSessionDialog>[0]> & { session: SessionInfo }) =>
  renderToStaticMarkup(createElement(DeleteSessionDialog, { title: "إصلاح الدخول", loading: false, onDelete: () => {}, onMerge: () => {}, onClose: () => {}, ...props }));

describe("نافذة حذف الجلسة", () => {
  it("فيه ملفات ما اندمجت: العدد والقائمة وثلاثة أزرار (حفظ ودمج أولًا، احذف نهائيًا، إلغاء)", () => {
    const html = render({ session: session("a", "D:\p"), files: [file("src/a.ts"), file("b.txt", "added")] });
    expect(html).toContain("فيه 2 ملفات ما اندمجت، بتضيع لو حذفت");
    expect(html).toContain("src/a.ts");
    expect(html).toContain("b.txt");
    expect(html).toContain("احذف نهائيًا");
    expect(html).toContain("حفظ ودمج أولًا");
    expect(html).toContain("إلغاء");
    expect(html).toContain("danger-solid");
  });

  it("ملف واحد: صيغة المفرد", () => {
    expect(render({ session: session("a", "D:\p"), files: [file("x.ts")] })).toContain("فيه 1 ملف ما اندمج، بتضيع لو حذفت");
  });

  it("عدد الخادم هو المرجع لو اختلف عن قائمتنا", () => {
    expect(render({ session: session("a", "D:\p"), files: [file("x.ts")], count: 4 })).toContain("فيه 4 ملفات ما اندمجت");
  });

  it("نسخة مستقلة بدون تعديلات: «تحذف هذي الجلسة؟» مع حذف وإلغاء فقط", () => {
    const html = render({ session: session("a", "D:\p"), files: [] });
    expect(html).toContain("تحذف هذي الجلسة");
    expect(html).not.toContain("حفظ ودمج أولًا");
    expect(html).not.toContain("احذف نهائيًا");
    expect(html).toMatch(/>حذف</);
    expect(html).toContain("إلغاء");
  });

  it("جلسة بدون نسخة: نفس التأكيد البسيط", () => {
    const html = render({ session: session("a", "D:\p", { workspace: { mode: "direct", originalDir: "D:\p", git: false } }) });
    expect(html).toContain("تحذف هذي الجلسة");
    expect(html).not.toContain("حفظ ودمج أولًا");
  });

  it("لسا نفحص تعديلات النسخة: زر الحذف معطّل حتى نعرف وش بيضيع", () => {
    const html = render({ session: session("a", "D:\p"), loading: true });
    expect(html).toContain("جاري فحص التعديلات");
    expect(html).toMatch(/<button[^>]*class="btn danger-solid"[^>]*disabled=""/);
  });
});

describe("بعد حذف الجلسة", () => {
  const apply = (state: ReturnType<typeof emptyState>, event: ServerEvent) => reducer(state, { type: "event", event });

  it("الجلسة تنشال مع سجلها، والمشروع يختفي لما تخلص جلساته", () => {
    let state = emptyState();
    for (const s of [session("a", "D:/zarx"), session("b", "D:/zarx"), session("c", "D:/site")]) state = apply(state, { type: "session", session: s });
    expect(groupProjects(Object.values(state.sessions)).map((p) => p.name).sort()).toEqual(["site", "zarx"]);

    state = apply(state, { type: "session-deleted", sessionId: "a" });
    expect(state.sessions.a).toBeUndefined();
    expect(groupProjects(Object.values(state.sessions)).map((p) => p.name).sort()).toEqual(["site", "zarx"]);

    state = apply(state, { type: "session-deleted", sessionId: "b" });
    expect(groupProjects(Object.values(state.sessions)).map((p) => p.name)).toEqual(["site"]);
  });
});

describe("سبب تعطّل الجلسة", () => {
  it("اندمجت: تقبل رسائل ومعها توضيح؛ حالة قديمة ثانية (discarded): انتهت نسختها بدون ذكر الدمج؛ النشطة: ما فيه سبب", () => {
    const ws = (state: string) => session("a", "D:\\p", { workspace: { ...session("a", "D:\\p").workspace, state: state as "active" } });
    expect(unusableReason(ws("merged"))).toBeNull();
    expect(closedCopyNote(ws("merged"))).toContain("أرسل رسالة");
    expect(closedCopyNote(ws("active"))).toBeNull();
    const gone = unusableReason(ws("discarded"))!;
    expect(gone).toContain("انتهت نسخة هذه الجلسة");
    expect(gone).not.toContain("دُمجت");
    expect(unusableReason(ws("active"))).toBeNull();
  });
});

describe("حذف الجلسة مع انقطاع الاتصال", () => {
  it("settleDeletes: اللي غابت عن الخادم انحذفت، واللي رجعت باقية", () => {
    expect(settleDeletes({ a: true, b: true }, ["b", "c"])).toEqual({ deleted: ["a"], kept: ["b"] });
    expect(settleDeletes({}, ["a"])).toEqual({ deleted: [], kept: [] });
  });

  it("الجلسة اللي انحذفت فعلاً قبل الانقطاع تختفي بعد sync بدون علامة «ضاعت»، والباقية ترجع عادي", () => {
    let state = emptyState();
    for (const id of ["a", "b"]) state = reducer(state, { type: "event", event: { type: "session", session: session(id, "D:\\p") } });
    // نفس ترتيب useServer: sync ثم forget للي انحذفت
    const sync: ServerEvent = { type: "sync", sessionIds: ["b"] };
    const { deleted } = settleDeletes({ a: true, b: true }, sync.sessionIds);
    state = reducer(state, { type: "event", event: sync });
    for (const sessionId of deleted) state = reducer(state, { type: "forget", sessionId });
    expect(Object.keys(state.sessions)).toEqual(["b"]);
    expect(state.lost.a).toBeUndefined();
    expect(state.lost.b).toBeUndefined();
  });

  it("رسالة واضحة إن الحذف ما تأكد", () => {
    expect(DELETE_UNCONFIRMED_MESSAGE).toContain("قبل ما يأكّد الخادم");
  });
});
