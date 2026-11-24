import { ACTIVITY_ACTOR_LABEL, HOLD_LABEL, activityActor, activityCategory, activitySummary, type ActivityRecord } from "@seework/shared";
import { activitySentence } from "./activityModel";

/**
 * «تقرير تدقيق»: صفحة HTML مستقلة للطباعة (A4، RTL) للفترة والمرشّحات الحالية:
 * الرأس (المشاريع، الفترة، وقت التوليد)، والأرقام، وجدول قرارات البشر والموافقات التلقائية، وجدول الدمج وPR بالبصمات.
 * بدون أي طلب شبكة: الأنماط داخل الصفحة وما فيه سكربت.
 */

const esc = (v: unknown) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const str = (v: unknown) => (typeof v === "string" ? v : "");
const ltr = (v: unknown) => `<bdi dir="ltr" class="m">${esc(v)}</bdi>`;
const when = (at: number) => new Date(at).toLocaleString("ar", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });

export interface AuditInput {
  recs: ActivityRecord[];
  rangeLabel: string;
  projects: string[];
  filters: string[];
  truncated: boolean;
  generatedAt?: number;
}

export function buildAuditHtml(a: AuditInput): string {
  const now = a.generatedAt ?? Date.now();
  const recs = [...a.recs].sort((x, y) => x.at - y.at);
  const cat = (r: ActivityRecord) => activityCategory(r);
  const manual = recs.filter((r) => cat(r) === "approvals-manual").length;
  const auto = recs.filter((r) => cat(r) === "approvals-auto").length;
  const rejected = recs.filter((r) => cat(r) === "approvals-rejected").length;
  const reviews = recs.filter((r) => r.type === "review-decision");
  const merges = recs.filter((r) => r.type === "merge-done" || r.type === "review-pr" || r.type === "merge-aborted" || r.type === "merge-conflicts");
  const decisions = recs.filter((r) => r.type === "approval-decided" || r.type === "auto-approved" || r.type === "review-decision");

  const decisionRows = decisions
    .map((r) => {
      const actor = ACTIVITY_ACTOR_LABEL[activityActor(r)];
      const what = r.type === "review-decision" ? `مراجعة: ${esc(activitySentence(r, activitySummary))}` : esc(activitySentence(r, activitySummary));
      const extra = r.type === "review-decision" ? (r.diffHash ? `#${ltr(str(r.diffHash).slice(0, 12))}` : "") : r.hold ? esc(HOLD_LABEL[str(r.hold)] ?? r.hold) : r.type === "auto-approved" ? "داخل نسخة الجلسة" : "";
      return `<tr class="${r.type === "auto-approved" ? "auto" : r.decision === "rejected" ? "rej" : ""}"><td>${ltr(when(r.at))}</td><td>${esc(actor)}</td><td>${what}</td><td>${r.file ? ltr(r.file) : r.tool ? ltr(r.tool) : ""}</td><td>${extra}</td><td>${r.sessionId ? ltr(str(r.sessionId).slice(0, 8)) : ""}</td></tr>`;
    })
    .join("");
  const mergeRows = merges
    .map((r) => {
      const ref = r.type === "merge-done" ? ltr(str(r.commit)) : r.type === "review-pr" && r.url ? ltr(r.url) : "";
      const target = ltr(str(r.target ?? r.base));
      return `<tr><td>${ltr(when(r.at))}</td><td>${esc(activitySentence(r, activitySummary))}</td><td>${target}</td><td>${ref}</td><td>${r.diffHash ? ltr(str(r.diffHash).slice(0, 12)) : ""}</td><td>${r.sessionId ? ltr(str(r.sessionId).slice(0, 8)) : ""}</td></tr>`;
    })
    .join("");

  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<title>تقرير تدقيق النشاط — SeeWork</title>
<style>
  @page { size: A4; margin: 14mm 12mm; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; font: 12px/1.6 "Segoe UI", Tahoma, Arial, sans-serif; color: #111; background: #fff; }
  h1 { margin: 0 0 4px; font-size: 20px; }
  h2 { margin: 22px 0 8px; font-size: 14px; border-bottom: 1px solid #ccc; padding-bottom: 4px; }
  .meta { display: grid; grid-template-columns: max-content 1fr; gap: 2px 12px; margin: 10px 0 0; color: #333; }
  .meta dt { color: #666; }
  .meta dd { margin: 0; }
  .nums { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0 0; }
  .nums div { min-width: 110px; padding: 8px 10px; border: 1px solid #ddd; border-radius: 6px; }
  .nums b { display: block; font-size: 18px; }
  table { width: 100%; border-collapse: collapse; font-size: 11px; }
  th, td { padding: 4px 6px; border-bottom: 1px solid #e3e3e3; text-align: start; vertical-align: top; }
  th { background: #f4f4f4; font-weight: 600; }
  tr { break-inside: avoid; }
  tr.auto td:first-child { border-inline-start: 3px solid #2f6fd6; }
  tr.rej td:first-child { border-inline-start: 3px solid #c0392b; }
  .m { font-family: Consolas, "Courier New", monospace; font-size: 10.5px; word-break: break-all; }
  .note { margin-top: 18px; color: #666; font-size: 11px; }
  .warn { color: #a15c00; }
  @media screen { body { max-width: 980px; margin: 0 auto; } .hint { margin: 0 0 16px; padding: 8px 12px; background: #f3f6fb; border-radius: 6px; } }
  @media print { .hint { display: none; } }
</style>
</head>
<body>
<p class="hint">للطباعة أو الحفظ PDF: Ctrl+P.</p>
<h1>تقرير تدقيق النشاط</h1>
<dl class="meta">
  <dt>المشاريع</dt><dd>${a.projects.length ? a.projects.map((p) => `<bdi>${esc(p)}</bdi>`).join("، ") : "كل المشاريع"}</dd>
  <dt>الفترة</dt><dd>${esc(a.rangeLabel)}</dd>
  ${a.filters.length ? `<dt>المرشّحات</dt><dd>${a.filters.map(esc).join("، ")}</dd>` : ""}
  <dt>وقت التوليد</dt><dd>${ltr(when(now))} (UTC ${ltr(new Date(now).toISOString())})</dd>
  <dt>عدد الأحداث</dt><dd>${recs.length}${a.truncated ? ` <span class="warn">(انقطع عند السقف؛ ضيّق الفترة للباقي)</span>` : ""}</dd>
</dl>
<div class="nums">
  <div><b>${manual}</b>موافقات يدوية</div>
  <div><b>${auto}</b>موافقات تلقائية</div>
  <div><b>${rejected}</b>رفض</div>
  <div><b>${reviews.length}</b>قرارات مراجعة</div>
  <div><b>${merges.filter((r) => r.type === "merge-done").length}</b>دمج</div>
  <div><b>${merges.filter((r) => r.type === "review-pr" && r.result === "opened").length}</b>PR</div>
</div>
<h2>قرارات البشر والموافقات التلقائية (${decisions.length})</h2>
${decisions.length ? `<table><thead><tr><th>الوقت</th><th>الفاعل</th><th>القرار</th><th>الأداة / الملف</th><th>التصنيف / البصمة</th><th>الجلسة</th></tr></thead><tbody>${decisionRows}</tbody></table>` : "<p>ما فيه قرارات في هذي الفترة.</p>"}
<h2>الدمج وPR (${merges.length})</h2>
${merges.length ? `<table><thead><tr><th>الوقت</th><th>الحدث</th><th>الهدف</th><th>الـ commit / الرابط</th><th>بصمة الـ diff</th><th>الجلسة</th></tr></thead><tbody>${mergeRows}</tbody></table>` : "<p>ما فيه دمج أو PR في هذي الفترة.</p>"}
<p class="note">من سجل النشاط المحلي في SeeWork. السجل يحفظ الأداة والملف فقط لكل موافقة (بدون الأوامر أو المحتوى). الموافقات اليدوية والرفض تُسجَّل من هذا الإصدار وطالع.</p>
</body>
</html>`;
}
