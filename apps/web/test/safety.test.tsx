import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SafetyFinding, SafetyState } from "@seework/shared";
import { SafetyView } from "../src/seework/SafetyView";

const pkg: SafetyFinding = { id: "p", type: "package", level: "critical", ecosystem: "PyPI", name: "django", version: "3.2.0", path: "requirements.txt", title: "SQL injection", url: "https://osv.dev/vulnerability/GHSA-a", count: 2, vulns: ["GHSA-a", "GHSA-b"], fixed: "3.2.10" };
const old: SafetyFinding = { id: "s", type: "secret", level: "high", kind: "key", label: "GitHub", hint: "ghp_a1…", path: "a.ts", commit: "0123456789ab" };
const code: SafetyFinding = { id: "c", type: "code", level: "medium", kind: "html", path: "src/a.js", line: 3, code: "el.innerHTML = <b>" };
const page = (findings: SafetyFinding[] | null, over: Partial<SafetyState> = {}, extra = {}) =>
  renderToStaticMarkup(<SafetyView sessionId="s" engine="codex" connected send={vi.fn()} info={{ dir: "C:\\p", state: { running: false, osv: true, ...(findings ? { report: { at: Date.now(), findings, files: 10, packages: 4, gaps: [] } } : {}), ...over }, ...extra }} />);

describe("صفحة الأمان", () => {
  it("قبل أول فحص وأثناءه وبعد فحص نظيف", () => {
    expect(page(null)).toContain("افحص المشروع");
    expect(page(null, { running: true })).toContain("جارٍ الفحص");
    const clean = page([]);
    expect(clean).toContain("لم يجد الفحص شيئاً");
    expect(clean).toContain("لا يثبت أن المشروع خالٍ");
  });

  it("كل نوع بمكانه ونصيحته، والسر القديم ما له زر إصلاح", () => {
    const html = page([pkg, old, code]);
    expect(html).toContain("django@3.2.0");
    expect(html).toContain("3.2.10");
    expect(html).toContain('href="https://osv.dev/vulnerability/GHSA-a"');
    expect(html).toContain("src/a.js:3");
    expect(html).toContain("el.innerHTML = &lt;b&gt;");
    expect(html).toContain("0123456");
    expect(html.match(/أصلحها/g)).toHaveLength(2);
  });

  it("المتجاهَلة بسببها لحالها، والنقص والخطأ يبانون", () => {
    const html = page([{ ...code, ignored: { reason: "قيمة ثابتة", at: 1 } }], { osv: false }, { error: "تعذّر فحص المشروع." });
    expect(html).toContain("المتجاهلة");
    expect(html).toContain("قيمة ثابتة");
    expect(html).not.toContain("أصلحها");
    expect(html).toContain("تعذّر فحص المشروع.");
    expect(page([], { report: { at: 1, findings: [], files: 1, packages: 0, gaps: ["osv-off", "history"] } })).toContain("فحصها عبر OSV متوقف");
  });
});
