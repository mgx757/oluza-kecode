/** ملف يرفعه المستخدم مع رسالته؛ المحتوى base64 لأن القناة JSON */
export interface Attachment {
  name: string;
  mime: string;
  dataBase64: string;
}

/* ===== الصور والفيديو في المحادثة ===== */

/** أنواع الملفات اللي تنعرض في المحادثة. SVG ينعرض داخل <img> بس، وسكربتاته ما تشتغل فيها */
export const MEDIA_TYPES: Readonly<Record<string, { kind: "image" | "video"; mime: string }>> = {
  png: { kind: "image", mime: "image/png" },
  jpg: { kind: "image", mime: "image/jpeg" },
  jpeg: { kind: "image", mime: "image/jpeg" },
  gif: { kind: "image", mime: "image/gif" },
  webp: { kind: "image", mime: "image/webp" },
  avif: { kind: "image", mime: "image/avif" },
  bmp: { kind: "image", mime: "image/bmp" },
  svg: { kind: "image", mime: "image/svg+xml" },
  mp4: { kind: "video", mime: "video/mp4" },
  m4v: { kind: "video", mime: "video/mp4" },
  mov: { kind: "video", mime: "video/quicktime" },
  webm: { kind: "video", mime: "video/webm" },
  ogv: { kind: "video", mime: "video/ogg" },
};

/** نوع الملف من امتداده، أو null لو ما ينعرض */
export function mediaType(file: string): { kind: "image" | "video"; mime: string } | null {
  const ext = /\.([a-z0-9]{2,4})$/i.exec(file)?.[1]?.toLowerCase();
  return ext && Object.hasOwn(MEDIA_TYPES, ext) ? MEDIA_TYPES[ext]! : null;
}

export type FileKind = "image" | "video" | "audio" | "pdf" | "text" | "file";

const plain = { kind: "text", mime: "text/plain" } as const;
const binary = { kind: "file", mime: "application/octet-stream" } as const;
/** ملفات غير الصور والفيديو يسلّمها الوكيل. النصي ينقرأ نصاً دايماً (حتى HTML)، والباقي ينحفظ بس */
const FILE_TYPES: Readonly<Record<string, { kind: FileKind; mime: string }>> = {
  pdf: { kind: "pdf", mime: "application/pdf" },
  mp3: { kind: "audio", mime: "audio/mpeg" }, wav: { kind: "audio", mime: "audio/wav" }, m4a: { kind: "audio", mime: "audio/mp4" }, ogg: { kind: "audio", mime: "audio/ogg" }, flac: { kind: "audio", mime: "audio/flac" },
  txt: plain, md: plain, csv: plain, tsv: plain, json: plain, html: plain, htm: plain, xml: plain, yaml: plain, yml: plain, log: plain, srt: plain, vtt: plain, ics: plain,
  doc: binary, docx: binary, xls: binary, xlsx: binary, ppt: binary, pptx: binary, odt: binary, ods: binary, odp: binary, rtf: binary, epub: binary, psd: binary, ai: binary, zip: binary, rar: binary, "7z": binary, tar: binary, gz: binary,
};

/** نوع أي ملف نعرضه أو نحفظه من المحادثة، أو null */
export function fileType(file: string): { kind: FileKind; mime: string } | null {
  const ext = /\.([a-z0-9]{2,5})$/i.exec(file)?.[1]?.toLowerCase();
  return mediaType(file) ?? (ext && Object.hasOwn(FILE_TYPES, ext) ? FILE_TYPES[ext]! : null);
}

/** ملفات كود تنفتح للقراءة لما يضغط المستخدم مسارها في الرد. ما تنحسب من ملفات الدور (fileType)، عشان تعديل الكود ما يملا المحادثة */
const CODE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|css|scss|less|py|rb|php|go|rs|java|kts?|swift|dart|lua|c|cc|cpp|h|hh|hpp|cs|sh|bash|ps1|bat|cmd|sql|toml|ini|gradle|properties|jsonc|mdx)$/i;
export const isCodeFile = (file: string): boolean => CODE_FILE.test(file);

/** أي ملف نقراه للعرض: أنواع المحادثة، وملفات الكود كنص */
export const viewType = (file: string): { kind: FileKind; mime: string } | null => fileType(file) ?? (isCodeFile(file) ? plain : null);

/** أقصى أسماء ملفات في صفحة «الملفات» */
export const MAX_SESSION_FILES = 5000;

/** أكبر ملف ينعرض داخل المحادثة */
export const MAX_MEDIA_BYTES = 200 * 1024 * 1024;
/** حجم الجزء الواحد: صغير عشان ما يعطّل باقي الرسائل على نفس الاتصال */
export const MEDIA_CHUNK_BYTES = 1024 * 1024;
/** بداية مسار صورة رجّعها المحرّك نفسه وحفظها SeeWork مع مرفقات الجلسة (مو ملف في المشروع) */
export const STORED_MEDIA = "seework-media:";

export type MediaChunk =
  | { offset: number; size: number; mime: string; /** يتغيّر لو تغيّر الملف */ rev: string; /** base64 */ data: string }
  | { error: "missing" | "large"; size?: number };

/** حد حجم الملف الواحد المرفوع */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** أقصى عدد مرفقات في الرسالة الواحدة */
export const MAX_ATTACHMENTS = 4;

/** حد الرسالة الواحدة على WebSocket: أقصى مرفقات بعد ترميز base64 (×4/3) + هامش للنص والـ JSON */
export const MAX_MESSAGE_BYTES = Math.ceil((MAX_ATTACHMENTS * MAX_ATTACHMENT_BYTES * 4) / 3) + 1024 * 1024;
