import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangedFile } from "@kecode/shared";
import { DiffView } from "./DiffView";
import { EngineLogo } from "./engineLogos";
import { IconChevron, IconWarn } from "./icons";
import { CHANGE_MARK, CHANGE_NAME, fileHash, parseViewed, sideBySide, splitPath, viewedKey, type FileEntry, type SideCell, type ViewedMap } from "./reviewModel";
import { engineName, lsGet, lsSet, num } from "./sessionUi";

/** «شوهد» لكل ملف في جلسة، محفوظ مع بصمة diff الملف: يرجع «ما شوهد» لما يتغيّر الملف */
export function useViewed(sessionId: string, files: readonly { path: string; status: string; before: string; after: string; binary?: boolean }[]) {
  const [map, setMap] = useState<ViewedMap>(() => parseViewed(lsGet(viewedKey(sessionId))));
  useEffect(() => setMap(parseViewed(lsGet(viewedKey(sessionId)))), [sessionId]);
  const hashes = useMemo(() => new Map(files.map((f) => [f.path, fileHash(f)])), [files]);
  const isViewed = useCallback((path: string) => !!map[path] && map[path] === hashes.get(path), [map, hashes]);
  const toggle = useCallback(
    (path: string) => {
      const h = hashes.get(path);
      if (!h) return;
      setMap((m) => {
        const next: ViewedMap = {};
        // نحفظ فقط ملفات الـ diff الحالي (القديم ينمسح)
        for (const [p, v] of Object.entries(m)) if (hashes.has(p) && p !== path) next[p] = v;
        if (m[path] !== h) next[path] = h;
        lsSet(viewedKey(sessionId), JSON.stringify(next));
        return next;
      });
    },
    [hashes, sessionId],
  );
  const count = useMemo(() => files.filter((f) => isViewed(f.path)).length, [files, isViewed]);
  return { isViewed, toggle, count, total: files.length };
}
export type Viewed = ReturnType<typeof useViewed>;

/** عمود الملفات (240px): «شوهد N/M»، وكل ملف بعلامة A/M/D واسمه (المسار في التلميح) و+/− وتنبيه الجلسات المتعددة و«شوهد» */
export function FilesColumn(props: {
  sessionId: string;
  entries: FileEntry[];
  stats: Map<string, { added: number; removed: number } | null>;
  current: string | null;
  viewed: Viewed;
  status: "loading" | "none" | "empty" | "filtered" | "ok";
  onPick: (path: string) => void;
  onPeer: (sessionId: string, path: string) => void;
}) {
  const { viewed } = props;
  const pct = viewed.total ? Math.round((viewed.count / viewed.total) * 100) : 0;
  return (
    <aside className="rv-files" aria-label="الملفات">
      {viewed.total > 0 && (
        <div className="rv-progress">
          <span className="rv-progress-label">
            شوهد{" "}
            <bdi dir="ltr">
              {num(viewed.count)}/{num(viewed.total)}
            </bdi>
          </span>
          <span className="rv-progress-bar" role="progressbar" aria-label="الملفات اللي شوهدت" aria-valuemin={0} aria-valuemax={viewed.total} aria-valuenow={viewed.count}>
            <span style={{ inlineSize: `${pct}%` }} />
          </span>
          <span className="rv-kbd-hint" title="J/K: الملف التالي/السابق · V: شوهد">
            <kbd>J</kbd>
            <kbd>K</kbd>
            <kbd>V</kbd>
          </span>
        </div>
      )}
      {props.status !== "ok" ? (
        <p className="muted rv-files-note">{props.status === "loading" ? "جاري التحميل…" : props.status === "filtered" ? "ما فيه ملفات تطابق التخصيص." : props.status === "empty" ? "ما فيه تغييرات بعد." : "—"}</p>
      ) : (
        <ul className="rv-file-list" role="list">
          {props.entries.map((f) => {
            const st = f.own ? props.stats.get(f.path) : null;
            const { base, dir } = splitPath(f.path);
            const current = f.own && props.current === f.path;
            const seen = f.own && viewed.isViewed(f.path);
            const shared = f.sessions.length > 1;
            const others = f.sessions.filter((x) => x.sessionId !== props.sessionId);
            return (
              <li key={`${f.sessionId}:${f.path}`} className={`rv-file-row ${seen ? "seen" : ""} ${f.own ? "" : "peer"}`}>
                <button
                  type="button"
                  className="rv-file"
                  data-path={f.own ? f.path : undefined}
                  aria-current={current ? "true" : undefined}
                  title={f.own ? f.path : `${f.path} — من جلسة ثانية (${engineName(f.engine)}): افتح مراجعتها`}
                  onClick={() => (f.own ? props.onPick(f.path) : props.onPeer(f.sessionId, f.path))}
                >
                  <span className={`file-letter ${f.status}`} aria-label={CHANGE_NAME[f.status]}>
                    {CHANGE_MARK[f.status]}
                  </span>
                  <span className="rv-file-name mono" dir="ltr">
                    <span className="rv-file-base">{base}</span>
                    {dir && <span className="rv-file-dir">{dir}</span>}
                  </span>
                  {shared && (
                    <span className="rv-file-warn" role="img" aria-label={`تعدّله ${num(f.sessions.length)} جلسات`} title={`تعدّله أيضاً: ${others.map((x) => `${engineName(x.engine)} (${CHANGE_NAME[x.status]})`).join("، ")}`}>
                      <IconWarn size={13} />
                    </span>
                  )}
                  {!f.own && (
                    <span className="rv-file-engine" title={engineName(f.engine)}>
                      <EngineLogo engine={f.engine} size={12} />
                    </span>
                  )}
                  {st && (
                    <span className="diff-stats" dir="ltr">
                      <span className="plus">+{st.added}</span> <span className="minus">−{st.removed}</span>
                    </span>
                  )}
                </button>
                {f.own && (
                  <label className="rv-seen" title={seen ? "شوهد (V)" : "علّمه «شوهد» (V)"}>
                    <input type="checkbox" checked={seen} aria-label={`شوهد: ${f.path}`} onChange={() => viewed.toggle(f.path)} />
                  </label>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}

/** العرض الجانبي: القديم ثم الجديد (الكود LTR)، والفجوات المطوية تنفتح بـ«عرض N سطر» */
export function SideBySide({ before, after }: { before: string; after: string }) {
  const rows = useMemo(() => sideBySide(before, after), [before, after]);
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
  const line = (r: { left?: SideCell; right?: SideCell }, key: string) => (
    <div key={key} className="rv-side-row">
      {[r.left, r.right].map((c, k) => (
        <div key={k} className={`rv-cell ${c ? c.type : "empty"}`}>
          <span className="ln">{c?.no ?? ""}</span>
          <code>{c ? c.text || " " : ""}</code>
        </div>
      ))}
    </div>
  );
  return (
    <div className="diff-body rv-side-diff" dir="ltr">
      {rows.map((r, i) =>
        r.kind === "line" ? (
          line(r, String(i))
        ) : open.has(i) ? (
          r.rows.map((x, j) => line(x, `${i}.${j}`))
        ) : (
          <button key={i} type="button" className="diff-gap diff-gap-btn" dir="rtl" onClick={() => setOpen((o) => new Set(o).add(i))}>
            ⋯ عرض {num(r.count)} سطر
          </button>
        ),
      )}
    </div>
  );
}

type DiffFile = { path: string; status: ChangedFile["status"]; before: string; after: string; binary?: boolean; truncated?: boolean };

/**
 * الـ diff: ملفات الجلسة تحت بعض، لكل ملف رأس لاصق (المسار و+/− و«شوهد»)؛ الملف اللي شوهد ينطوي.
 * الاختيار من العمود (أو J/K) يمرّر لملفه، والتمرير يحدّث الملف الحالي.
 */
export function DiffStack(props: {
  sessionId: string;
  files: DiffFile[];
  entries: FileEntry[];
  stats: Map<string, { added: number; removed: number } | null>;
  mode: "unified" | "split";
  viewed: Viewed;
  current: string | null;
  /** يتغيّر لما المستخدم يختار ملفاً (نمرّر له) */
  jump: { path: string; at: number } | null;
  onCurrent: (path: string) => void;
  onPeer: (sessionId: string, path: string) => void;
  empty: string;
}) {
  const ref = useRef<HTMLElement>(null);
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  useEffect(() => setOpened({}), [props.sessionId]);
  const isOpen = (p: string) => opened[p] ?? !props.viewed.isViewed(p);
  const shared = useMemo(() => new Map(props.entries.filter((e) => e.own).map((e) => [e.path, e.sessions.filter((x) => x.sessionId !== props.sessionId)])), [props.entries, props.sessionId]);

  // اختيار ملف: نمرّر لرأسه (ونفتحه لو كان مطوياً)
  useEffect(() => {
    const j = props.jump;
    if (!j) return;
    setOpened((o) => (isOpen(j.path) ? o : { ...o, [j.path]: true }));
    requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>(`.rv-dfile[data-path="${CSS.escape(j.path)}"]`)?.scrollIntoView({ block: "start" }));
  }, [props.jump?.at]); // eslint-disable-line react-hooks/exhaustive-deps

  // التمرير يحدّث الملف الحالي (أول ملف ما خلص فوق حافة المنطقة)
  const frame = useRef(0);
  const onScroll = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const box = ref.current;
      if (!box) return;
      const top = box.getBoundingClientRect().top + 8;
      let cur: string | null = null;
      for (const el of box.querySelectorAll<HTMLElement>(".rv-dfile")) {
        if (el.getBoundingClientRect().bottom > top) {
          cur = el.dataset.path ?? null;
          break;
        }
      }
      if (cur && cur !== props.current) props.onCurrent(cur);
    });
  };

  const toggleSeen = (p: string) => {
    const was = props.viewed.isViewed(p);
    props.viewed.toggle(p);
    // «شوهد» يطوي الملف، وإلغاؤه يفتحه
    setOpened((o) => {
      const n = { ...o };
      delete n[p];
      return was ? { ...n, [p]: true } : n;
    });
  };

  return (
    <section className="rv-diff" aria-label="الفرق" ref={ref} onScroll={onScroll}>
      {!props.files.length ? (
        <p className="muted rv-files-note">{props.empty}</p>
      ) : (
        props.files.map((f) => {
          const open = isOpen(f.path);
          const seen = props.viewed.isViewed(f.path);
          const st = props.stats.get(f.path);
          const others = shared.get(f.path) ?? [];
          const bodyId = `rv-df-${f.path}`;
          return (
            <article key={f.path} className={`rv-dfile ${open ? "open" : ""} ${seen ? "seen" : ""} ${props.current === f.path ? "current" : ""}`} data-path={f.path} aria-label={f.path}>
              <header className="rv-dfile-head">
                <button type="button" className="rv-dfile-toggle" aria-expanded={open} aria-controls={bodyId} aria-label={open ? `طي ${f.path}` : `فتح ${f.path}`} onClick={() => setOpened((o) => ({ ...o, [f.path]: !open }))}>
                  <IconChevron size={14} />
                </button>
                <span className={`file-letter ${f.status}`} aria-label={CHANGE_NAME[f.status]}>
                  {CHANGE_MARK[f.status]}
                </span>
                <span className="rv-dfile-path path-end mono" dir="rtl" title={f.path}>
                  <bdi dir="ltr">{f.path}</bdi>
                </span>
                {st && (
                  <span className="diff-stats" dir="ltr">
                    <span className="plus">+{num(st.added)}</span> <span className="minus">−{num(st.removed)}</span>
                  </span>
                )}
                {others.length > 0 && (
                  <span className="rv-dfile-peers" aria-label="جلسات ثانية تعدّل نفس الملف">
                    <span className="rv-file-warn" aria-hidden="true">
                      <IconWarn size={13} />
                    </span>
                    {others.map((x) => (
                      <button key={x.sessionId} type="button" className="chip-btn" title={`افتح diff هذي الجلسة (${CHANGE_NAME[x.status]})`} onClick={() => props.onPeer(x.sessionId, f.path)}>
                        {engineName(x.engine)} {CHANGE_MARK[x.status]}
                      </button>
                    ))}
                  </span>
                )}
                <label className={`rv-dfile-seen ${seen ? "on" : ""}`}>
                  <input type="checkbox" checked={seen} aria-label={`شوهد: ${f.path}`} onChange={() => toggleSeen(f.path)} />
                  <span>شوهد</span>
                </label>
              </header>
              {open && (
                <div className="rv-dfile-body" id={bodyId}>
                  {f.binary ? (
                    <div className="card-note">ملف ثنائي؛ ما نعرض محتواه.</div>
                  ) : f.truncated ? (
                    <div className="card-note">الملف كبير، فما نعرض محتواه هنا. نزّل الـ patch أو افتحه في مساحة العمل.</div>
                  ) : props.mode === "split" ? (
                    <SideBySide before={f.before} after={f.after} />
                  ) : (
                    <DiffView before={f.before} after={f.after} expandable />
                  )}
                </div>
              )}
            </article>
          );
        })
      )}
    </section>
  );
}
