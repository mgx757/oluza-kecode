import { createContext } from "react";

/**
 * ARTK1: لوحة البيئة يسار المحادثة (ArtkShell) تعطي مكان «تعديلات الوكيل» هنا،
 * والمحادثة ترسم صندوق التعديلات فيها (portal) بدل الصندوق العائم فوق المحادثة. null = تصميم SeeWork.
 */
export const InspectorSlot = createContext<HTMLElement | null>(null);

/**
 * ARTK1: الطلب المعلّق يطلع فوق مربع الكتابة مباشرة، طلب واحد كل مرة (أول طلب بترتيب المحادثة)،
 * وباقي الطلبات المعلّقة تنتظر دورها بدل ما تنعرض بطاقات في المحادثة. null = تصميم SeeWork (البطاقات في المحادثة).
 */
export interface ApprovalDockInfo {
  slot: HTMLElement;
  /** مفاتيح بطاقات الموافقة المعلّقة بترتيبها (pendingCardKeys) */
  keys: string[];
}
export const ApprovalDock = createContext<ApprovalDockInfo | null>(null);

/** سؤال الوكيل المعلّق يطلع نافذة فوق مربع الكتابة (كل تصاميم SeeWork). key = أول سؤال معلّق؛ والباقي ينتظر دوره. null = بطاقة في المحادثة */
export const QuestionDock = createContext<{ slot: HTMLElement; key: string } | null>(null);
