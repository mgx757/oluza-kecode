/* ===== الاستنساخ من Git ===== */

/** أطول رابط مستودع نقبله */
const MAX_REPO_URL = 2048;

/**
 * يتحقق من رابط مستودع للاستنساخ: https:// أو ssh (ssh:// أو git@host:owner/repo).
 * يرفض file:// وext:: والمسارات المحلية وأي شي يبدأ بشرطة (يُقرأ كخيار لـ git) أو فيه مسافات ورموز تحكم.
 * يرجّع الرابط بعد قص المسافات، أو رسالة الخطأ بالعربي.
 */
export function validateRepoUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const url = String(raw ?? "").trim();
  const bad = (error: string) => ({ ok: false as const, error });
  if (!url) return bad("اكتب رابط المستودع.");
  if (url.length > MAX_REPO_URL) return bad("رابط المستودع طويل جداً.");
  if (url.startsWith("-")) return bad("لا يجوز أن يبدأ رابط المستودع بشرطة.");
  if (/[\s\x00-\x1f\x7f]/.test(url)) return bad("يحتوي رابط المستودع على مسافات أو رموز غير مسموحة.");
  if (/^ext::/i.test(url) || url.includes("::")) return bad("هذا النوع من الروابط غير مسموح (ext::).");
  if (/^file:/i.test(url)) return bad("الاستنساخ من ملفات محلية (file://) غير مسموح.");
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url)?.[1]?.toLowerCase();
  if (scheme) {
    if (scheme !== "https" && scheme !== "ssh") return bad("الروابط المسموحة: https:// أو ssh (git@… أو ssh://).");
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return bad("رابط المستودع غير صالح.");
    }
    if (!u.hostname || u.hostname.startsWith("-")) return bad("لا يحتوي رابط المستودع على اسم خادم صالح.");
    if (u.pathname.replace(/\/+/g, "") === "") return bad("لا يحتوي رابط المستودع على مسار المستودع.");
    return { ok: true, url };
  }
  // صيغة scp لـ ssh: user@host:path (بدون //)، والمستخدم والخادم بحروف آمنة فقط
  const scp = /^([A-Za-z0-9._~-]+)@([A-Za-z0-9.-]+):(.+)$/.exec(url);
  if (scp) {
    const [, user, host, repo] = scp;
    if (user.startsWith("-") || host.startsWith("-") || host.startsWith(".")) return bad("رابط المستودع غير صالح.");
    if (repo.startsWith("-") || repo.startsWith("//")) return bad("رابط المستودع غير صالح.");
    return { ok: true, url };
  }
  return bad("الروابط المسموحة: https://… أو git@host:owner/repo.git أو ssh://…");
}

/** يشيل user:password@ (أو أي معلومات دخول) من الرابط قبل ما يُكتب في سجل أو يُعرض. صيغة scp (git@host:) تبقى لأنها اسم مستخدم بلا سر */
export function redactRepoUrl(url: string): string {
  return String(url).replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]*@/i, "$1");
}

/** يشيل معلومات الدخول من أي رابط داخل نص (مثل سطر خطأ من git) */
export function redactUrlsInText(text: string): string {
  return String(text).replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s'"]*@/gi, "$1");
}

/** اسم المجلد المقترح من رابط المستودع: آخر جزء بدون .git */
export function repoNameFromUrl(url: string): string {
  const v = validateRepoUrl(url);
  if (!v.ok) return "";
  // المسار فقط (بعد الخادم)، حتى ما يطلع اسم الخادم لما يكون الرابط ناقص
  const scheme = /^[a-z][a-z0-9+.-]*:\/\/[^/]*(.*)$/i.exec(v.url);
  const repoPath = scheme ? scheme[1] : v.url.slice(v.url.indexOf(":") + 1);
  const s = repoPath.replace(/[?#].*$/, "").replace(/[\\/]+$/, "");
  const last = s.split(/[/:\\]/).pop() ?? "";
  const name = last.replace(/\.git$/i, "");
  return checkCloneFolderName(name) ? "" : name;
}

const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/** اسم مجلد الاستنساخ: اسم واحد بلا فواصل مسار ولا رموز يرفضها ويندوز. null = صالح، وإلا السبب */
export function checkCloneFolderName(name: string): string | null {
  const n = String(name ?? "");
  if (!n.trim()) return "اكتب اسم المجلد.";
  if (n !== n.trim()) return "لا يجوز أن يبدأ اسم المجلد أو ينتهي بمسافة.";
  if (n.length > 200) return "اسم المجلد طويل جداً.";
  if (n === "." || n === "..") return "اسم المجلد غير صالح.";
  if (n.startsWith("-")) return "لا يجوز أن يبدأ اسم المجلد بشرطة.";
  if (/[<>:"/\\|?*\x00-\x1f]/.test(n)) return "يحتوي اسم المجلد على رموز غير مسموحة (مثل / \\ : * ? \" < > |).";
  if (/[. ]$/.test(n)) return "لا يجوز أن ينتهي اسم المجلد بنقطة أو مسافة.";
  if (WIN_RESERVED.test(n)) return "هذا الاسم محجوز في ويندوز.";
  return null;
}

/** اسم فرع اختياري للاستنساخ: نفس قيود أسماء فروع git، ولا يبدأ بشرطة. null = صالح أو فارغ */
export function checkCloneBranch(branch: string | undefined): string | null {
  const b = String(branch ?? "").trim();
  if (!b) return null;
  if (b.startsWith("-") || b.startsWith("/") || b.endsWith("/") || b.endsWith(".lock") || b.includes("..") || b.includes("@{") || /[\x00-\x20\x7f~^:?*[\\]/.test(b)) {
    return "اسم الفرع غير صالح.";
  }
  return null;
}

/** مرحلة الاستنساخ ونسبتها الكلية (تقريبية: الاستلام أغلب الوقت) */
export interface CloneProgress {
  /** 0–100، أو null لو ما عندنا نسبة بعد */
  percent: number | null;
  /** اسم المرحلة بالعربي */
  phase: string;
}

const CLONE_PHASES: { re: RegExp; label: string; from: number; to: number }[] = [
  { re: /^remote: (Enumerating|Counting) objects/i, label: "يجهّز الخادم الملفات", from: 0, to: 4 },
  { re: /^remote: Compressing objects/i, label: "يضغط الخادم الملفات", from: 4, to: 8 },
  { re: /^Receiving objects/i, label: "يستلم الملفات", from: 8, to: 85 },
  { re: /^Resolving deltas/i, label: "يرتّب التغييرات", from: 85, to: 95 },
  { re: /^(Updating files|Checking out files)/i, label: "يجهّز ملفات العمل", from: 95, to: 100 },
];

/** يقرأ سطر تقدّم من git clone --progress («Receiving objects:  45% (…)») */
export function parseCloneProgress(line: string): CloneProgress | null {
  const l = line.trim();
  for (const p of CLONE_PHASES) {
    if (!p.re.test(l)) continue;
    const m = /(\d{1,3})%/.exec(l);
    const pct = m ? Math.min(100, Number(m[1])) : null;
    return { phase: p.label, percent: pct === null ? null : Math.round(p.from + ((p.to - p.from) * pct) / 100) };
  }
  if (/^Cloning into/i.test(l)) return { phase: "يبدأ الاستنساخ", percent: 0 };
  return null;
}
