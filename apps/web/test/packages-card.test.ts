import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { emptyUsage, type InstallInfo, type SessionInfo } from "@kecode/shared";
import { PackagesCard, showPackagesCard } from "../src/PackagesCard";

const session = (install?: InstallInfo, dismissed = false): SessionInfo =>
  ({ id: "a", cwd: "D:/wt/p", workspace: { mode: "worktree", originalDir: "D:/p", git: true, ...(dismissed ? { packagesDismissed: true } : {}) }, engine: "codex", status: "idle", usage: emptyUsage(), createdAt: 1, ...(install ? { install } : {}) }) as unknown as SessionInfo;
const base: InstallInfo = { manager: "npm", command: "npm ci", dir: "." };
const html = (s: SessionInfo, disabled: string | null = null) => renderToStaticMarkup(createElement(PackagesCard, { session: s, disabled, send: () => {} }));

describe("بطاقة حزم نسخة الجلسة", () => {
  it("تطلع لو الحزم ناقصة أو تتثبّت، وتختفي لو موجودة أو مربوطة أو تجاهلها المستخدم", () => {
    expect(showPackagesCard(session())).toBe(false);
    expect(showPackagesCard(session(base))).toBe(false);
    expect(showPackagesCard(session({ ...base, linked: true }))).toBe(false);
    expect(showPackagesCard(session({ ...base, missing: true }))).toBe(true);
    expect(showPackagesCard(session({ ...base, missing: true }, true))).toBe(false);
    expect(showPackagesCard(session({ ...base, running: true }, true))).toBe(true);
  });

  it("زر الربط وملاحظة إصدار Node يطلعون لما ينفع الربط بس، والأمر ظاهر قبل التثبيت", () => {
    const can = html(session({ ...base, missing: true, linkable: true }));
    expect(can).toContain("اربط من المشروع الأصلي");
    expect(can).toContain("نفس إصدار Node");
    expect(can).toContain("npm ci");
    const cannot = html(session({ ...base, missing: true }));
    expect(cannot).not.toContain("اربط من المشروع الأصلي");
    expect(cannot).toContain("ثبّت في النسخة");
    expect(cannot).toContain("تذكّر اختياري لهذا المشروع");
  });

  it("الأصل ناقصه الحزم: زر التثبيت فيه هو الأساسي، وأمره هو الظاهر", () => {
    const share = html(session({ ...base, missing: true, shareCommand: "npm install --no-save" }));
    expect(share).toMatch(/primary"[^>]*>ثبّت مرة في مشروعك واربط/);
    expect(share).toContain("npm install --no-save");
    expect(share).not.toMatch(/primary"[^>]*>ثبّت في النسخة/);
  });

  it("وقت التثبيت: زر إيقاف بس. والجلسة المقطوعة تقفل الأزرار", () => {
    const running = html(session({ ...base, running: true }));
    expect(running).toContain("إيقاف");
    expect(running).not.toContain("تجاهل");
    expect(html(session({ ...base, missing: true, linkable: true }), "منقطعة").match(/disabled=""/g)).toHaveLength(3);
  });
});
