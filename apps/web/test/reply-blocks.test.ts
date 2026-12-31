import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fileType, type ModelChoice } from "@seework/shared";
import { agentDefaults, saveAgentDefaults, startEffort } from "../src/agentDefaults";
import { defaultApprovalMode } from "../src/approvalMode";
import { editedBlock, saveBlockEdit } from "../src/blockEdits";
import { failedPrompts } from "../src/chatLayout";
import { ModelColumn } from "../src/EngineModelPicker";
import { isDraftBlock, leadParts } from "../src/markdownModel";
import { lastModel, rememberModel } from "../src/models";
import type { FeedItem } from "../src/useServer";

const store = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
vi.stubGlobal("document", { documentElement: { lang: "ar", dir: "rtl", dataset: {} } });
beforeEach(() => store.clear());

describe("نصوص الرد", () => {
  it("العنوان القصير قبل النقطتين ينفصل عن كلامه، والجملة العادية تبقى", () => {
    const parts = leadParts("وش فيه: صورة ركن القراءة اللي ولّدتها لك قبل شوي");
    expect(parts[0]).toMatchObject({ label: "وش فيه" });
    expect(parts[0]!.text).toContain("صورة ركن القراءة");
    expect(leadParts("هذي جملة عادية بدون عنوان").every((p) => !p.label)).toBe(true);
  });

  it("كتلة draft نص يتعدّل، وكود اللغات يبقى كود", () => {
    expect(isDraftBlock("draft", "نص قصير")).toBe(true);
    expect(isDraftBlock("ts", "const a = 1;")).toBe(false);
  });

  it("تعديل الكتلة ينحفظ، والرجوع للأصل يمسحه", () => {
    expect(editedBlock("أصل")).toBeNull();
    saveBlockEdit("أصل", "معدّل");
    expect(editedBlock("أصل")).toBe("معدّل");
    saveBlockEdit("أصل", null);
    expect(editedBlock("أصل")).toBeNull();
  });
});

describe("تنبيهات المحرّك عند الرسالة", () => {
  const user = { kind: "user", key: "u1", text: "سلام" } as FeedItem;
  it("تنبيه النموذج (الجديد والمحفوظ قديم) يتعلّق بالرسالة، وقبل أي رسالة يبقى سطر", () => {
    const warn = { kind: "notice", key: "n1", text: "تنبيه", warn: true } as FeedItem;
    const old = { kind: "notice", key: "n2", text: "x يحتاج مفتاح، فأُكملت المحادثة بـ y." } as FeedItem;
    const r = failedPrompts([user, warn, old]);
    expect(r.warnings.get("u1")).toEqual(["تنبيه", "x يحتاج مفتاح، فأُكملت المحادثة بـ y."]);
    expect([...r.hidden]).toEqual(expect.arrayContaining(["n1", "n2"]));
    expect(failedPrompts([warn, user]).warnings.size).toBe(0);
  });

  it("النموذج المدفوع عليه علامة في القائمة، وغيره لا", () => {
    const html = (m: ModelChoice) => renderToStaticMarkup(createElement(ModelColumn, { models: [m], current: m.value, onPick: () => {} }));
    expect(html({ value: "fable", label: "Fable", paid: true })).toContain("خارج اشتراكك");
    expect(html({ value: "opus", label: "Opus" })).not.toContain("خارج اشتراكك");
  });
});

describe("إعدادات الوكيل", () => {
  it("تنطبق على المحادثات الجديدة لهذا الوكيل بس، وتغلب آخر نموذج", () => {
    rememberModel("sonnet", "claude-code");
    expect([lastModel("claude-code"), defaultApprovalMode("claude-code"), startEffort("claude-code")]).toEqual(["sonnet", "partial", {}]);
    saveAgentDefaults("claude-code", { model: "opus", effort: "high", mode: "partial" });
    rememberModel("haiku", "claude-code");
    expect([lastModel("claude-code"), defaultApprovalMode("claude-code"), startEffort("claude-code")]).toEqual(["opus", "partial", { effort: "high" }]);
    expect([defaultApprovalMode("codex"), agentDefaults("codex")]).toEqual(["partial", {}]);
  });

  it("قيمة خربانة في التخزين ما تنطبق", () => {
    store.set("seework.agentDefaults", JSON.stringify({ codex: { model: "a b", effort: "huge", mode: "root" } }));
    expect(agentDefaults("codex")).toEqual({});
    store.set("seework.agentDefaults", "[1");
    expect(agentDefaults("codex")).toEqual({});
  });
});

it("أنواع الملفات: PDF ونص وصوت، وHTML نص عادي ما يشتغل، وغير المعروف null", () => {
  expect(fileType("a.pdf")).toMatchObject({ mime: "application/pdf" });
  expect(fileType("a.html")?.mime).toContain("text/plain");
  expect(fileType("a.mp3")?.mime).toMatch(/^audio\//);
  expect(fileType("a.unknownext")).toBeNull();
});
