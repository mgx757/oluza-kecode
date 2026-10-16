import { useEffect, useState } from "react";
import type { DirListing } from "./useServer";
import { IconDrive, IconFolder, IconUp } from "./icons";
import { Modal } from "./Modal";

/**
 * المتصفح ما يقدر يعطينا المسار الكامل لمجلد يختاره المستخدم (لأسباب أمنية)،
 * فنتصفح المجلدات من الخادم المحلي بدلاً من ذلك. في نسخة Electron نستبدله بنافذة النظام.
 */
export function FolderPicker(props: {
  open: boolean;
  initialPath?: string;
  listing: DirListing | null;
  requestList: (path?: string) => void;
  onChoose: (path: string) => void;
  onClose: () => void;
  chooseLabel?: string;
}) {
  const { open, initialPath, listing, requestList, onChoose, onClose } = props;
  const [typed, setTyped] = useState("");

  useEffect(() => {
    if (open) requestList(initialPath || undefined);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (listing) setTyped(listing.path);
  }, [listing?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;
  const atRoots = listing?.path === "";

  return (
    <Modal title="اختر مجلد المشروع" onClose={onClose} className="folder-picker">
      <form
        className="path-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (typed.trim()) requestList(typed.trim());
        }}
      >
        <button
          type="button"
          className="icon-btn outline"
          title="المجلد الأعلى"
          aria-label="المجلد الأعلى"
          disabled={listing?.parent == null}
          onClick={() => listing?.parent != null && requestList(listing.parent)}
        >
          <IconUp />
        </button>
        <input className="input mono" aria-label="مسار المجلد" dir="ltr" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={atRoots ? "الأقراص" : ""} spellCheck={false} />
      </form>

      <div className="dir-list">
        {!listing && <div className="dir-empty">جاري التحميل…</div>}
        {listing?.error && <div className="dir-empty error-text">{listing.error}</div>}
        {listing && !listing.error && listing.entries.length === 0 && <div className="dir-empty">لا توجد مجلدات فرعية هنا</div>}
        {listing?.entries.map((d) => (
          <button type="button" key={d.path} className="dir-item" onClick={() => requestList(d.path)} onDoubleClick={() => onChoose(d.path)} title={d.path}>
            {atRoots ? <IconDrive /> : <IconFolder />}
            <span dir="auto">{d.name}</span>
          </button>
        ))}
      </div>

      <footer className="modal-foot">
        <span className="picked" title={listing?.path}>
          <bdi dir="ltr">{listing?.path || "—"}</bdi>
        </span>
        <button type="button" className="btn" onClick={onClose}>
          إلغاء
        </button>
        <button type="button" className="btn primary" disabled={!listing?.path || !!listing.error} onClick={() => listing?.path && onChoose(listing.path)}>
          {props.chooseLabel ?? "اختيار هذا المجلد"}
        </button>
      </footer>
    </Modal>
  );
}
