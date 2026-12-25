import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ClientCommand } from "@kecode/shared";
import { composerText as tx } from "./composerLocale";
import { Modal } from "./Modal";
import { MediaStore, mediaName, mediaStore, type MediaRef } from "./media";

/** المحادثة اللي تنعرض فيها الصورة. null = مكان ما يعرض صور (خطة، مهمة): تبقى رابطاً */
export const MediaScope = createContext<{ sessionId: string; send: (cmd: ClientCommand) => boolean | void; /** زاد طول المحادثة */ onGrow?: () => void } | null>(null);

/** إصدار الصور المكتوبة داخل الرد (replyRevs) */
export const MediaRev = createContext("start");

const sizeText = (bytes: number) => `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;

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
        {now.state === "held" ? tx(`شغّل الفيديو (${sizeText(now.size)})`, `Play video (${sizeText(now.size)})`) : tx("ما تحمّل. جرّب مرة ثانية", "Couldn’t load. Try again")}
      </button>
    );
  } else if (now?.state === "missing") body = <span className="media-note">{tx("الملف ما عاد موجوداً", "The file no longer exists")}</span>;
  else if (now?.state === "large") body = <span className="media-note">{tx(`أكبر من اللي ينعرض هنا (${sizeText(now.size)})`, `Too large to show here (${sizeText(now.size)})`)}</span>;
  else body = <span className="media-note" role="status" dir="auto">{kind === "video" ? tx("تحميل الفيديو…", "Loading video…") : tx("تحميل الصورة…", "Loading image…")}{now?.state === "loading" && now.percent > 0 && <bdi className="mono" dir="ltr"> {now.percent}%</bdi>}</span>;
  return (
    <span ref={ref} className={`media-item ${now?.state === "ready" ? "ready" : ""}`} data-media={kind}>
      {body}
      {(caption || now?.state !== "ready") && mediaName(path) && <bdi className="media-name mono" dir="ltr" title={path}>{name}</bdi>}
      {zoom && now?.state === "ready" && (
        <Modal title={label} onClose={() => setZoom(false)} className="media-zoom">
          <img src={now.url} alt={label} />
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
    <div className="media-grid">
      {shown.map((m) => <MediaView key={`${m.rev}|${m.path}`} media={m} caption />)}
      {shown.length < items.length && <button type="button" className="btn small media-more" onClick={() => setAll(true)}>{tx("اعرض الباقي", "Show the rest")}</button>}
    </div>
  );
}
