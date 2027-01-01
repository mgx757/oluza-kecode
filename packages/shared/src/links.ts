/**
 * مشاريع مربوطة: مستودعات يحتاج بعضها بعضاً (واجهة وخادمها مثلاً). الربط من المستخدم بس، ومن الجهتين:
 * وكلاء كل مشروع يقرون الثاني (قراءة بس)، والفريق يقدر يوزّع خطواته على الاثنين.
 */
export interface ProjectLink {
  id: string;
  /** المشروع الثاني */
  dir: string;
  name: string;
  /** وش العلاقة بينهما، بكلام المستخدم. يوصل للوكلاء */
  note?: string;
  /** مجلده ما عاد موجود */
  missing?: true;
}

export const MAX_LINKS = 8;
export const MAX_LINK_NOTE = 300;
