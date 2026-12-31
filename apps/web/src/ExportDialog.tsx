import { useEffect, useRef, useState } from "react";
import type { ReportKind, ServerEvent } from "@seework/shared";
import { composerText as tx, isEnglish } from "./composerLocale";
import { Markdown } from "./Markdown";
import { Modal } from "./Modal";

export type SessionReport = Extract<ServerEvent, { type: "session-report" }>;

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const PAGE_CSS = `body{font:16px/1.7 system-ui,"Segoe UI",Tahoma,sans-serif;max-width:820px;margin:2rem auto;padding:0 1rem;color:#1c1b1a;background:#fff}
h1{font-size:1.6rem}h2{font-size:1.25rem;border-bottom:1px solid #ddd;padding-bottom:.3rem;margin-top:2rem}h3{font-size:1.05rem}
pre,code{font-family:Consolas,Menlo,monospace;font-size:.9em;background:#f4f3f1;border-radius:4px}code{padding:.1em .3em}pre{padding:.8rem;overflow:auto;direction:ltr;text-align:left;white-space:pre-wrap}pre code{padding:0}
blockquote{margin:0;padding-inline-start:1rem;border-inline-start:3px solid #ccc;color:#444}table{border-collapse:collapse}th,td{border:1px solid #ddd;padding:.3rem .6rem}`;

/** صفحة مستقلة من المعاينة: بدون سكربتات ولا طلبات خارجية، وتنطبع PDF من أي متصفح */
export function reportPage(report: Pick<SessionReport, "title" | "lang">, body: string): string {
  return `<!doctype html>
<html lang="${report.lang}" dir="${report.lang === "ar" ? "rtl" : "ltr"}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escapeHtml(report.title)}</title><style>${PAGE_CSS}</style></head>
<body>${body}</body></html>
`;
}

function save(name: string, type: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  // التنزيل يبدأ بعد الضغطة؛ نترك الرابط لين يقرأه المتصفح
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** «/export»: معاينة تقرير المحادثة، ونسخه أو حفظه كملف */
export function ExportDialog(props: { sessionId: string; load: (sessionId: string, kind: ReportKind, lang: "ar" | "en") => Promise<SessionReport>; onClose: () => void }) {
  const [kind, setKind] = useState<ReportKind>("summary");
  const [report, setReport] = useState<SessionReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const preview = useRef<HTMLDivElement>(null);
  const { load, sessionId } = props;

  useEffect(() => {
    let live = true;
    setReport(null);
    setError(null);
    setCopied(false);
    load(sessionId, kind, isEnglish() ? "en" : "ar").then((r) => live && setReport(r), (err: Error) => live && setError(err.message));
    return () => { live = false; };
  }, [load, sessionId, kind]);

  const html = () => {
    if (!report || !preview.current) return;
    const copy = preview.current.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("button, svg, script, style, img, video, audio, iframe").forEach((el) => el.remove());
    save(`${report.name}.html`, "text/html", reportPage(report, copy.innerHTML));
  };
  return (
    <Modal title={tx("صدّر المحادثة", "Export the chat")} onClose={props.onClose} className="export-dialog">
      <div className="modal-body">
        <fieldset className="review-choices">
          <legend>{tx("ماذا يتضمن التقرير", "What to include")}</legend>
          <label><input type="radio" name="export-kind" checked={kind === "summary"} onChange={() => setKind("summary")} /> {tx("ملخص: المطلوب والنتيجة والملفات والفحوص", "Summary: what was asked, the result, files and checks")}</label>
          <label><input type="radio" name="export-kind" checked={kind === "full"} onChange={() => setKind("full")} /> {tx("كاملة: ومعها كل الرسائل والردود", "Everything: with all messages and replies")}</label>
        </fieldset>
        {error && <p className="error-text" role="alert">{error}</p>}
        {!report && !error && <p className="muted" role="status">{tx("جارٍ تجهيز التقرير…", "Preparing the report…")}</p>}
        {report && <div className="export-preview" ref={preview} tabIndex={0} role="region" aria-label={tx("معاينة التقرير", "Report preview")} dir={report.lang === "ar" ? "rtl" : "ltr"}><Markdown text={report.markdown} /></div>}
        <p className="muted small-text">{tx("تُمسح المفاتيح ورموز الدخول إذا عُرف شكلها. راجع التقرير قبل أن ترسله لأحد.", "Keys and tokens are removed when their format is recognized. Read the report before you share it.")}</p>
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn" disabled={!report} onClick={() => report && void navigator.clipboard.writeText(report.markdown).then(() => setCopied(true), () => setError(tx("تعذّر النسخ.", "Couldn't copy.")))}>{copied ? tx("نُسخ", "Copied") : tx("انسخ", "Copy")}</button>
        <button type="button" className="btn" disabled={!report} title={tx("تفتحه في المتصفح وتطبعه PDF", "Open it in a browser and print it to PDF")} onClick={html}>{tx("احفظ HTML", "Save HTML")}</button>
        <button type="button" className="btn primary" disabled={!report} onClick={() => report && save(`${report.name}.md`, "text/markdown", report.markdown)}>{tx("احفظ Markdown", "Save Markdown")}</button>
      </footer>
    </Modal>
  );
}
