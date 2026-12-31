import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { viewType } from "@seework/shared";
import { highlightCode } from "./codeHighlight";
import { composerText as tx } from "./composerLocale";
import { Markdown } from "./Markdown";
import { MediaStore, mediaName, mediaStore, saveFile } from "./media";
import { MediaScope } from "./mediaScope";
import { Modal } from "./Modal";
import { Ms } from "./seework/Ms";

/** النص الأطول ينقص في العرض، والتنزيل ياخذه كامل */
const TEXT_SHOWN = 400_000;
const MAX_ROWS = 500;

const ext = (path: string) => /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";

/** جدول CSV أو TSV: الخلايا بين علامات تنصيص ممكن فيها فاصلة أو سطر جديد. null = مو جدول */
export function parseTable(text: string, sep: string): string[][] | null {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length && rows.length <= MAX_ROWS; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && !cell) quoted = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      rows.push([...row, cell]);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) rows.push([...row, cell]);
  const full = rows.filter((r) => r.some((c) => c.trim()));
  return full.length && full[0]!.length > 1 ? full : null;
}

/** الفاصل من سطر العناوين، بدون اللي داخل علامات التنصيص */
function separator(text: string): string {
  const head = (/^(?:"(?:[^"]|"")*"|[^"\r\n])*/.exec(text)?.[0] ?? "").replace(/"(?:[^"]|"")*"/g, "");
  return head.split(";").length > head.split(",").length ? ";" : ",";
}

/** كود بأرقام أسطره وألوانه؛ line = السطر المقصود */
function CodeText({ text, lang, line }: { text: string; lang: string; line?: number | undefined }) {
  const code = useRef<HTMLElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => (code.current ? highlightCode(code.current, lang) : undefined), [text, lang]);
  // بأقواس: في Chrome الجديد scrollIntoView ترجّع Promise، وReact يحسبه دالة تنظيف ويطيح عند الإغلاق
  useEffect(() => { mark.current?.scrollIntoView({ block: "center" }); }, [text, line]);
  const count = text.replace(/\n$/, "").split("\n").length;
  return (
    <div className="doc-code" dir="ltr">
      <div className="doc-lines" aria-hidden="true">{Array.from({ length: count }, (_, i) => <span key={i} {...(i + 1 === line ? { ref: mark, className: "on" } : {})}>{i + 1}</span>)}</div>
      <pre><code ref={code}>{text}</code></pre>
    </div>
  );
}

/** محتوى ملف نصي حسب نوعه: Markdown منسّق، وCSV جدول، والكود ملوّن */
export function DocText({ path, text, line }: { path: string; text: string; line?: number }) {
  const kind = ext(path);
  const [raw, setRaw] = useState(false);
  const table = useMemo(() => (kind === "csv" || kind === "tsv" ? parseTable(text, kind === "tsv" ? "\t" : separator(text)) : null), [kind, text]);
  const pretty = kind === "md" || kind === "mdx" || !!table;
  return (
    <>
      {pretty && <button type="button" className="btn small doc-raw" aria-pressed={raw} onClick={() => setRaw(!raw)}>{raw ? tx("اعرضه منسّق", "Show formatted") : tx("اعرض النص الأصلي", "Show the source")}</button>}
      {pretty && !raw ? (
        table ? (
          <div className="md"><div className="md-table" dir="auto" tabIndex={0}><table>
            <thead><tr>{table[0]!.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>
            <tbody>{table.slice(1, MAX_ROWS).map((r, k) => <tr key={k}>{r.map((c, i) => <td key={i} className={c.length > 24 ? "md-long" : undefined}>{c}</td>)}</tr>)}</tbody>
          </table></div>{table.length > MAX_ROWS && <p className="muted">{tx(`أول ${MAX_ROWS} سطر. البقية في الملف نفسه.`, `The first ${MAX_ROWS} rows. The rest is in the file.`)}</p>}</div>
        ) : <div className="sw-prose doc-md"><MediaScope.Provider value={null}><Markdown text={text} /></MediaScope.Provider></div>
      ) : /^(?:txt|log|srt|vtt|ics|md|mdx|csv|tsv)$/.test(kind) ? <pre className="doc-plain" dir="auto">{text}</pre>
        : <CodeText text={text} lang={LANG[kind] ?? kind} line={line} />}
    </>
  );
}
/** امتداد اسمه غير اسم لغته في codeTokens.ts */
const LANG: Record<string, string> = { htm: "html", vue: "html", svelte: "html", kts: "kotlin", hpp: "cpp", cc: "cpp", hh: "cpp", gradle: "groovy", properties: "ini" };

/** نص ملف جاهز في المتصفح */
export function DocBody({ url, path, line }: { url: string; path: string; line?: number }) {
  const [body, setBody] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void fetch(url).then((r) => r.text()).then((t) => live && setBody(t.length > TEXT_SHOWN ? `${t.slice(0, TEXT_SHOWN)}\n…` : t)).catch(() => live && setBody(tx("تعذّرت قراءة الملف.", "Couldn’t read the file.")));
    return () => { live = false; };
  }, [url]);
  return body === null ? <p className="muted" role="status">{tx("تحميل…", "Loading…")}</p> : <DocText path={path} text={body.replace(/\r\n/g, "\n")} {...(line ? { line } : {})} />;
}

/** ملف من مجلد المحادثة ينقرا وقت العرض. رابطه جاهز = url */
function useSessionFile(path: string) {
  const scope = useContext(MediaScope)!;
  // إصدار جديد كل فتحة: الملف ممكن تغيّر
  const [rev] = useState(() => `view-${Date.now()}`);
  const key = MediaStore.key(scope.sessionId, path, rev);
  useEffect(() => mediaStore.use(scope.send, scope.sessionId, path, rev), [scope.send, scope.sessionId, path, rev]);
  const read = () => mediaStore.get(key);
  const now = useSyncExternalStore(mediaStore.subscribe, read, read);
  // ضغط يفتحه: الملف الكبير ما ينتظر ضغطة ثانية
  const held = now?.state === "held";
  useEffect(() => { if (held) mediaStore.want(key); }, [held, key]);
  const note = !now || held || now.state === "loading" ? tx("جارٍ قراءة الملف…", "Reading the file…") : now.state === "missing" ? tx("لم نعثر على هذا الملف في مجلد المحادثة.", "This file isn’t in the chat’s folder.") : tx("تعذّر عرض الملف هنا.", "The file can’t be shown here.");
  return { url: now?.state === "ready" ? now.url : null, note, state: now?.state };
}

/** ملف ما ينعرض (zip أو Word): ما نقراه إلا لما يطلبه المستخدم */
function DownloadOnly({ path }: { path: string }) {
  /** رقم المحاولة، و0 = ما طلبه */
  const [want, setWant] = useState(0);
  return (
    <div className="sp-empty">
      <p className="sp-note">{tx("لا يمكن عرض هذا النوع هنا. نزّله وافتحه في برنامجه.", "This type can’t be shown here. Download it and open it in its own app.")}</p>
      {want ? <Fetched key={want} path={path} onDone={() => setWant(0)} onRetry={() => setWant(want + 1)} /> : <button type="button" className="btn small" onClick={() => setWant(1)}>{tx("نزّل الملف", "Download the file")}</button>}
    </div>
  );
}
function Fetched({ path, onDone, onRetry }: { path: string; onDone: () => void; onRetry: () => void }) {
  const { url, note, state } = useSessionFile(path);
  useEffect(() => {
    if (!url) return;
    saveFile(url, mediaName(path));
    onDone();
  }, [url]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <p className="sp-note" role="status">{state === "large" ? tx("الملف أكبر من 200 ميجابايت. افتحه من مجلده على الجهاز.", "This file is larger than 200 MB. Open it from its folder on the computer.") : note}</p>
      {(state === "failed" || state === "missing") && <button type="button" className="btn small" onClick={onRetry}>{tx("حاول مرة أخرى", "Try again")}</button>}
    </>
  );
}

/** ملف في صفحة «الملفات»: نص أو كود أو صورة أو PDF أو صوت وفيديو، والباقي للتنزيل */
export function FileContent({ path }: { path: string }) {
  return viewType(path)?.kind === "file" ? <DownloadOnly path={path} /> : <ShownFile path={path} />;
}

function ShownFile({ path }: { path: string }) {
  const { url, note } = useSessionFile(path);
  const kind = viewType(path)?.kind;
  if (!url) return <p className="sp-note" role="status">{note}</p>;
  return (
    <div className="doc-body media-doc">
      {kind === "image" ? <img className="doc-image" src={url} alt={mediaName(path)} /> : kind === "video" ? <video controls src={url} /> : kind === "audio" ? <audio controls src={url} /> : kind === "pdf" ? <iframe src={url} title={mediaName(path)} /> : <DocBody url={url} path={path} />}
    </div>
  );
}

/** نافذة ملف كود ذكره الوكيل في رده: تقراه من مجلد المحادثة وقت الضغط */
function FileDialog({ path, line, onClose }: { path: string; line: number | undefined; onClose: () => void }) {
  const { url, note } = useSessionFile(path);
  const name = mediaName(path);
  return (
    <Modal title={name} onClose={onClose} className="media-doc" actions={url && <button type="button" className="media-save" aria-label={tx(`تنزيل ${name}`, `Download ${name}`)} title={tx("تنزيل", "Download")} onClick={() => saveFile(url, name)}><Ms n="download" className="text-icon-xl" /></button>}>
      <div className="doc-body">
        <bdi className="mono muted small-text" dir="ltr">{path}</bdi>
        {url ? <DocBody url={url} path={path} {...(line ? { line } : {})} />
          : <p className="muted" role="status">{note}</p>}
      </div>
    </Modal>
  );
}

/** مسار ملف كود داخل الرد: زر يفتحه */
export function FileLink({ text, path, line }: { text: string; path: string; line: number | undefined }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="inline-code file-link" dir="ltr" title={tx("اعرض الملف", "Show the file")} onClick={() => setOpen(true)}>{text}</button>
      {open && <FileDialog path={path} line={line} onClose={() => setOpen(false)} />}
    </>
  );
}
