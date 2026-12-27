import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FolderInfo } from "@seework/shared";
import { ProjectSecrets } from "../src/ProjectSecrets";

const html = (secrets: FolderInfo["secrets"]) =>
  renderToStaticMarkup(createElement(ProjectSecrets, { dir: "D:\\work\\shop", info: { path: "D:\\work\\shop", git: false, ...(secrets ? { secrets } : {}) } as FolderInfo, connected: true, send: () => true }));

describe("أسرار المشروع", () => {
  it("كل سر باسمه وخيار الوكيل، والقيمة حقل مخفي", () => {
    const out = html({ list: [{ name: "DATABASE_URL", agent: false }, { name: "STRIPE_KEY", agent: true }] });
    expect(out).toContain("DATABASE_URL");
    expect(out).toContain("حذف STRIPE_KEY");
    expect(out.match(/checked=""/g)).toHaveLength(1);
    expect(out).toContain('type="password"');
  });
  it("سبب الرفض يظهر", () => {
    expect(html({ list: [], error: "السر غير موجود." })).toContain("السر غير موجود.");
  });
});
