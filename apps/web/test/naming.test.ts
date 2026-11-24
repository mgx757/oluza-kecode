import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ENGINES, engineToolName } from "@seework/shared";
import { EngineCards } from "../src/EngineUi";
import { terminalOnlyMessage } from "../src/commands";

const root = fileURLToPath(new URL("../../..", import.meta.url));

/** كل ملفات ts/tsx تحت المجلد */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? sources(p) : /\.tsx?$/.test(n) ? [p] : [];
  });
}

/** يشيل التعليقات (/* *\/ و//) حتى يبقى النص اللي ممكن يشوفه المستخدم */
const stripComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

// الاستثناء الوحيد: رسائل تسجيل الدخول في أداة Claude Code نفسها، واسم الأداة (toolLabel) اللي تبني عليه رسائل التثبيت وتسجيل الدخول
const ALLOWED = /تسجيل دخول «?Claude Code|toolLabel: "Claude Code"/g;

describe("اسم المحرّك في الواجهة: Claude", () => {
  it("ما يبقى «Claude Code» في أي نص للمستخدم (الواجهة والخادم والمشترك) إلا رسائل تسجيل الدخول في الأداة", () => {
    const dirs = ["apps/web/src", "apps/server/src", "packages/shared/src"].map((d) => path.join(root, d));
    const hits: string[] = [];
    for (const file of dirs.flatMap(sources)) {
      const text = stripComments(readFileSync(file, "utf8")).replace(ALLOWED, "");
      text.split("\n").forEach((line, i) => {
        if (line.includes("Claude Code")) hits.push(`${path.relative(root, file)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(hits).toEqual([]);
  }, 60_000); // يقرأ كل ملفات المصدر؛ تحت الحمل (تشغيل الحزم بالتوازي) يتجاوز الـ5 ثواني الافتراضية

  it("قائمة المحرّكات وبطاقاتها تقول Claude، والمعرّف الداخلي ما تغيّر", () => {
    const claude = ENGINES.find((e) => e.id === "claude-code");
    expect(claude?.label).toBe("Claude");
    const html = renderToStaticMarkup(createElement(EngineCards, { engines: { statuses: [{ engine: "claude-code", state: "ready" }], checkedAt: 0 } }));
    expect(html).toContain("<strong>Claude</strong>");
    expect(html).not.toContain("Claude Code");
  });

  it("رسائل التثبيت وتسجيل الدخول وطرفية الأداة تحتفظ باسم Claude Code", () => {
    expect(engineToolName("claude-code")).toBe("Claude Code");
    expect(engineToolName("codex")).toBe("Codex");
    expect(terminalOnlyMessage(engineToolName("claude-code"))).toBe("هذا الأمر يحتاج طرفية Claude Code نفسها.");
  });
});
