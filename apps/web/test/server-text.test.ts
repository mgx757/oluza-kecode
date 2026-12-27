import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkCloneBranch, checkCloneFolderName, commandRisks, parseCloneProgress, toEnglish, validateRepoUrl } from "@seework/shared";
import { serverText } from "../src/composerLocale";
import { TasksPanel } from "../src/Tasks";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const ARABIC = /[\u0600-\u06FF]/;

describe("رسائل الخادم بلغة الواجهة", () => {
  it("تطابق كامل، وقالب بقيم متغيرة، ورسالة داخل رسالة", () => {
    expect(toEnglish("اكتب رابط المستودع.")).toBe("Enter the repository URL.");
    expect(toEnglish("المجلد غير موجود: D:\\p\\x")).toBe("The folder doesn’t exist: D:\\p\\x");
    expect(toEnglish("فشل أمر git merge (الكود 128): fatal: bad")).toBe("git merge failed (code 128): fatal: bad");
    // سبب خطأ معروف داخل رسالة ثانية يتترجم هو بعد
    expect(toEnglish("ما انرسلت الرسالة اللي في الانتظار، ووقّفنا القائمة: جاري تبديل المحرّك.")).toBe("The queued message wasn’t sent, so the queue was paused: Switching engines.");
    expect(toEnglish("تعذّر تشغيل git: spawn git ENOENT")).toBe("Couldn’t run git: spawn git ENOENT");
    expect(toEnglish("تعذّر تشغيل OpenCode: انتهت مهلة فحص إصدار OpenCode (10 ثواني)، فأوقفنا الأمر. جرّب opencode --version في الطرفية، وأعد الفحص من الإعدادات.")).toBe("Couldn’t start OpenCode: Checking the OpenCode version timed out (10 seconds), so the command was stopped. Try opencode --version in a terminal, then recheck from Settings.");
    expect(toEnglish("انتهت مهلة تشغيل opencode (10 ثواني).")).toBe("opencode timed out (10 seconds).");
    // المسافات حول الرسالة تبقى
    expect(toEnglish("  الجلسة غير موجودة\n")).toBe("  Session not found\n");
  });

  it("رسائل الدمج متعددة الأسطر: التعارض، والملفات المتتبَّعة، والكتابة فوق ملفات غير متتبَّعة", () => {
    const conflict = "فيه تعارض في 2 ملفات: a.ts، b.ts. ألغيت الدمج والمجلد الأصلي رجع زي ما كان. تغييراتك محفوظة في الفرع seework/x (والنسخة باقية)؛ حلّ التعارض بنفسك أو كمّل الجلسة.";
    expect(toEnglish(conflict)).toBe("There are conflicts in 2 files: a.ts, b.ts. I aborted the merge and the original folder is back to how it was. Your changes are saved on branch seework/x (and the copy is kept); resolve the conflict yourself or continue the session.");
    const tracked = "المجلد الأصلي فيه 3 ملفات متتبَّعة معدّلة أو staged. احفظها (commit) أو انقلها بنفسك أولاً؛ الدمج ما يصير إلا وملفاتك المتتبَّعة نظيفة (الملفات الجديدة غير المتتبَّعة ما تمنع الدمج).\n• a.ts\n• b.ts";
    const en = toEnglish(tracked);
    expect(en).toContain("The original folder has 3 modified or staged tracked files.");
    expect(en).toContain("\n• a.ts\n• b.ts");
    const clobber = "ما تم الدمج: الدمج بيكتب فوق ملف غير متتبَّع عندك في المجلد الأصلي، والمجلد الأصلي ما تغيّر. انقل هذا الملف أو غيّر اسمها أو احذفها بنفسك ثم جرّب مرة ثانية (تغييراتك محفوظة في الفرع seework/y والنسخة باقية).\n• notes.txt";
    expect(toEnglish(clobber)).toMatch(/^Not merged: .*branch seework\/y .*\n• notes\.txt$/s);
    expect(toEnglish("حُفظت التغييرات ودُمجت في الفرع main (2 commit). انحذفت نسخة الجلسة وفرعها.")).toBe("Changes were committed and merged into main (2 commit(s)). The session copy and its branch were deleted.");
    expect(toEnglish("المجلد الأصلي الحين على الفرع dev، والجلسة بدأت من main. ارجع للفرع main بنفسك ثم جرّب مرة ثانية؛ ما نغيّر الفرع عنك.")).toContain("is now on branch dev, but the session started from main");
    expect(toEnglish("حُفظت التغييرات ودُمجت في الفرع main (2 commit). تقدر تكمّل في نفس المحادثة.")).toBe("Changes were committed and merged into main (2 commit(s)). You can continue in the same chat.");
  });

  it("كل رسائل التحقق من الاستنساخ ومخاطر الأوامر لها ترجمة", () => {
    const urls = ["", "x".repeat(3000), "-x", "a b", "ext::sh", "file:///c", "ftp://h/r", "https://", "ssh://-h/r", "https://h/", "-u@h:r", "u@h:-r", "nope"];
    const names = ["", " a", "x".repeat(300), "..", "-a", "a:b", "a.", "con"];
    const msgs = [
      ...urls.map((u) => validateRepoUrl(u)).flatMap((r) => (r.ok ? [] : [r.error])),
      ...names.map(checkCloneFolderName).filter((m): m is string => !!m),
      checkCloneBranch("-bad")!,
      ...commandRisks("rm -rf build && echo x > out.txt && cat /etc/passwd", "C:/p").map((r) => r.label),
      ...["remote: Counting objects: 5%", "remote: Compressing objects: 1%", "Receiving objects: 4%", "Resolving deltas: 9%", "Updating files: 2%", "Cloning into 'x'..."].map((l) => parseCloneProgress(l)!.phase),
    ];
    expect(msgs.length).toBeGreaterThan(25);
    for (const m of msgs) expect(toEnglish(m), m).not.toMatch(ARABIC);
  });

  it("نص ما نعرفه يرجع كما هو، والواجهة العربية ما تترجم شي", () => {
    expect(toEnglish("رسالة جديدة ما انضافت للكتالوج")).toBe("رسالة جديدة ما انضافت للكتالوج");
    expect(toEnglish("plain English")).toBe("plain English");
    stubLang("ar");
    expect(serverText("الجلسة غير موجودة")).toBe("الجلسة غير موجودة");
    stubLang("en");
    expect(serverText("الجلسة غير موجودة")).toBe("Session not found");
    expect(serverText(null)).toBeNull();
  });

  it("خطأ من الخادم في لوحة المهام يظهر بالإنجليزي", () => {
    stubLang("en");
    const html = renderToStaticMarkup(
      createElement(TasksPanel, {
        sessionId: "s",
        tasks: { scope: "x", dir: "/p", tasks: [], error: "عنوان المهمة فاضي." },
        sessions: {},
        disabled: null,
        send: () => true,
        onStart: () => {},
        onOpenSession: () => {},
        onClose: () => {},
      } as unknown as Parameters<typeof TasksPanel>[0]),
    );
    expect(html).toContain("The task title is empty.");
    expect(html).not.toContain("عنوان المهمة فاضي");
  });
});
