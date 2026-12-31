import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { FileKind } from "@seework/shared";
import { composerText as tx } from "./composerLocale";
import { DocBody } from "./DocView";
import { Modal } from "./Modal";
import { MediaGroup, MediaRev, MediaScope } from "./mediaScope";
import { MediaStore, mediaName, mediaStore, saveFile, type MediaRef, type MediaState } from "./media";
import { Ms } from "./seework/Ms";

export { MediaRev, MediaScope };

const sizeText = (bytes: number) => `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;

const fileSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`);

/** العنصر قرب يظهر على الشاشة: الصور القديمة في محادثة طويلة ما تتحمّل لين توصل لها */
function useNear() {
  const ref = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near || !ref.current) return;
    if (typeof IntersectionObserver === "undefined") return setNear(true);
    const io = new IntersectionObserver((seen) => seen.some((x) => x.isIntersecting) && setNear(true), { rootMargin: "600px 0px" });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [near]);
  return [ref, near] as const;
}

/** صورة أو فيديو في المحادثة: مصغّرة تنفتح بالضغط، والفيديو يشتغل مكانه. كله span عشان يصلح داخل فقرة */
export function MediaView({ media, alt, caption }: { media: MediaRef; alt?: string; /** اسم الملف تحتها */ caption?: boolean }) {
  const scope = useContext(MediaScope);
  const [ref, near] = useNear();
  const [zoom, setZoom] = useState(false);
  const { path, rev, kind, quiet } = media;
  const sessionId = scope?.sessionId ?? "";
  const key = MediaStore.key(sessionId, path, rev);
  const send = scope?.send;
  useEffect(() => {
    if (near && send) return mediaStore.use(send, sessionId, path, rev);
  }, [near, send, sessionId, path, rev]);
  const read = () => mediaStore.get(key);
  const now = useSyncExternalStore(mediaStore.subscribe, read, read);
  if (!scope) return null;
  const name = mediaName(path) || (kind === "video" ? tx("فيديو", "Video") : tx("صورة", "Image"));
  const label = alt || name;
  const started = now && !(now.state === "loading" && now.percent === 0);
  // مذكور في النص بس: ما نحجز له مكاناً لين نعرف إنه موجود
  if (quiet && (!started || now.state === "missing")) return <span ref={ref} className="media-probe" />;
  if (kind !== "image" && kind !== "video") return <span ref={ref} className="media-file-slot"><FileCard name={name} path={path} kind={kind} now={now} onWant={() => mediaStore.want(key)} /></span>;
  const saveName = mediaName(path) || `${kind}-${path.slice(-12).replace(/[^\w.]/g, "")}`;
  const saveButton = now?.state === "ready" && (
    <button type="button" className="media-save" aria-label={tx(`تنزيل ${name}`, `Download ${name}`)} title={tx("تنزيل", "Download")} onClick={() => saveFile(now.url, saveName)}>
      <Ms n="download" className="text-icon-xl" />
    </button>
  );
  let body: React.ReactNode;
  if (now?.state === "ready") {
    body = kind === "video"
      ? <video src={now.url} controls playsInline preload="metadata" aria-label={label} onLoadedMetadata={scope.onGrow} />
      : (
        <button type="button" className="media-open" aria-label={tx(`كبّر الصورة: ${label}`, `Enlarge image: ${label}`)} onClick={() => setZoom(true)}>
          <img src={now.url} alt={label} onLoad={scope.onGrow} />
        </button>
      );
  } else if (now?.state === "held" || now?.state === "failed") {
    body = (
      <button type="button" className="btn small" onClick={() => mediaStore.want(key)}>
        {now.state === "held" ? tx(`شغّل الفيديو (${sizeText(now.size)})`, `Play video (${sizeText(now.size)})`) : tx("لم يُحمَّل. حاول مرة أخرى", "Couldn’t load. Try again")}
      </button>
    );
  } else if (now?.state === "missing") body = <span className="media-note">{tx("الملف لم يعد موجوداً", "The file no longer exists")}</span>;
  else if (now?.state === "large") body = <span className="media-note">{tx(`أكبر مما يمكن عرضه هنا (${sizeText(now.size)})`, `Too large to show here (${sizeText(now.size)})`)}</span>;
  else body = <span className="media-note" role="status" dir="auto">{kind === "video" ? tx("جارٍ تحميل الفيديو…", "Loading video…") : tx("جارٍ تحميل الصورة…", "Loading image…")}{now?.state === "loading" && now.percent > 0 && <bdi className="mono" dir="ltr"> {now.percent}%</bdi>}</span>;
  return (
    <span ref={ref} className={`media-item ${now?.state === "ready" ? "ready" : ""}`} data-media={kind}>
      {body}
      {saveButton}
      {(caption || now?.state !== "ready") && mediaName(path) && <bdi className="media-name mono" dir="ltr" title={path}>{name}</bdi>}
      {zoom && now?.state === "ready" && (
        <ImageViewer first={media} onClose={() => setZoom(false)} />
      )}
    </span>
  );
}

/** الصورة كبيرة: ضغطة تعرضها بحجمها الحقيقي، والأسهم تتنقل بين صور نفس الدور */
function ImageViewer({ first, onClose }: { first: MediaRef; onClose: () => void }) {
  const scope = useContext(MediaScope)!;
  const all = useContext(MediaGroup);
  // صورة مذكورة وما انلقت ما لها مكان في التنقل. نحسبها وقت الفتح، فالترتيب ما يتغيّر والنافذة مفتوحة
  const [group] = useState(() => all.filter((m) => m.kind === "image" && mediaStore.get(MediaStore.key(scope.sessionId, m.path, m.rev))?.state !== "missing"));
  const list = group.some((m) => m.path === first.path && m.rev === first.rev) ? group : [first];
  const [at, setAt] = useState(() => Math.max(0, list.findIndex((m) => m.path === first.path && m.rev === first.rev)));
  const [real, setReal] = useState(false);
  const media = list[at] ?? first;
  const key = MediaStore.key(scope.sessionId, media.path, media.rev);
  useEffect(() => mediaStore.use(scope.send, scope.sessionId, media.path, media.rev), [scope.send, scope.sessionId, media.path, media.rev]);
  const read = () => mediaStore.get(key);
  const now = useSyncExternalStore(mediaStore.subscribe, read, read);
  const name = mediaName(media.path) || tx("صورة", "Image");
  const go = (by: number) => {
    setReal(false);
    setAt((i) => Math.min(list.length - 1, Math.max(0, i + by)));
  };
  useEffect(() => {
    if (list.length < 2) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      e.preventDefault();
      // السهم يمشي مع اتجاه الواجهة: في العربي التالية على اليسار
      go((e.key === "ArrowLeft") === (document.documentElement.dir !== "ltr") ? 1 : -1);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [list.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const url = now?.state === "ready" ? now.url : null;
  const nav = list.length > 1 && (
    <span className="media-nav">
      <button type="button" className="btn small" disabled={at === 0} onClick={() => go(-1)}>{tx("السابقة", "Previous")}</button>
      <bdi dir="ltr" role="status">{at + 1} / {list.length}</bdi>
      <button type="button" className="btn small" disabled={at === list.length - 1} onClick={() => go(1)}>{tx("التالية", "Next")}</button>
    </span>
  );
  const save = url && <button type="button" className="media-save" aria-label={tx(`تنزيل ${name}`, `Download ${name}`)} title={tx("تنزيل", "Download")} onClick={() => saveFile(url, name)}><Ms n="download" className="text-icon-xl" /></button>;
  return (
    <Modal title={name} onClose={onClose} className={`media-zoom${real ? " real" : ""}`} actions={<>{nav}{save}</>}>
      {url ? (
        <button type="button" className="media-real" aria-pressed={real} title={real ? tx("بحجم النافذة", "Fit to the window") : tx("بحجمها الحقيقي", "Actual size")} onClick={() => setReal(!real)}>
          <img src={url} alt={name} onLoad={(e) => e.currentTarget.style.setProperty("--ar", String(e.currentTarget.naturalWidth / (e.currentTarget.naturalHeight || 1) || 1))} />
        </button>
      ) : <p className="muted" role="status">{!now || now.state === "loading" ? tx("جارٍ تحميل الصورة…", "Loading image…") : now.state === "missing" ? tx("لم نعثر على الصورة.", "The image wasn’t found.") : tx("تعذّر عرض الصورة هنا.", "The image can’t be shown here.")}</p>}
    </Modal>
  );
}

const FILE_ICON = { pdf: "description", text: "description", audio: "play_arrow", file: "inventory_2" } as const;

/** ملف سلّمه الوكيل: اسمه وحجمه، وتستعرضه هنا لو نقدر نعرضه، وتنزّله */
function FileCard({ name, path, kind, now, onWant }: { name: string; path: string; kind: FileKind; now: MediaState | undefined; onWant: () => void }) {
  const [open, setOpen] = useState(false);
  /** ملف كبير انضغط زره قبل ما يتحمّل: الزر يكمّل لحاله بعد التحميل */
  const [after, setAfter] = useState<"open" | "save" | null>(null);
  const url = now?.state === "ready" ? now.url : null;
  const viewable = kind === "pdf" || kind === "text";
  const act = (what: "open" | "save") => {
    if (!url) {
      setAfter(what);
      onWant();
    } else if (what === "save") saveFile(url, name);
    else setOpen(true);
  };
  useEffect(() => {
    if (!url || !after) return;
    setAfter(null);
    if (after === "save") saveFile(url, name);
    else setOpen(true);
  }, [url, after, name]);
  const size = now && "size" in now ? now.size : null;
  const gone = now?.state === "missing" ? tx("الملف لم يعد موجوداً", "The file no longer exists") : now?.state === "large" ? tx("أكبر من الحد الذي يُنقل هنا", "Too large to transfer here") : null;
  const loading = now?.state === "loading" || !now;
  const save = (
    <button type="button" className="media-save" disabled={!!gone || loading} aria-label={tx(`تنزيل ${name}`, `Download ${name}`)} title={tx("تنزيل", "Download")} onClick={() => act("save")}>
      <Ms n="download" className="text-icon-xl" />
    </button>
  );
  const facts = (
    <>
      <Ms n={FILE_ICON[kind as keyof typeof FILE_ICON] ?? "description"} className="text-icon-2xl" />
      <span className="media-file-text">
        <bdi title={path}>{name}</bdi>
        <small role="status">{gone ?? (loading ? tx("تحميل…", "Loading…") : now?.state === "failed" ? tx("لم يُحمَّل. اضغط لتحاول مرة أخرى", "Couldn’t load. Select to try again") : size !== null ? <bdi dir="ltr">{fileSize(size)}</bdi> : "")}</small>
      </span>
    </>
  );
  return (
    <span className="media-file" data-kind={kind}>
      {viewable && !gone ? <button type="button" className="media-file-open" disabled={loading} aria-label={tx(`عرض ${name}`, `View ${name}`)} onClick={() => act("open")}>{facts}</button> : <span className="media-file-open">{facts}</span>}
      {kind === "audio" && url && <audio src={url} controls preload="metadata" aria-label={name} />}
      {save}
      {open && url && (
        <Modal title={name} onClose={() => setOpen(false)} className="media-doc" actions={save}>
          {kind === "pdf" ? <iframe src={url} title={name} /> : <div className="doc-body"><DocBody url={url} path={path} /></div>}
        </Modal>
      )}
    </span>
  );
}

/** أكثر من كذا تنفتح بضغطة */
export const MEDIA_SHOWN = 6;

/** صور وفيديوهات الدور تحت الرد */
export function MediaGrid({ items }: { items: MediaRef[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, MEDIA_SHOWN);
  return (
    <MediaGroup.Provider value={items}><div className="media-grid">
      {shown.map((m) => <MediaView key={`${m.rev}|${m.path}`} media={m} caption />)}
      {shown.length < items.length && <button type="button" className="btn small media-more" onClick={() => setAll(true)}>{tx("اعرض البقية", "Show the rest")}</button>}
    </div></MediaGroup.Provider>
  );
}
