import { instructionsStore } from "../src/instructionsStore";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MERGE_GUARD, toEnglish, type FolderInfo, type MergeReview } from "@seework/shared";
import { formatBytes, MergeReviewCard, parseGuardDraft, parseLimitsDraft, parsePolicyDraft, ProjectSettingsDialog } from "../src/MergeReview";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const review: MergeReview = {
  fingerprint: "abc123",
  reasons: ["count", "generated", "sensitive", "file-size", "total-size"],
  settings: DEFAULT_MERGE_GUARD,
  counts: { files: 1203, untracked: 1150, bytes: 80 * 1024 * 1024, generated: 1100, sensitive: 2, large: 1 },
  largest: [
    { dir: "assets", files: [{ path: "assets/video.mp4", bytes: 6 * 1024 * 1024 }, { path: "assets/b.png", bytes: 2048 }] },
    { dir: "", files: [{ path: "dump.sql", bytes: 1024 * 1024 }] },
  ],
  suspicious: [
    { path: "node_modules_broken", why: "generated" },
    { path: ".env.local", why: "sensitive" },
    { path: "assets/video.mp4", why: "large" },
  ],
  trackedSensitive: [".env"],
};
const MESSAGE = "توقف الدمج قبل الحفظ للمراجعة: توجد ملفات مشبوهة ستدخل الـ commit. لم يتغيّر شيء في النسخة ولا في المجلد الأصلي.";
const base = { message: MESSAGE, review, onAction: () => {}, onCancel: () => {} };

describe("بطاقة مراجعة الدمج", () => {
  it("تعرض الأعداد وكل سبب، والمشبوهة، وأكبر الملفات مجمّعة حسب المجلد، والأزرار الثلاثة", () => {
    stubLang("ar");
    const html = renderToStaticMarkup(createElement(MergeReviewCard, { ...base, onOpenSettings: () => {} }));
    for (const t of ["الدمج يحتاج إلى مراجعة", "1,203", "1,150 ملفات جديدة غير متتبَّعة (الحد 200)", "1,100 ملفات داخل مجلدات مولّدة", "أكبر من 5MB", "الحجم الكلي 80.0 MB (الحد 50MB)", "node_modules_broken", "مجلد مولّد", "assets/", "video.mp4", "6.0 MB", "(جذر النسخة)", "dump.sql", "استبعد المشبوهة وادمج", "ادمج كما هي", "إلغاء", "الإعدادات", "لا نلمس ملف .gitignore"]) expect(html).toContain(t);
    expect(html).toContain(MESSAGE);
  });

  it("الحساسة المتتبَّعة في قسم مستقل يوضّح إن «استبعد» ما يشملها وإن الحل إزالتها من التتبع", () => {
    stubLang("ar");
    const html = renderToStaticMarkup(createElement(MergeReviewCard, base));
    expect(html).toMatch(/class="merge-review-block tracked"[\s\S]*\.env[\s\S]*«استبعد» لا يشمل هذه[\s\S]*git rm --cached/);
    stubLang("en");
    const en = renderToStaticMarkup(createElement(MergeReviewCard, base));
    expect(en).toContain("“Exclude” doesn&#x27;t cover these");
    // رسالة الخادم تنعرض بلغة الواجهة
    expect(en).toContain("The merge stopped before committing for review");
  });

  it("بدون مشبوهة جديدة: زر الاستبعاد معطّل؛ وبدون رسالة الدمج: الأزرار معطّلة مع السبب، والإلغاء شغّال", () => {
    stubLang("en");
    const onlyTracked = { ...review, reasons: ["sensitive" as const], suspicious: [] };
    const html = renderToStaticMarkup(createElement(MergeReviewCard, { ...base, review: onlyTracked }));
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Exclude suspicious and merge/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Merge as is/);
    expect(html).not.toContain("Settings");
    const blocked = renderToStaticMarkup(createElement(MergeReviewCard, { ...base, disabled: "Open “Save and merge” again to continue." }));
    expect(blocked).toContain("Open “Save and merge” again to continue.");
    expect(blocked).toMatch(/<button[^>]*disabled=""[^>]*>Merge as is/);
    expect(blocked).not.toMatch(/<button[^>]*disabled=""[^>]*>Cancel/);
  });

  it("الأزرار ترجع الإجراء مع بصمة القائمة المعروضة", () => {
    stubLang("en");
    const onAction = vi.fn();
    const onCancel = vi.fn();
    const tree = MergeReviewCard({ ...base, onAction, onCancel });
    const buttons: { props: { children: unknown; onClick: () => void } }[] = [];
    const walk = (n: unknown) => {
      if (!n || typeof n !== "object") return;
      if (Array.isArray(n)) return n.forEach(walk);
      const el = n as { type?: unknown; props?: { children?: unknown; onClick?: () => void } };
      if (el.type === "button" && el.props?.onClick) buttons.push(el as never);
      walk(el.props?.children);
    };
    walk(tree);
    const byText = (t: string) => buttons.find((b) => JSON.stringify(b.props.children).includes(t))!;
    byText("Exclude suspicious").props.onClick();
    byText("Merge as is").props.onClick();
    expect(onAction.mock.calls).toEqual([
      ["exclude", "abc123"],
      ["asis", "abc123"],
    ]);
    byText("Cancel").props.onClick();
    expect(onCancel).toHaveBeenCalled();
  });
});

describe("إعدادات المشروع: سقف التكلفة والوقت", () => {
  it("الفاضي بدون حد، والأرقام غير الصالحة تنرفض", () => {
    expect(parseLimitsDraft({ costUsd: "", minutes: " " })).toEqual({});
    expect(parseLimitsDraft({ costUsd: "2.5", minutes: "30" })).toEqual({ costUsd: 2.5, minutes: 30 });
    for (const costUsd of ["0", "-1", "1001", "x", "1.234"]) expect(parseLimitsDraft({ costUsd, minutes: "" })).toBeNull();
    for (const minutes of ["0", "1.5", "1441", "x"]) expect(parseLimitsDraft({ costUsd: "", minutes })).toBeNull();
  });

  it("تعرض المحفوظ حتى لو المجلد مو مستودع git", () => {
    stubLang("en");
    const info: FolderInfo = { path: "D:\\work\\notes", git: false, limits: { costUsd: 3.75, minutes: 45 } };
    const html = renderToStaticMarkup(createElement(ProjectSettingsDialog, { dir: "D:\\work\\notes", connected: true, send: () => true, onClose: () => {}, info }));
    for (const t of ["Cost and time limits", 'value="3.75"', 'value="45"', "Only available for git repositories."]) expect(html).toContain(t);
    expect(html).not.toContain("Loading");
  });
});

describe("إعدادات المشروع: فحص ما قبل الدمج", () => {
  const info: FolderInfo = { path: "D:\\work\\app", git: true, mergeGuard: { settings: { ...DEFAULT_MERGE_GUARD, maxUntracked: 50 }, custom: true } };
  const props = { dir: "D:\\work\\app", connected: true, send: () => true, onClose: () => {} };

  it("تعرض الحدود والأنماط المحفوظة، وزر الرجوع للافتراضي لإعداد معدّل", () => {
    stubLang("en");
    const html = renderToStaticMarkup(createElement(ProjectSettingsDialog, { ...props, info }));
    for (const t of ["Project settings", "Pre-merge check", 'value="50"', 'value="5"', 'value="50"', "node_modules*", "!.env.example", "Save"]) expect(html).toContain(t);
    expect(html).not.toContain("Restore defaults");
    expect(renderToStaticMarkup(createElement(ProjectSettingsDialog, { ...props, info, start: "merge" }))).toContain("Restore defaults");
  });

  it("قبل وصول معلومات المجلد (أو لمجلد ثاني): جاري التحميل والحفظ معطّل", () => {
    stubLang("en");
    for (const i of [null, { ...info, path: "D:\\other" }]) {
      const html = renderToStaticMarkup(createElement(ProjectSettingsDialog, { ...props, info: i }));
      expect(html).toContain("Loading…");
      expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Save/);
    }
  });

  it("أقسام: الأول ظاهر والباقي مخفي بدون ما ينشال، والتعليمات بأزرارها", () => {
    stubLang("ar");
    instructionsStore.handle({ type: "instructions", dir: props.dir, files: [{ name: "CLAUDE.md", text: "نشغّل بـ pnpm", hash: "h" }, { name: "AGENTS.md", text: "" }] });
    const html = renderToStaticMarkup(createElement(ProjectSettingsDialog, { ...props, info }));
    expect(html.match(/role="tab"/g)).toHaveLength(5);
    expect(html.match(/role="tabpanel"[^>]*hidden=""/g)).toHaveLength(4);
    expect(html).toContain("نشغّل بـ pnpm");
    const open = renderToStaticMarkup(createElement(ProjectSettingsDialog, { ...props, info, start: "instructions" }));
    expect(open).toContain("احفظ التعليمات");
    expect(open).not.toMatch(/>حفظ<\/button>/);
  });

  it("سبب رفض الحفظ يظهر بلغة الواجهة", () => {
    stubLang("en");
    const bad = { ...info, mergeGuard: { ...info.mergeGuard!, error: "يجب أن يكون حد حجم الملف عدداً صحيحاً من 1 إلى 10000." } };
    expect(renderToStaticMarkup(createElement(ProjectSettingsDialog, { ...props, info: bad }))).toContain("The file-size limit must be a whole number from 1 to 10000.");
  });

  it("تحويل النموذج: أرقام صحيحة فقط، وسطر لكل نمط", () => {
    const d = { maxUntracked: "10", maxFileMB: "5", maxTotalMB: "50", generatedDirs: "dist\n\n  build \n", sensitive: ".env\n!.env.example" };
    expect(parseGuardDraft(d)).toEqual({ maxUntracked: 10, maxFileMB: 5, maxTotalMB: 50, generatedDirs: ["dist", "build"], sensitive: [".env", "!.env.example"] });
    for (const bad of ["0", "1.5", "", "-3", "x"]) expect(parseGuardDraft({ ...d, maxFileMB: bad })).toBeNull();
  });
});

describe("رسائل فحص الدمج", () => {
  it("كلها لها ترجمة", () => {
    for (const m of [
      MESSAGE,
      "تغيّرت ملفات النسخة منذ آخر مراجعة، فلم يتم الدمج. راجع القائمة الجديدة.",
      "استُبعدت الملفات المشبوهة الجديدة، لكن ما زال هناك ما يحتاج إلى مراجعة قبل الدمج.",
      "المسارات المشبوهة أكثر من أن تُستبعد تلقائياً؛ استبعدها بنفسك (احذفها من النسخة أو أضفها إلى .gitignore) أو ادمج كما هي.",
      "«a/b»: اكتب اسماً بدون / (النمط يطابق اسم مجلد أو ملف في أي مكان).",
      "النفي (!) غير مدعوم في أنماط المجلدات.",
      "يجب أن يكون حد الملفات الجديدة عدداً صحيحاً من 1 إلى 1000000.",
    ])
      expect(toEnglish(m)).not.toMatch(/[\u0600-\u06FF]/);
  });

  it("الأحجام", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });

  it("سياسة المشروع: القوائم المحفوظة وسبب الرفض والملف التالف", () => {
    expect(parsePolicyDraft({ allow: " npm test \n\nnpm run *", ask: "", deny: "git push", protect: "db/", sites: "example.com", otherSites: "block" })).toEqual({ allow: ["npm test", "npm run *"], ask: [], deny: ["git push"], protect: ["db/"], sites: ["example.com"], otherSites: "block" });
    vi.stubGlobal("document", { documentElement: { lang: "en", dir: "ltr", dataset: {} } });
    const page = (policy: FolderInfo["policy"]) =>
      renderToStaticMarkup(createElement(ProjectSettingsDialog, { dir: "D:\\work\\notes", connected: true, send: () => true, onClose: () => {}, info: { path: "D:\\work\\notes", git: false, policy } }));
    const saved = page({ allow: ["npm run *"], ask: [], deny: ["terraform apply"], protect: [], sites: [], otherSites: "ask", error: "اكتب اسم ملف أو مسار داخل المشروع: ../x" });
    expect(saved).toContain("terraform apply</textarea>");
    expect(saved).toContain("Write a file name or a path inside the project: ../x");
    expect(saved).not.toContain("be read, so everything");
    expect(page({ allow: [], ask: [], deny: [], protect: [], sites: [], otherSites: "ask", broken: true })).toContain("be read, so everything asks you for now");
    vi.unstubAllGlobals();
  });
});
