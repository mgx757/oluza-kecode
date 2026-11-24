import { useEffect, useMemo, useState } from "react";
import type { ClientCommand, GithubBrowseResult, GithubBrowseWhat, GithubRemoteRepo } from "@seework/shared";
import { browseId, sizeLabel, type BrowseEntry } from "./githubModel";
import { IconBranch, IconChevron, IconChevronStart, IconFile, IconFolder, IconPullRequest, IconRetry } from "./icons";
import { agoLabel } from "./projectsModel";

type Send = (c: ClientCommand) => boolean | void;
type Of<W extends GithubBrowseWhat> = Extract<GithubBrowseResult, { what: W }>;

/** الطلبات المرسلة (حتى ما نكرر الطلب نفسه قبل ما يوصل الرد) */
const sent = new Set<string>();

interface Ctx {
  repo: string;
  browse: Record<string, BrowseEntry>;
  connected: boolean;
  send: Send;
}

/** يطلب من الخادم مرة وحدة ويرجّع الرد (المخزّن بالـ sha عند الخادم والواجهة) */
function useBrowse<W extends GithubBrowseWhat>(ctx: Ctx, what: W, sha: string | undefined, enabled = true): { data?: Of<W>; error?: string; loading: boolean; retry: () => void } {
  const needsSha = what !== "branches" && what !== "pulls";
  const id = browseId(ctx.repo, what, sha);
  const entry = ctx.browse[id];
  const ready = enabled && ctx.connected && (!needsSha || !!sha);
  const request = () => {
    sent.add(id);
    void ctx.send({ type: "github-browse", reqId: id, repo: ctx.repo, what, ...(sha ? { sha } : {}) });
  };
  useEffect(() => {
    if (ready && !entry && !sent.has(id)) request();
  }, [ready, id, !!entry]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (entry) sent.delete(id);
  }, [entry, id]);
  return {
    data: entry?.result?.what === what ? (entry.result as Of<W>) : undefined,
    error: entry?.error,
    loading: ready && !entry,
    retry: () => {
      if (ctx.connected) request();
    },
  };
}

function Problem(props: { error: string; onRetry: () => void }) {
  return (
    <p className="card-note rb-problem" role="alert">
      {props.error}
      <button type="button" className="btn small" onClick={props.onRetry}>
        <IconRetry size={13} />
        إعادة المحاولة
      </button>
    </p>
  );
}

interface Picked {
  path: string;
  sha: string;
  size?: number;
}

/** مجلد في الشجرة: محتواه ينطلب لما ينفتح فقط */
function TreeDir(props: { ctx: Ctx; sha: string; path: string; depth: number; picked: Picked | null; onPick: (p: Picked) => void }) {
  const { data, error, loading, retry } = useBrowse(props.ctx, "tree", props.sha);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  if (error) return <Problem error={error} onRetry={retry} />;
  if (loading || !data) return <p className="muted rb-loading" style={{ paddingInlineStart: props.depth * 14 }}>جارٍ التحميل…</p>;
  return (
    <ul className="rb-tree" role={props.depth === 0 ? "tree" : "group"}>
      {data.entries.map((e) => {
        const p = props.path ? `${props.path}/${e.name}` : e.name;
        const pad = { paddingInlineStart: 6 + props.depth * 14 };
        if (e.type === "tree")
          return (
            <li key={e.sha + e.name} role="treeitem" aria-expanded={!!open[e.name]}>
              <button type="button" className="rb-row" style={pad} onClick={() => setOpen((o) => ({ ...o, [e.name]: !o[e.name] }))}>
                {open[e.name] ? <IconChevron size={12} /> : <IconChevronStart size={12} />}
                <IconFolder size={13} />
                <bdi dir="ltr">{e.name}</bdi>
              </button>
              {open[e.name] && <TreeDir ctx={props.ctx} sha={e.sha} path={p} depth={props.depth + 1} picked={props.picked} onPick={props.onPick} />}
            </li>
          );
        if (e.type === "commit")
          return (
            <li key={e.sha + e.name} role="treeitem" className="rb-row muted" style={pad} title="وحدة فرعية (submodule)">
              <IconFolder size={13} />
              <bdi dir="ltr">{e.name}</bdi>
              <span className="mono small-text">@{e.sha.slice(0, 7)}</span>
            </li>
          );
        return (
          <li key={e.sha + e.name} role="treeitem" aria-selected={props.picked?.path === p}>
            <button type="button" className={`rb-row ${props.picked?.path === p ? "on" : ""}`} style={pad} onClick={() => props.onPick({ path: p, sha: e.sha, ...(e.size !== undefined ? { size: e.size } : {}) })}>
              <span className="rb-indent" />
              <IconFile size={13} />
              <bdi dir="ltr">{e.name}</bdi>
            </button>
          </li>
        );
      })}
      {data.truncated && <li className="muted small-text rb-row">القائمة مقطوعة (مجلد كبير).</li>}
    </ul>
  );
}

function FileView(props: { ctx: Ctx; file: Picked; htmlUrl: string; branch: string }) {
  const { data, error, loading, retry } = useBrowse(props.ctx, "blob", props.file.sha);
  const link = `${props.htmlUrl}/blob/${encodeURIComponent(props.branch)}/${props.file.path.split("/").map(encodeURIComponent).join("/")}`;
  return (
    <section className="rb-file" aria-label={props.file.path}>
      <header className="rb-file-head">
        <bdi dir="ltr" className="mono">
          {props.file.path}
        </bdi>
        {data && <span className="muted small-text">{sizeLabel(data.size)}</span>}
        <a className="btn small push" href={link} target="_blank" rel="noopener noreferrer">
          على GitHub
        </a>
      </header>
      {error ? (
        <Problem error={error} onRetry={retry} />
      ) : loading || !data ? (
        <p className="muted rb-loading">جارٍ التحميل…</p>
      ) : data.tooLarge ? (
        <p className="muted rb-empty">الملف أكبر من 256 كيلوبايت ({sizeLabel(data.size)})؛ افتحه على GitHub.</p>
      ) : data.binary ? (
        <p className="muted rb-empty">ملف ثنائي ({sizeLabel(data.size)})؛ ما يتعرض كنص.</p>
      ) : (
        <pre className="rb-code" dir="ltr">
          <code>{data.text}</code>
        </pre>
      )}
    </section>
  );
}

function Commits(props: { ctx: Ctx; sha: string; now: number }) {
  const { data, error, loading, retry } = useBrowse(props.ctx, "commits", props.sha);
  if (error) return <Problem error={error} onRetry={retry} />;
  if (loading || !data) return <p className="muted rb-loading">جارٍ التحميل…</p>;
  if (!data.commits.length) return <p className="muted rb-empty">ما فيه commits.</p>;
  return (
    <ol className="rb-list">
      {data.commits.map((c) => (
        <li key={c.sha}>
          <a href={c.url || undefined} target="_blank" rel="noopener noreferrer" className="rb-item">
            <span className="rb-title" dir="auto">
              {c.message || "(بدون رسالة)"}
            </span>
            <span className="muted small-text">
              <bdi dir="ltr" className="mono">
                {c.sha.slice(0, 7)}
              </bdi>{" "}
              · <bdi dir="ltr">{c.author}</bdi> · {c.date ? agoLabel(c.date, props.now) : ""}
            </span>
          </a>
        </li>
      ))}
    </ol>
  );
}

function Pulls(props: { data?: Of<"pulls">; error?: string; loading: boolean; retry: () => void; now: number }) {
  if (props.error) return <Problem error={props.error} onRetry={props.retry} />;
  if (props.loading || !props.data) return <p className="muted rb-loading">جارٍ التحميل…</p>;
  if (!props.data.pulls.length) return <p className="muted rb-empty">ما فيه PRs مفتوحة.</p>;
  return (
    <ol className="rb-list">
      {props.data.pulls.map((p) => (
        <li key={p.number}>
          <a href={p.url} target="_blank" rel="noopener noreferrer" className="rb-item">
            <span className="rb-title" dir="auto">
              <IconPullRequest size={13} /> #{p.number} {p.title}
              {p.draft && <span className="badge tone-neutral">مسودة</span>}
            </span>
            <span className="muted small-text">
              <bdi dir="ltr">{p.author}</bdi> · <bdi dir="ltr" className="mono">{p.head}</bdi> · آخر تحديث {agoLabel(p.updatedAt, props.now)}
            </span>
          </a>
        </li>
      ))}
    </ol>
  );
}

type Tab = "files" | "commits" | "pulls";

/** تصفح مستودع GitHub عن بعد بدون نسخ (قراءة فقط): الفرع، الملفات، آخر commits، PRs المفتوحة */
export function RemoteBrowser(props: { slug: string; repo?: GithubRemoteRepo; browse: Record<string, BrowseEntry>; connected: boolean; send: Send; onBack: () => void }) {
  const ctx: Ctx = { repo: props.slug, browse: props.browse, connected: props.connected, send: props.send };
  const branches = useBrowse(ctx, "branches", undefined);
  const pulls = useBrowse(ctx, "pulls", undefined);
  const [branch, setBranch] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("files");
  const [file, setFile] = useState<Picked | null>(null);
  const [now] = useState(() => Date.now());

  const list = useMemo(() => branches.data?.branches ?? [], [branches.data]);
  const current = list.find((b) => b.name === branch) ?? list.find((b) => b.name === props.repo?.defaultBranch) ?? list[0];
  // تغيير الفرع يقفل الملف المفتوح (ممكن ما يكون موجوداً في الفرع الثاني)
  useEffect(() => setFile(null), [current?.sha]);
  const htmlUrl = props.repo?.htmlUrl ?? `https://github.com/${props.slug}`;

  return (
    <div className="page rb-page">
      <div className="rb-top">
        <button type="button" className="btn small" onClick={props.onBack}>
          رجوع للمشاريع
        </button>
        <h1 className="rb-name">
          <bdi dir="ltr">{props.slug}</bdi>
        </h1>
        {props.repo && <span className="badge tone-neutral">{props.repo.isPrivate ? "خاص" : "عام"}</span>}
        <span className="badge tone-neutral">قراءة فقط · بدون نسخ</span>
        <label className="rb-branch">
          <IconBranch size={13} />
          <span className="sr-only">الفرع</span>
          <select value={current?.name ?? ""} disabled={!list.length} onChange={(e) => setBranch(e.target.value)} aria-label="الفرع" dir="ltr">
            {list.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <a className="btn small push" href={htmlUrl} target="_blank" rel="noopener noreferrer">
          فتح على GitHub
        </a>
      </div>
      {props.repo?.description && <p className="muted rb-desc">{props.repo.description}</p>}
      {branches.error && <Problem error={branches.error} onRetry={branches.retry} />}
      {branches.data?.truncated && <p className="muted small-text">قائمة الفروع مقطوعة عند 500 فرع.</p>}

      <div className="tabs" role="tablist" aria-label="أقسام المستودع">
        {(
          [
            ["files", "الملفات"],
            ["commits", "آخر commits"],
            ["pulls", `PRs مفتوحة${pulls.data ? ` (${pulls.data.pulls.length})` : ""}`],
          ] as const
        ).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={`tab ${tab === id ? "on" : ""}`} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>

      {!current ? (
        branches.loading ? <p className="muted rb-loading">جارٍ تحميل الفروع…</p> : !branches.error && <p className="muted rb-empty">المستودع فاضي (ما فيه فروع).</p>
      ) : tab === "files" ? (
        <div className="rb-split">
          <nav className="card rb-side" aria-label="الملفات">
            <TreeDir key={current.sha} ctx={ctx} sha={current.sha} path="" depth={0} picked={file} onPick={setFile} />
          </nav>
          <div className="card rb-main">{file ? <FileView ctx={ctx} file={file} htmlUrl={htmlUrl} branch={current.name} /> : <p className="muted rb-empty">اختر ملفاً من الشجرة.</p>}</div>
        </div>
      ) : tab === "commits" ? (
        <div className="card rb-main">
          <Commits ctx={ctx} sha={current.sha} now={now} />
        </div>
      ) : (
        <div className="card rb-main">
          <Pulls {...pulls} now={now} />
        </div>
      )}
    </div>
  );
}
