import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import { L } from "../src/seework/strings";

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const ARABIC = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/;

/**
 * المكوّنات المشتركة (البطاقات، الإعدادات، الحوارات) نصوصها أزواج tx("عربي", "English").
 * هذي تعريفات فيها عربي ومعه ترجمته بجنبه؛ أي عربي جديد خارج tx وخارجها يفشل الاختبار.
 */
const BILINGUAL: Record<string, string[]> = {
  "ApprovalModeUi.tsx": ["SW_MODE_NAMES"],
  "Chat.tsx": ["STATE_TEXT", "AUTO_TEXT", "QUESTION_STATE_TEXT"],
  "Checks.tsx": ["failurePrompt"], // يطابق رسالة الخادم، مو نص معروض
  "CommandDialogs.tsx": ["EnginePlanSection"], // يطابق بداية رسالة الخادم
  "commands.ts": ["SOURCE_NAMES", "skillLabels", "normalizeSearch"],
  "cost.ts": ["COST_UNAVAILABLE", "COST_SUBSCRIPTION"],
  "devConnection.ts": ["installDevConnectionTools"], // أدوات التطوير في الكونسول
  "EffortSelector.tsx": ["LABELS"],
  "EngineModelPicker.tsx": ["barModel"], // يطابق اسم النموذج باللغتين، مو نص معروض
  "EngineErrorMessage.tsx": ["messages", "SETUP_KINDS", "SIGN_IN_KINDS"],
  "engineSetupStore.ts": ["IN_APP_LOGIN"],
  "EngineUi.tsx": ["SETUP_BUTTON", "STATE_LABELS"],
  "ErrorBoundary.tsx": ["componentDidCatch"], // console
  "MergeReview.tsx": ["WHY"],
  "models.ts": ["DEFAULT_ONLY_MODELS"],
  "outbox.ts": ["STALE_MESSAGE", "LOST_UNCONFIRMED_MESSAGE", "SESSION_GONE_MESSAGE"],
  "promptAck.ts": ["OFFLINE_MESSAGE", "NOT_SENT_MESSAGE", "LOST_BEFORE_ACK_MESSAGE", "ACK_TIMEOUT_MESSAGE"],
  "RemoteAccess.tsx": ["PROBLEM_HELP"],
  "RemotePair.tsx": ["FAIL_TEXT", "failText"],
  "Settings.tsx": ["KEY_TEST_LABEL", "SCRUB_NOTE", "SettingsDialog"],
  "sidebarModel.ts": ["BUCKET_LABELS"],
  "Tasks.tsx": ["STATUS_LABEL"],
  "titles.ts": ["NEW_CHAT_TITLE"],
  "TrustDialog.tsx": ["MCP_STATE_LABEL", "HOOK_WHEN", "TrustDialog"],
  "CodeList.tsx": ["KIND"],
  "updateModel.ts": ["checkedAtText"],
  "useServer.ts": ["LOST_MESSAGE", "DELETE_UNCONFIRMED_MESSAGE", "event"],
  "Workspace.tsx": ["STATUS_LETTERS", "STATUS_NAMES", "SHELL_NOTE"],
};
/** الكتالوج نفسه، وصفحة معاينة التصميم (وضع التطوير بس) */
const SKIP = new Set(["seework/strings.ts", "DesignPreview.tsx"]);

const files = readdirSync(src, { recursive: true, encoding: "utf8" }).map((f) => f.replaceAll("\\", "/")).filter((f) => /\.tsx?$/.test(f) && !SKIP.has(f));

/** النصوص العربية (مو التعليقات) خارج tx/composerText/pick، مع أسماء التعريفات اللي تحويها */
function bareArabic(file: string): Array<{ at: string; names: string[] }> {
  const sf = ts.createSourceFile(file, readFileSync(path.join(src, file), "utf8"), ts.ScriptTarget.Latest, true);
  const out: Array<{ at: string; names: string[] }> = [];
  const visit = (n: ts.Node, names: string[]) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && ["tx", "tx2", "composerText", "pick"].includes(n.expression.text)) return;
    const named = (ts.isVariableDeclaration(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name ? [...names, n.name.getText()] : names;
    const text = ts.isStringLiteralLike(n) || ts.isJsxText(n) || ts.isRegularExpressionLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddleOrTemplateTail(n) ? n.text : "";
    if (ARABIC.test(text)) out.push({ at: `${file}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1} ${text.trim()}`, names: named });
    ts.forEachChild(n, (c) => visit(c, named));
  };
  visit(sf, []);
  return out;
}

describe("SeeWork: نصوص الواجهة من الكتالوج", () => {
  it("ما فيه عربي في ملفات seework خارج strings.ts", () => {
    expect(files.filter((f) => f.startsWith("seework/")).flatMap(bareArabic).map((x) => x.at)).toEqual([]);
  }, 60_000);

  it("المكوّنات المشتركة: العربي داخل tx أو في تعريف معه ترجمته", () => {
    const stray = files.filter((f) => !f.startsWith("seework/")).flatMap((f) => bareArabic(f).filter((x) => !x.names.some((n) => BILINGUAL[f]?.includes(n))));
    expect(stray.map((x) => x.at)).toEqual([]);
  }, 60_000);
});

describe("SeeWork: الكتالوج بالإنجليزي", () => {
  afterEach(() => {
    delete (globalThis as { document?: unknown }).document;
  });
  const asEnglish = () => ((globalThis as { document?: unknown }).document = { documentElement: { lang: "en" } });

  it("اللغة تنحسب وقت القراءة، وما يبقى عربي في النصوص الإنجليزية", () => {
    expect(L.overview).toBe("نظرة عامة");
    asEnglish();
    expect(L.overview).toBe("Overview");
    const entries = L as unknown as Record<string, unknown>;
    const stray = Object.keys(entries).filter((key) => {
      if (key === "arabicOption") return false; // اسم اللغة بلغتها
      const value = entries[key];
      // الدوال: نجرّب بأرقام ونصوص إنجليزية
      const samples = typeof value === "function" ? [1, 3].map((n) => String((value as (...a: unknown[]) => unknown)(n, "x", "y"))) : [String(value)];
      return samples.some((s) => ARABIC.test(s));
    });
    expect(stray).toEqual([]);
  });

  it("المفرد والجمع", () => {
    asEnglish();
    expect([L.chatCount(1), L.chatCount(3)]).toEqual(["1 chat", "3 chats"]);
  });
});
