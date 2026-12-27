import { describe, expect, it } from "vitest";
import { REMOTE_LIMITS } from "@seework/shared";
import { REMOTE_IMAGE_MAX_DIM, REMOTE_JPEG_QUALITY, fitWithin, isShrinkable, jpegName, prepareRemoteFiles, shrinkForUpload, type ImageCodec } from "../src/imageShrink";

/** codec وهمي: يسجّل المقاس المطلوب ويرجّع JPEG بحجم معيّن (بدون أي بايت من الأصل) */
function fakeCodec(outBytes: number) {
  const calls: { maxDim: number; quality: number; size: number }[] = [];
  const codec: ImageCodec = async (file, maxDim, quality) => {
    calls.push({ maxDim, quality, size: file.size });
    return new Blob([new Uint8Array(outBytes).fill(0xff)], { type: "image/jpeg" });
  };
  return { codec, calls };
}

/** JPEG فيه مقطع EXIF بنص GPS (يكفي للتأكد إن الناتج ما ينسخ الأصل) */
const jpegWithExif = (bytes = 5 * 1024 * 1024) => {
  const exif = new TextEncoder().encode("\xff\xd8\xff\xe1Exif\0\0GPSLatitude=24.7136");
  const data = new Uint8Array(bytes);
  data.set(exif);
  return new File([data], "IMG_0001.HEIC", { type: "image/heic", lastModified: 1 });
};

describe("تصغير صور الجوال", () => {
  it("المقاس داخل 2048 بنفس النسبة، والصغيرة ما تكبر", () => {
    expect(REMOTE_IMAGE_MAX_DIM).toBe(2048);
    expect(fitWithin(4032, 3024)).toEqual({ width: 2048, height: 1536 });
    expect(fitWithin(3024, 4032)).toEqual({ width: 1536, height: 2048 });
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(10000, 3)).toEqual({ width: 2048, height: 1 });
  });

  it("الصور النقطية بس: GIF وSVG والملفات الثانية كما هي", async () => {
    for (const m of ["image/jpeg", "image/png", "image/webp", "image/heic"]) expect(isShrinkable(m), m).toBe(true);
    for (const m of ["image/gif", "image/svg+xml", "application/pdf", "text/plain", ""]) expect(isShrinkable(m), m).toBe(false);
    const { codec, calls } = fakeCodec(10);
    const pdf = new File(["%PDF"], "a.pdf", { type: "application/pdf" });
    expect(await shrinkForUpload(pdf, codec)).toBe(pdf);
    expect(calls).toHaveLength(0);
  });

  it("الصورة تنعاد ترميزها JPEG باسم .jpg، وبايتات الأصل (ومعها EXIF) ما توصل", async () => {
    const { codec, calls } = fakeCodec(400 * 1024);
    const out = await shrinkForUpload(jpegWithExif(), codec);
    expect(calls).toEqual([{ maxDim: 2048, quality: REMOTE_JPEG_QUALITY, size: 5 * 1024 * 1024 }]);
    expect(out.type).toBe("image/jpeg");
    expect(out.name).toBe("IMG_0001.jpg");
    expect(out.size).toBe(400 * 1024);
    expect(new TextDecoder().decode(await out.arrayBuffer())).not.toContain("GPS");
    expect(jpegName("photo")).toBe("photo.jpg");
    expect(jpegName(".png")).toBe("image.jpg");
  });

  it("حد 3 ميجا على الحجم بعد التصغير: صورة 5 ميجا تصير 400KB وتمر، وما يتعدى المجموع ينرفض", async () => {
    const max = REMOTE_LIMITS.maxAttachmentBytes;
    expect(max).toBe(3 * 1024 * 1024);
    const { codec } = fakeCodec(1200 * 1024);
    const r = await prepareRemoteFiles([jpegWithExif(), jpegWithExif(), jpegWithExif()], 0, max, codec);
    expect(r.ok.map((f) => f.size)).toEqual([1200 * 1024, 1200 * 1024]);
    expect(r.tooBig).toEqual(["IMG_0001.HEIC"]);
    // ملف مو صورة يبقى بحجمه، والمرفقات اللي قبل تنحسب
    const big = new File([new Uint8Array(2 * 1024 * 1024)], "log.txt", { type: "text/plain" });
    const r2 = await prepareRemoteFiles([big], 1.5 * 1024 * 1024, max, codec);
    expect(r2.tooBig).toEqual(["log.txt"]);
  });

  it("فشل الفك: ما نرفع الأصل (ممكن فيه الموقع)", async () => {
    const broken: ImageCodec = async () => {
      throw new Error("unsupported");
    };
    const r = await prepareRemoteFiles([jpegWithExif(1024)], 0, REMOTE_LIMITS.maxAttachmentBytes, broken);
    expect(r).toEqual({ ok: [], tooBig: [], failed: ["IMG_0001.HEIC"] });
  });
});
