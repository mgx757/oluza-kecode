/** هوية المنتج. «Kecode» يبقى اسماً داخلياً للمحرّك والمعرّفات (حزم @kecode/*، مفاتيح التخزين)، لا يظهر للمستخدم. */
export const PRODUCT_NAME = "Kecode";
export const KECODE_VERSION = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "";

/** الاعتمادات: «حول» في الإعدادات وشاشة الترحيب في الإعداد الأول. الموقع والتواصل placeholders لين يجهزون */
export const CREDITS = {
  org: "Oluza",
  developer: "صالح المالكي",
  handle: "@swi323",
  /** placeholder: يُعرض «قريباً» بدون رابط */
  website: "",
  /** placeholder: يُعرض «قريباً» بدون رابط */
  contact: "",
} as const;
