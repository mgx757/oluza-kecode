import path from "node:path";
import { GENERAL_BOARD, type ProjectTask } from "@seework/shared";
import { userDataDir } from "./datadir.js";
import { memoryScope } from "./projectMemory.js";
import type { Session } from "./session.js";

/**
 * لوحات المهام: لوحة لكل مشروع بمفتاحه، ولوحة «عام» وحدة للمهام اللي ما لها مشروع.
 * المحادثة السريعة ما لها مشروع، فلوحتها «عام». جلسة مهمة من «عام» تبدأ محادثة سريعة بمجلدها الخاص.
 */
export interface Board {
  scope: string;
  dir: string;
}

/** مسار ثابت يميّز اللوحة في الأوامر والملفات؛ ما ننشئه ولا نشغّل فيه شي */
export const generalBoard = (): Board => ({ scope: GENERAL_BOARD, dir: path.join(userDataDir(), "general") });

export const boardOf = (s: Pick<Session, "memory">): Board => (s.memory.dir ? { scope: s.memory.scope, dir: s.memory.dir } : generalBoard());

export const boardAt = (dir: string): Board => {
  const general = generalBoard();
  return path.resolve(dir).toLowerCase() === path.resolve(general.dir).toLowerCase() ? general : { scope: memoryScope(dir), dir };
};

export const isGeneral = (b: Pick<Board, "scope">) => b.scope === GENERAL_BOARD;

/** جلسة تمر عبرها تحديثات اللوحة للواجهة: من نفس اللوحة، أو أي جلسة للوحة «عام» */
export function boardAnchor(sessions: Iterable<Session>, scope: string): Session | undefined {
  let any: Session | undefined;
  for (const s of sessions) {
    if (s.closed) continue;
    if (boardOf(s).scope === scope) return s;
    any ??= s;
  }
  return scope === GENERAL_BOARD ? any : undefined;
}

export type BoardTasks = Board & { tasks: ProjectTask[] };
