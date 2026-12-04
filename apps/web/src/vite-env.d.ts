/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_KECODE_WS?: string;
}

/** إصدار التطبيق من package.json (يحقنه vite وقت البناء) */
declare const __APP_VERSION__: string;
/** أصل أب إضافي للتطوير (من KECODE_EXTRA_PARENT_ORIGIN) أو null */
declare const __EXTRA_PARENT_ORIGIN__: string | null;
