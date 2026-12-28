// تنزيل الفرق بين مثبّتين بدل المثبّت كامل. electron-builder يكتب جنب كل مثبّت خريطة أجزائه (SeeWork-Setup.exe.blockmap):
// بصمة كل جزء وحجمه. الأجزاء الموجودة في المثبّت السابق تننسخ منه، والباقي بس ينزل.
// الخرائط ما هي موقّعة وما نثق فيها: الملف الناتج لازم يطابق البصمة الموقّعة مثل أي مثبّت (updater.cjs).
const fs = require("node:fs");
const { promisify } = require("node:util");
const gunzip = promisify(require("node:zlib").gunzip);

/** خريطة مثبّت بهذا الحجم حوالي 300 كيلوبايت */
const MAX_MAP_BYTES = 16 * 1024 * 1024;
/** كل جزء متفرّق طلب لحاله: لو كثروا، الملف كامل أسرع */
const MAX_REQUESTS = 120;
/** الفرق أكبر من هذا الجزء من الملف: ما يستاهل */
const MAX_SHARE = 0.6;

/** الأجزاء بترتيبها: [{ sum, offset, size }] */
async function parseBlockMap(data) {
  if (data.length > MAX_MAP_BYTES) throw new Error("block map too large");
  const file = JSON.parse((await gunzip(data, { maxOutputLength: MAX_MAP_BYTES })).toString("utf8"))?.files?.[0];
  if (!file || file.offset !== 0 || !Array.isArray(file.checksums) || !Array.isArray(file.sizes) || !file.sizes.length || file.checksums.length !== file.sizes.length) throw new Error("bad block map");
  let offset = 0;
  return file.sizes.map((size, i) => {
    const sum = file.checksums[i];
    if (!Number.isSafeInteger(size) || size <= 0 || typeof sum !== "string") throw new Error("bad block map");
    const block = { sum, offset, size };
    offset += size;
    return block;
  });
}

const sizeOf = (blocks) => blocks[blocks.length - 1].offset + blocks[blocks.length - 1].size;

/** خطوات تركيب الملف الجديد بالترتيب: نسخ من القديم (from: "old") أو تنزيل (from: "new")، والمتجاور منها خطوة وحدة */
function planDelta(before, after) {
  const have = new Map(before.map((b) => [`${b.sum}:${b.size}`, b.offset]));
  const steps = [];
  for (const block of after) {
    const old = have.get(`${block.sum}:${block.size}`);
    const step = old === undefined ? { from: "new", start: block.offset, size: block.size } : { from: "old", start: old, size: block.size };
    const last = steps[steps.length - 1];
    if (last?.from === step.from && last.start + last.size === step.start) last.size += step.size;
    else steps.push(step);
  }
  const missing = steps.filter((s) => s.from === "new");
  return { steps, size: sizeOf(after), requests: missing.length, download: missing.reduce((n, s) => n + s.size, 0) };
}

const worthIt = (plan) => plan.requests <= MAX_REQUESTS && plan.download <= plan.size * MAX_SHARE;

/**
 * يركّب المثبّت الجديد في file. يرمي خطأ لو ما يقدر لأي سبب، والمنادي ينزّل الملف كامل بداله.
 * base: المثبّت السابق. touch: وصل شي. onProgress(received, total): من اللي ينزل بس
 */
async function downloadDelta({ url, baseUrl, base, file, fetch, signal, maxBytes, touch, onProgress }) {
  const map = async (from) => {
    const res = await fetch(`${from}.blockmap`, { redirect: "follow", signal });
    if (!res.ok || Number(res.headers.get("content-length")) > MAX_MAP_BYTES) throw new Error(`block map: HTTP ${res.status}`);
    const blocks = await parseBlockMap(Buffer.from(await res.arrayBuffer()));
    touch();
    return blocks;
  };
  const after = await map(url);
  const before = await map(baseUrl);
  if (sizeOf(after) > maxBytes) throw new Error("installer too large");
  const old = await fs.promises.open(base, "r");
  let out;
  try {
    if ((await old.stat()).size !== sizeOf(before)) throw new Error("the previous installer doesn't match its block map");
    const plan = planDelta(before, after);
    if (!worthIt(plan)) throw new Error("too many changes");
    out = await fs.promises.open(file, "w");
    onProgress(0, plan.download);
    let received = 0;
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (const step of plan.steps) {
      signal.throwIfAborted();
      if (step.from === "old") {
        for (let done = 0; done < step.size; ) {
          signal.throwIfAborted();
          const { bytesRead } = await old.read(buffer, 0, Math.min(buffer.length, step.size - done), step.start + done);
          if (!bytesRead) throw new Error("the previous installer is cut short");
          await out.writeFile(buffer.subarray(0, bytesRead));
          done += bytesRead;
          touch();
        }
        continue;
      }
      const res = await fetch(url, { redirect: "follow", signal, headers: { range: `bytes=${step.start}-${step.start + step.size - 1}` } });
      if (res.status !== 206 || !res.body) {
        await res.body?.cancel();
        throw new Error(`range: HTTP ${res.status}`);
      }
      let got = 0;
      for await (const chunk of res.body) {
        signal.throwIfAborted();
        touch();
        got += chunk.length;
        if (got > step.size) throw new Error("range: too long");
        await out.writeFile(chunk);
        onProgress((received += chunk.length), plan.download);
      }
      if (got !== step.size) throw new Error("range: cut short");
    }
  } finally {
    await old.close();
    await out?.close();
  }
}

module.exports = { downloadDelta, parseBlockMap, planDelta, worthIt };
