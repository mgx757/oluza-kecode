/** هوية المنتج. «SeeWork» يبقى اسماً داخلياً للمحرّك والمعرّفات (حزم @seework/*، مفاتيح التخزين)، لا يظهر للمستخدم. */
export const PRODUCT_NAME = "SeeWork";
export const SEEWORK_VERSION = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "";

/** الاعتمادات: «حول» في الإعدادات وشاشة الترحيب في الإعداد الأول. الموقع والتواصل placeholders لين يجهزون */
export const CREDITS = {
  org: "Oluza",
  developer: "صالح المالكي",
  handle: "@swi323",
  /** فاضي = ما يُعرض أبداً (لين يتوفر الرابط الفعلي) */
  website: "",
  /** فاضي = ما يُعرض أبداً */
  contact: "",
} as const;
