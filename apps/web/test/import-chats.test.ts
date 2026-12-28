import { describe, expect, it } from "vitest";
import type { ImportableChat, ServerEvent } from "@seework/shared";
import { canImport, importGroups } from "../src/seework/ImportChats";
import { importStore } from "../src/seework/importStore";

const chat = (id: string, cwd: string, over: Partial<ImportableChat> = {}): ImportableChat => ({ engine: "codex", id, title: `t${id}`, cwd, folder: true, at: 1, bytes: 1, ...over });

describe("نافذة استيراد المحادثات", () => {
  it("تتجمّع حسب المجلد مهما اختلفت كتابته، والبحث بالعنوان أو المجلد", () => {
    const list = [chat("1", "D:\\a\\shop"), chat("2", "d:/a/shop/"), chat("3", "D:\\a\\blog", { title: "Dark mode" })];
    expect(importGroups(list, "").map((g) => g.chats.map((c) => c.id))).toEqual([["1", "2"], ["3"]]);
    expect(importGroups(list, "dark").map((g) => g.chats.map((c) => c.id))).toEqual([["3"]]);
    expect(importGroups(list, "SHOP")).toHaveLength(1);
  });

  it("الموجودة ما تنختار، واللي بدون مجلد تنختار", () => {
    expect(canImport(chat("1", "x", { imported: true }))).toBe(false);
    expect(canImport(chat("1", "x", { folder: false }))).toBe(true);
  });

  it("رد الاستيراد ما يمسح القائمة المعروضة", () => {
    const send = (e: Omit<Extract<ServerEvent, { type: "import-chats" }>, "type">) => importStore.handle({ type: "import-chats", ...e });
    send({ chats: [chat("1", "x")] });
    send({ done: [], failed: 1, error: "x" });
    expect(importStore.get()).toMatchObject({ failed: 1, chats: [{ id: "1" }] });
    importStore.clear();
    expect(importStore.get()).toBeNull();
  });
});
