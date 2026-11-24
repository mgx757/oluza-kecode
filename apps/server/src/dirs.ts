import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DirEntry, ServerEvent } from "@seework/shared";

// مجلدات كبيرة أو داخلية ما لها فايدة في اختيار مجلد مشروع
const SKIP = new Set(["node_modules", "$RECYCLE.BIN", "System Volume Information"]);

/** يسرد المجلدات الفرعية فقط (بدون ملفات) لمتصفح اختيار المشروع */
export async function listDir(requested: string | undefined): Promise<Extract<ServerEvent, { type: "dir-listing" }>> {
  // "" = أعلى مستوى: الأقراص في ويندوز، أو الجذر في غيره
  if (requested === "") {
    if (process.platform === "win32") {
      const drives: DirEntry[] = [];
      for (let c = 65; c <= 90; c++) {
        const root = `${String.fromCharCode(c)}:\\`;
        if (existsSync(root)) drives.push({ name: root, path: root });
      }
      return { type: "dir-listing", path: "", parent: null, entries: drives };
    }
    requested = "/";
  }

  const dir = path.resolve(requested ?? os.homedir());
  const up = path.dirname(dir);
  // عند جذر القرص نرجع لقائمة الأقراص في ويندوز
  const parent = up !== dir ? up : process.platform === "win32" ? "" : null;

  try {
    const items = await readdir(dir, { withFileTypes: true });
    const entries = items
      .filter((d) => d.isDirectory() && !d.name.startsWith(".") && !SKIP.has(d.name))
      .map((d) => ({ name: d.name, path: path.join(dir, d.name) }))
      .sort((a, b) => a.name.localeCompare(b.name, "ar", { numeric: true, sensitivity: "base" }));
    return { type: "dir-listing", path: dir, parent, entries };
  } catch (err) {
    return { type: "dir-listing", path: dir, parent, entries: [], error: `تعذّر فتح المجلد: ${(err as Error).message}` };
  }
}
