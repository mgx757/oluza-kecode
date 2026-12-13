import { createContext, useContext } from "react";

/** true داخل واجهة SeeWork: المكوّنات المشتركة (البطاقات والرسائل) ترسم markup التصميم بدل الشكل القديم */
export const SeeworkUi = createContext(false);
export const useSeework = () => useContext(SeeworkUi);
