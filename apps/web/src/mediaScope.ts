import { createContext } from "react";
import type { ClientCommand } from "@seework/shared";
import type { MediaRef } from "./media";

/** المحادثة اللي تنعرض فيها الصورة. null = مكان ما يعرض صور (خطة، مهمة): تبقى رابطاً */
export const MediaScope = createContext<{ sessionId: string; send: (cmd: ClientCommand) => boolean | void; /** زاد طول المحادثة */ onGrow?: () => void } | null>(null);

/** إصدار الصور المكتوبة داخل الرد (replyRevs) */
export const MediaRev = createContext("start");

/** صور نفس الدور: التكبير يتنقل بينها */
export const MediaGroup = createContext<readonly MediaRef[]>([]);
