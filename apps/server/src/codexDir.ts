import os from "node:os";
import path from "node:path";

/** مجلد Codex على الجهاز */
export const codexDir = () => process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
