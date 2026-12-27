import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EngineAlert } from "../src/EngineAlert";
import { engineNotices } from "../src/seework/Shell";

describe("تنبيه المحرّك", () => {
  it("انسجّل خروجه: شريط فوق الصندوق بزر الحل، وإشعار في الجرس", () => {
    const html = renderToStaticMarkup(createElement(EngineAlert, { status: { engine: "codex", state: "needs-login", signedOut: true } }));
    expect(html).toContain("انسجّل خروج Codex");
    expect(html).toContain("تسجيل الدخول");
    expect(engineNotices([{ engine: "codex", state: "needs-login", signedOut: true }])).toMatchObject([{ engine: "codex", tone: "warning" }]);
  });

  it("محرّك ما انربط من الأصل أو جاهز: بدون إزعاج", () => {
    expect(renderToStaticMarkup(createElement(EngineAlert, { status: { engine: "codex", state: "needs-login" } }))).toBe("");
    expect(engineNotices([{ engine: "codex", state: "ready" }, { engine: "gemini", state: "needs-login" }])).toEqual([]);
  });

  it("حد الاستهلاك: إشعار بس، ومشكلة جديدة لها معرّف جديد", () => {
    const at = (n: number) => engineNotices([{ engine: "codex", state: "ready", issue: { kind: "quota_limit", at: n } }])[0];
    expect(at(1).title).toContain("حد الاستهلاك");
    expect(at(1).id).not.toBe(at(2).id);
  });
});
