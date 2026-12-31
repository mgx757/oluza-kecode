import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { emptyUsage, type InstallInfo, type SessionInfo } from "@seework/shared";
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

  it("«استدعاء» يطلع لما ينفع الربط بس، ونوع الحزم في العنوان، والأمر على الزر قبل التثبيت", () => {
    const can = html(session({ ...base, missing: true, linkable: true }));
    expect(can).toMatch(/primary"[^>]*>استدعاء/);
    expect(can).toMatch(/packages-kind">npm</);
    expect(can).toContain("إصدار Node نفسه");
    expect(can).toContain("npm ci");
    const cannot = html(session({ ...base, missing: true }));
    expect(cannot).not.toContain("استدعاء");
    expect(cannot).toMatch(/primary"[^>]*>تثبيت/);
  });

  it("الأصل ناقصه الحزم: «استدعاء» يثبّت فيه مرة ويربط، وأمر كل زر عليه", () => {
    const share = html(session({ ...base, missing: true, shareCommand: "npm install --no-save" }));
    expect(share).toMatch(/primary"[^>]*title="[^"]*npm install --no-save"[^>]*>استدعاء/);
    expect(share).toMatch(/title="[^"]*npm ci"[^>]*>تثبيت/);
    expect(share).not.toMatch(/primary"[^>]*>تثبيت/);
  });

  it("وقت التثبيت: زر إيقاف بس. والجلسة المقطوعة تقفل الأزرار", () => {
    const running = html(session({ ...base, running: true }));
    expect(running).toContain("إيقاف");
    expect(running).not.toContain("تجاهل");
    expect(html(session({ ...base, missing: true, linkable: true }), "منقطعة").match(/disabled=""/g)).toHaveLength(3);
  });
});
