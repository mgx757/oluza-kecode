import { useCallback, useEffect, useMemo, useState } from "react";
import { EngineLogo } from "./engineLogos";
import { IconWarn } from "./icons";
import { CHANGE_MARK, CHANGE_NAME, fileHash, parseViewed, splitPath, viewedKey, type FileEntry, type ViewedMap } from "./reviewModel";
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
