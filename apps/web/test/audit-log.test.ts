import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuditEntry } from "@seework/shared";
import { AuditLog } from "../src/seework/AuditLog";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const now = 1_800_000_000_000;
const entry = (extra: Partial<AuditEntry> = {}): AuditEntry => ({ at: now - 120_000, engine: "codex", tool: "Bash", what: "npm test", why: "partial", sessionId: "s", dir: "D:\\work\\shop", ...extra });
const html = (entries: AuditEntry[] | null, o: { total?: number; query?: string; open?: boolean } = {}) =>
  renderToStaticMarkup(createElement(AuditLog, {
    log: entries && { type: "audit-log", entries, total: o.total ?? entries.length, query: o.query ?? "" },
    connected: true, onLoad: () => {}, now, startOpen: o.open ?? true,
  }));

describe("سجل السماح التلقائي", () => {
  it("مقفول من البداية، ومفتوح يعرض الأمر والمشروع والسبب والمحرّك", () => {
    stubLang("en");
    expect(html([entry()], { open: false })).not.toContain("npm test");
    const page = html([entry(), entry({ why: "full", sub: true, what: "rm x" }), entry({ why: "address" }), entry({ why: "check" })]);
    for (const t of ["npm test", "shop", "Codex", "sub-agent", "Partial access", "Full access", "Address you approved", "Set up in checks"]) expect(page).toContain(t);
    expect(page).not.toContain("Show more");
  });

  it("الأحرف المخفية تنكشف، والنص ما ينعرض كـ HTML", () => {
    stubLang("en");
    const page = html([entry({ what: "echo \u202Eevil <b>x</b>" })]);
    expect(page).not.toContain("\u202E");
    expect(page).not.toContain("<b>x</b>");
  });

  it("فاضي، وبدون نتائج للبحث، واعرض أكثر", () => {
    stubLang("en");
    expect(html([])).toContain("Nothing has been allowed automatically yet.");
    expect(html([], { query: "zzz" })).toContain("Nothing matches your search.");
    expect(html([entry()], { total: 250 })).toContain("Show more (1 of 250)");
    stubLang("ar");
    expect(html([entry()])).toContain("وصول جزئي");
  });
});
