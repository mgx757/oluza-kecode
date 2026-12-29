import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MemoryEntry } from "@seework/shared";
import { buildMenu } from "../src/commands";
import { groupMemory, MemoryDialog } from "../src/MemoryDialog";
import { MemoryProposalCard } from "../src/MemoryProposal";
import { summaryStore } from "../src/summaryStore";

const at = Date.UTC(2026, 11, 4, 12);
const entries: MemoryEntry[] = [
  { id: "1", kind: "summary", text: "Session claude-code\nGoal: أضف زر الخروج", at, sessionId: "s1" },
  { id: "2", kind: "decision", text: "SQLite بدل Postgres", at: at - 1000 },
  { id: "3", kind: "decision", text: "نستخدم pnpm فقط", at },
  { id: "4", kind: "note", text: "الخادم على 7421", at },
];

const render = (props: Partial<Parameters<typeof MemoryDialog>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(MemoryDialog, {
      sessionId: "s1",
      scratch: false,
      memory: { dir: "D:/proj", entries, at },
      connected: true,
      send: () => true,
      onClose: () => {},
      ...props,
    }),
  );

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });

afterEach(() => vi.unstubAllGlobals());

describe("نافذة ذاكرة المشروع", () => {
  it("groupMemory: القرارات أولاً والملخصات آخراً، الأحدث أولاً، والبحث يفلتر", () => {
    expect(groupMemory(entries).map((g) => [g.kind, g.items.map((e) => e.id)])).toEqual([
      ["decision", ["3", "2"]],
      ["note", ["4"]],
      ["summary", ["1"]],
    ]);
    expect(groupMemory(entries, "pnpm").map((g) => g.items.map((e) => e.id))).toEqual([["3"]]);
    expect(groupMemory(entries, "zzz")).toEqual([]);
  });

  it("تعرض الأقسام والمدخلات وأزرار التعديل والحذف وملخص الجلسة، بالعربي وبالإنجليزي", () => {
    stubLang("ar");
    const ar = render();
    for (const t of ["ذاكرة المشروع", "القرارات", "ملاحظات", "ملخصات الجلسات", "نستخدم pnpm فقط", "هذي الجلسة", "احفظ ملخص الجلسة", "أضف", "D:/proj"]) expect(ar).toContain(t);
    stubLang("en");
    const en = render();
    for (const t of ["Project memory", "Decisions", "Notes", "Session summaries", "this session", "Save session summary", "Add", "Search memory"]) expect(en).toContain(t);
  });

  it("«تذكّر هذا» يعبّي النص، والذاكرة الفاضية والتحميل والخطأ لها رسائل، والانقطاع يعطّل الأزرار", () => {
    stubLang("en");
    expect(render({ draft: "Use the v2 API" })).toContain(">Use the v2 API</textarea>");
    expect(render({ memory: undefined })).toContain("Loading…");
    expect(render({ memory: { dir: null, entries: [], at } })).toContain("Memory is empty.");
    expect(render({ scratch: true, memory: { dir: null, entries: [], at } })).toContain("Belongs to this chat only");
    expect(render({ memory: { dir: null, entries, error: "The text is empty.", at } })).toContain('role="alert">The text is empty.');
    const offline = render({ connected: false });
    expect(offline).toMatch(/<button type="button" class="btn small" disabled=""/);
  });

  it("تبويب «عنك»: مدخلات الذاكرة العامة بس، بدون ملخصات ولا مجلد", () => {
    stubLang("ar");
    const general = { dir: null, entries: [{ id: "g", kind: "convention" as const, text: "جاوبني باختصار", at }], at };
    const user = render({ general, about: "user" });
    for (const t of ["الذاكرة العامة", "جاوبني باختصار", "كل مشاريعك"]) expect(user).toContain(t);
    for (const t of ["نستخدم pnpm فقط", "احفظ ملخص الجلسة", "D:/proj"]) expect(user).not.toContain(t);
    expect(render({ general })).not.toContain("جاوبني باختصار");
    expect(render({ about: "user", general: { dir: null, entries: [], at } })).toContain("كل وكيل يعرفه عنك");
  });

  it("بطاقة الاقتراح: وين بينحفظ، والتعديل قبل وبعد، والحذف زره واضح", () => {
    stubLang("ar");
    const card = (over: object) => renderToStaticMarkup(createElement(MemoryProposalCard, { sessionId: "s1", send: () => true, item: { kind: "memory-proposal", key: "k", id: "p", memoryKind: "note", text: "جديد", state: "pending", ...over } }));
    expect(card({ general: true })).toContain("كل محادثاتك");
    expect(card({})).toContain("هذا المشروع");
    expect(card({ action: "edit", before: "قديم" })).toMatch(/<del><bdi>قديم[\s\S]*جديد[\s\S]*احفظ التعديل/);
    expect(card({ action: "delete", before: "جديد" })).toMatch(/<del><bdi>جديد[\s\S]*احذفها/);
    expect(card({ action: "delete", state: "accepted" })).toContain("انحذفت");
  });

  it("ملخص الوكيل: الزر وحالته وسبب الفشل، وعلامة على المدخل", () => {
    stubLang("ar");
    expect(render()).toContain("خلّ الوكيل يكتب الملخص");
    summaryStore.handle({ type: "summary-run", sessionId: "s1", running: true });
    expect(render()).toMatch(/disabled=""[^>]*>الوكيل يكتب الملخص…/);
    summaryStore.handle({ type: "summary-run", sessionId: "s1", running: false, error: "انلغى الملخص." });
    expect(render()).toContain("انلغى الملخص.");
    expect(render({ about: "user" })).not.toContain("خلّ الوكيل يكتب الملخص");
    expect(render({ memory: { dir: null, at, entries: [{ ...entries[0]!, agent: { text: "x", messages: 1 } }] } })).toContain("كتبه الوكيل");
  });

  it("/memory في قائمة الأوامر بوصف حسب اللغة", () => {
    stubLang("ar");
    expect(buildMenu([]).find((c) => c.name === "memory")?.description).toContain("ذاكرة المشروع والذاكرة العامة");
    stubLang("en");
    const menu = buildMenu([]);
    expect(menu.find((c) => c.name === "memory")).toMatchObject({ description: "Project and general memory: decisions, conventions and notes", aliases: ["remember"] });
    expect(menu.find((c) => c.name === "clear")?.description).toMatch(/^New session/);
  });
});
