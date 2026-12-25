import { isReadRequest, type EditFile } from "@kecode/shared";
import { diffCounts, DiffStats } from "./DiffView";
import { composerText as tx } from "./composerLocale";
import { editStatus, plural } from "./chatModel";
import type { FeedItem } from "./useServer";
import { statusLetter, statusName } from "./Workspace";

/**
 * ملخص الدور: يُبنى من تغييرات الدور نفسها (التعديلات اللي انطبقت وتغييرات أوامر shell) ورسالة الوكيل الأخيرة،
 * بدون أي طلب للنموذج. ما يظهر لدور ما غيّر شي ولا نفّذ أوامر (سؤال وجواب).
 */
export interface TurnFile {
  path: string;
  status: "added" | "modified" | "deleted";
  /** undefined = ما نقدر نحسب الأسطر (ملف ثنائي أو تغيير خام) */
  added?: number;
  removed?: number;
}
export interface TurnSummary {
  files: TurnFile[];
  /** أوامر shell وافقت عليها (أو انوافق عليها تلقائياً)، غير أوامر القراءة */
  commands: number;
  /** تعديلات وطلبات رفضتها */
  rejected: number;
  /** آخر «شغّل الفحوص» في الدور */
  checks?: boolean;
  /** أول فقرة من رسالة الوكيل الأخيرة، بدون تنسيق */
  headline: string;
}

export const HEADLINE_CHARS = 280;

/** أول فقرة من الرسالة بدون تنسيق markdown، مقطوعة */
export function headlineOf(text: string): string {
  const paras = text.replace(/\r\n/g, "\n").split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p && !p.startsWith("```"));
  // عنوان لحاله («## وش تغيّر») ما يلخّص شي: ناخذ اللي بعده لو موجود
  const para = paras.find((p) => !/^#{1,6}\s[^\n]*$/.test(p)) ?? paras[0] ?? "";
  const plain = para
    .replace(/^#+\s*/gm, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > HEADLINE_CHARS ? `${plain.slice(0, HEADLINE_CHARS - 1)}…` : plain;
}

function editFile(f: EditFile): TurnFile {
  const status = editStatus(f);
  const counts = f.truncated ? { added: f.truncated.added, removed: f.truncated.removed } : f.raw !== undefined ? {} : diffCounts(f.before, f.after);
  return { path: f.movePath ?? f.filePath, status, ...counts };
}

/** يدمج تغييرات نفس الملف في الدور: الأسطر تنجمع، والجديد يبقى جديداً، والحذف آخر شي يغلب */
function merge(into: Map<string, TurnFile>, f: TurnFile) {
  const prev = into.get(f.path);
  if (!prev) return void into.set(f.path, { ...f });
  const sum = (a?: number, b?: number) => (a === undefined || b === undefined ? undefined : a + b);
  into.set(f.path, {
    path: f.path,
    status: f.status === "deleted" ? "deleted" : prev.status === "added" ? "added" : f.status,
    added: sum(prev.added, f.added),
    removed: sum(prev.removed, f.removed),
  });
}

/** ملخص كل دور بمفتاح عنصر نهايته (turn)؛ الأدوار اللي ما غيّرت شي ما لها ملخص */
export function turnSummaries(feed: readonly FeedItem[]): Map<string, TurnSummary> {
  const out = new Map<string, TurnSummary>();
  let files = new Map<string, TurnFile>();
  let commands = 0;
  let rejected = 0;
  let checks: boolean | undefined;
  let last = "";
  const reset = () => {
    files = new Map();
    commands = rejected = 0;
    checks = undefined;
    last = "";
  };
  for (const it of feed) {
    if (it.kind === "user") { if (!it.steered) reset(); }
    else if (it.kind === "assistant") last = it.text;
    else if (it.kind === "edit") {
      if (it.state === "approved") for (const f of [it.edit, ...(it.edit.more ?? [])]) merge(files, editFile(f));
      else if (it.state === "rejected") rejected++;
    } else if (it.kind === "request") {
      if (it.state === "rejected") rejected++;
      else if (it.state === "approved" && typeof it.request.input.command === "string" && !isReadRequest(it.request.tool, it.request.input)) commands++;
    } else if (it.kind === "shell") {
      for (const f of it.files) merge(files, { path: f.path, status: f.status, ...(f.binary || f.truncated ? {} : diffCounts(f.before, f.after)) });
    } else if (it.kind === "checks") checks = it.ok;
    else if (it.kind === "turn") {
      if (files.size || commands || rejected) out.set(it.key, { files: [...files.values()], commands, rejected, ...(checks !== undefined ? { checks } : {}), headline: headlineOf(last) });
      reset();
    }
  }
  return out;
}

/** ملخص لوحة «البيئة»: آخر دور غيّر شي أو نفّذ أمراً. earlier = جا بعده كلام، فهو مو ملخص اللي على الشاشة الآن */
export function latestSummary(feed: readonly FeedItem[]): { summary: TurnSummary; earlier: boolean } | null {
  for (let i = feed.length - 1; i >= 0; i--) {
    const it = feed[i]!;
    if (it.kind !== "turn") continue;
    // بداية الدور = بعد نهاية اللي قبله: نحسب الأدوار من الآخر بدل المحادثة كلها
    let from = i;
    while (from > 0 && feed[from - 1]!.kind !== "turn") from--;
    const summary = turnSummaries(feed.slice(from, i + 1)).get(it.key);
    if (summary) return { summary, earlier: feed.slice(i + 1).some((x) => x.kind === "turn" || (x.kind === "user" && !x.steered)) };
    i = from;
  }
  return null;
}

/** المسار نسبةً لمجلد الجلسة لو داخله */
export function relPath(p: string, cwd: string): string {
  if (!cwd) return p;
  const norm = (s: string) => s.replace(/\\/g, "/");
  const base = norm(cwd).replace(/\/$/, "");
  const full = norm(p);
  return full.toLowerCase().startsWith(`${base.toLowerCase()}/`) ? full.slice(base.length + 1) : p;
}

/** الملفات اللي تنعرض قبل «و N غيرها» */
export const SUMMARY_FILES = 8;
/** أكثر من كذا: قائمة الملفات تنطوي وتنفتح بالضغط (الأعداد تبقى في رأس البطاقة) */
export const SUMMARY_OPEN_FILES = 3;

/** سطر الأرقام: الملفات والأسطر والأوامر والمرفوض والفحوص */
export function summaryLine(s: TurnSummary): string {
  const parts: string[] = [];
  if (s.files.length) parts.push(tx(`غيّر ${plural(s.files.length, "ملفاً", "ملفين", "ملفات", "ملفاً")}`, `changed ${s.files.length === 1 ? "1 file" : `${s.files.length} files`}`));
  if (s.commands) parts.push(tx(`نفّذ ${plural(s.commands, "أمراً", "أمرين", "أوامر", "أمراً")}`, `ran ${s.commands === 1 ? "1 command" : `${s.commands} commands`}`));
  if (s.rejected) parts.push(tx(`رفضت ${plural(s.rejected, "طلباً", "طلبين", "طلبات", "طلباً")}`, `you rejected ${s.rejected === 1 ? "1 request" : `${s.rejected} requests`}`));
  if (s.checks !== undefined) parts.push(s.checks ? tx("الفحوص نجحت", "checks passed") : tx("الفحوص فشلت", "checks failed"));
  return parts.join(" · ");
}

const FilesFold = ({ fold, children }: { fold: boolean; children: React.ReactNode }) =>
  fold ? <details className="turn-summary-list"><summary>{tx("الملفات المتغيّرة", "Changed files")}</summary>{children}</details> : <>{children}</>;

/**
 * بطاقة «ملخص الدور»: ماذا تغيّر فعلاً (من الـ diff) وماذا قال الوكيل في الأخير. مكانها لوحة «البيئة»؛
 * والجوال وتصميم SeeWork ما فيهم هذي اللوحة، فتبقى تحت الدور. note = سطر توضيح جنب العنوان
 */
/** قسم الملخص في لوحة «البيئة» قبل أول دور له ملخص: مكانه محجوز، فما ينزل اللي تحته لما يطلع */
export function EmptyTurnSummary() {
  return (
    <section className="turn-summary docked" aria-label={tx("ملخص الدور", "Turn summary")}>
      <div className="turn-summary-head">
        <strong>{tx("ملخص الدور", "Turn summary")}</strong>
      </div>
      <p className="muted turn-summary-none">{tx("يطلع بعد دور يغيّر ملفات أو يشغّل أوامر.", "Appears after a turn that changes files or runs commands.")}</p>
    </section>
  );
}

export function TurnSummaryCard({ summary, cwd, docked, note }: { summary: TurnSummary; cwd: string; /** قسم في لوحة «البيئة» */ docked?: boolean; note?: string }) {
  const total = summary.files.reduce((a, f) => ({ added: a.added + (f.added ?? 0), removed: a.removed + (f.removed ?? 0) }), { added: 0, removed: 0 });
  const shown = summary.files.slice(0, SUMMARY_FILES);
  const more = summary.files.length - shown.length;
  const line = summaryLine(summary);
  const facts = <span className="muted">{tx(line, line.charAt(0).toUpperCase() + line.slice(1))}</span>;
  return (
    <section className={docked ? "turn-summary docked" : "turn-summary"} aria-label={tx("ملخص الدور", "Turn summary")}>
      <div className="turn-summary-head">
        <strong>{tx("ملخص الدور", "Turn summary")}</strong>
        {note && <span className="turn-summary-note">{note}</span>}
        {!docked && facts}
        {summary.files.length > 0 && <DiffStats {...total} />}
      </div>
      <div className={docked ? "turn-summary-body env-scroll" : "turn-summary-body"}>
        {docked && facts}
        {summary.headline && (
          <p className="turn-summary-said">
            <span className="muted">{tx("قال الوكيل: ", "The agent said: ")}</span>
            {/* نص الوكيل باتجاهه هو (إنجليزي داخل واجهة عربية أو العكس) */}
            <bdi dir="auto">{summary.headline}</bdi>
          </p>
        )}
        {shown.length > 0 && <FilesFold fold={summary.files.length > SUMMARY_OPEN_FILES}>
          <ul className="file-list turn-summary-files">
            {shown.map((f) => (
              <li key={f.path} className="turn-summary-file">
                <span className={`file-letter ${f.status}`} title={statusName(f.status)} aria-label={statusName(f.status)}>{statusLetter(f.status)}</span>
                <span className="path-end mono" dir="rtl" title={f.path}><bdi dir="ltr">{relPath(f.path, cwd)}</bdi></span>
                {f.added !== undefined && f.removed !== undefined && <DiffStats added={f.added} removed={f.removed} />}
              </li>
            ))}
            {more > 0 && <li className="muted">{tx(`و${plural(more, "ملف ثاني", "ملفين ثانيين", "ملفات ثانية", "ملفاً ثانياً")}`, `and ${more} more`)}</li>}
          </ul>
        </FilesFold>}
      </div>
    </section>
  );
}
