/**
 * صور الجوال قبل الرفع (الوصول البعيد): نصغّرها لأقصى بُعد 2048px ونعيد ترميزها JPEG.
 * إعادة الرسم على canvas ما تنقل أي بيانات وصفية، فـ EXIF (الموقع، الجهاز، الوقت) يروح مع الترميز.
 * الاتجاه من EXIF يتطبّق على البكسلات قبل ما يروح، فالصورة ما تنقلب.
 */
import { composerText as tx } from "./composerLocale";

export const REMOTE_IMAGE_MAX_DIM = 2048;
export const REMOTE_JPEG_QUALITY = 0.85;

/** صور نقطية ممكن فيها EXIF. GIF (حركة) وSVG (نص) ما ننلمسهم */
const SHRINKABLE = /^image\/(jpeg|pjpeg|png|webp|heic|heif|avif|bmp)$/i;

export const isShrinkable = (mime: string) => SHRINKABLE.test(mime);

/** المقاس داخل max×max بنفس النسبة؛ ما نكبّر الصغيرة */
export function fitWithin(width: number, height: number, max = REMOTE_IMAGE_MAX_DIM): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** يفك الصورة ويرسمها بالمقاس الجديد ويرجّع JPEG */
export type ImageCodec = (file: Blob, maxDim: number, quality: number) => Promise<Blob>;

/** الاسم بامتداد .jpg (image.HEIC ← image.jpg) */
export function jpegName(name: string): string {
  const base = name.replace(/\.[^./\\]*$/, "");
  return `${base || "image"}.jpg`;
}

/**
 * الصورة جاهزة للرفع من الجوال: مصغّرة وJPEG وبدون EXIF. الملفات الثانية ترجع كما هي.
 * فشل الفك (صيغة ما يعرفها المتصفح) يرمي: ما نرفع الأصل لأنه ممكن فيه الموقع
 */
export async function shrinkForUpload(file: File, codec: ImageCodec = browserCodec): Promise<File> {
  if (!isShrinkable(file.type)) return file;
  const blob = await codec(file, REMOTE_IMAGE_MAX_DIM, REMOTE_JPEG_QUALITY);
  return new File([blob], jpegName(file.name), { type: "image/jpeg", lastModified: file.lastModified });
}

type Drawable = CanvasImageSource & { width: number; height: number };

/** createImageBitmap يطبّق اتجاه EXIF؛ لو ما دعم الصيغة (HEIC في بعض المتصفحات) نجرب <img> */
async function decode(file: Blob): Promise<{ image: Drawable; release: () => void }> {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    return { image: bmp, release: () => bmp.close() };
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      // <img> برا الصفحة: width وheight = المقاس الطبيعي
      return { image: img, release: () => URL.revokeObjectURL(url) };
    } catch (err) {
      URL.revokeObjectURL(url);
      throw err;
    }
  }
}

export const browserCodec: ImageCodec = async (file, maxDim, quality) => {
  const { image, release } = await decode(file);
  try {
    const { width, height } = fitWithin(image.width, image.height, maxDim);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error(tx("canvas غير متاح", "Canvas is unavailable"));
    // JPEG بدون شفافية: الشفاف يصير أبيض بدل أسود
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(image, 0, 0, width, height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error(tx("تعذّر ترميز الصورة", "Couldn't encode the image")))), "image/jpeg", quality));
  } finally {
    release();
  }
};

/**
 * ملفات مختارة على الجوال: الصور تتصغّر أول، وبعدها حد الرسالة (maxBytes، مجموع المرفقات مثل ما يفحصه الخادم)
 * على الحجم بعد التصغير. usedBytes = المرفقات اللي في الرسالة قبلها
 */
export async function prepareRemoteFiles(files: File[], usedBytes: number, maxBytes: number, codec: ImageCodec = browserCodec): Promise<{ ok: File[]; tooBig: string[]; failed: string[] }> {
  const ok: File[] = [];
  const tooBig: string[] = [];
  const failed: string[] = [];
  let total = usedBytes;
  for (const f of files) {
    let ready: File;
    try {
      ready = await shrinkForUpload(f, codec);
    } catch {
      failed.push(f.name);
      continue;
    }
    if (total + ready.size > maxBytes) {
      tooBig.push(f.name);
      continue;
    }
    total += ready.size;
    ok.push(ready);
  }
  return { ok, tooBig, failed };
}
