/**
 * أصناف بطاقات SeeWork في المحادثة (السؤال، والخطة، والتفويض): نفس أصناف بطاقة الموافقة (seework_1: card-action)
 * في ApprovalFrame، عشان البطاقات كلها تطلع بنفس الشكل. التصميم ما يغطي هذي البطاقات، فهي تتبع بطاقة الموافقة.
 */

/** إطار البطاقة (article) */
export const SW_CARD = "rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low p-gutter-md space-y-gutter-md";
/** عنوان البطاقة */
export const SW_TITLE = "font-title text-title-md text-light-on-surface dark:text-dark-on-surface";
/** نص ثانوي صغير (الميتا والملاحظات) */
export const SW_LABEL = "font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant";
/** نص وصفي */
export const SW_BODY_MUTED = "font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant";
/** صندوق داخلي (مثل سطر الأمر في بطاقة الموافقة): نص طويل أو كود يلتف داخله وما يوسّع البطاقة */
export const SW_INSET = "min-w-0 rounded-sm border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest px-gutter-md py-gutter-sm [overflow-wrap:anywhere]";

const BADGE = "shrink-0 rounded-sm px-gutter-sm py-gutter-xs font-label text-label-sm";
/** شارة الحالة: تنتظر، تمت، رُفضت/فشلت، أو محايدة */
export const SW_BADGE = {
  pending: `${BADGE} bg-warning-container text-on-warning-container`,
  done: `${BADGE} bg-success-container text-on-success-container`,
  error: `${BADGE} bg-light-error-container dark:bg-dark-error-container text-light-on-error-container dark:text-dark-on-error-container`,
  neutral: `${BADGE} bg-light-surface-container dark:bg-dark-surface-container text-light-on-surface-variant dark:text-dark-on-surface-variant`,
} as const;

/** زر ثانوي (مثل «رفض» في بطاقة الموافقة) */
export const SW_BTN = "inline-flex items-center gap-gutter-xs rounded-sm border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container px-gutter-md py-gutter-xs font-label text-label-lg text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high transition-colors duration-state-change disabled:opacity-60 disabled:cursor-default";
/** الزر الأساسي (مثل «موافقة مرة واحدة») */
export const SW_BTN_PRIMARY = "inline-flex items-center gap-gutter-xs rounded-sm bg-light-primary dark:bg-dark-primary px-gutter-md py-gutter-xs font-label text-label-lg text-light-on-primary dark:text-dark-on-primary hover:opacity-90 transition-opacity duration-state-change disabled:opacity-60 disabled:cursor-default";
/** زر أيقونة صغير (مثل زر التفاصيل في بطاقة الموافقة) */
export const SW_ICON_BTN = "inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container disabled:opacity-60 disabled:cursor-default";
/** حقل كتابة */
export const SW_INPUT = "w-full min-w-0 rounded-sm border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest px-gutter-md py-gutter-xs font-body text-body-sm text-light-on-surface dark:text-dark-on-surface placeholder:text-light-on-surface-variant dark:placeholder:text-dark-on-surface-variant focus:outline-none focus:border-light-outline dark:focus:border-dark-outline";
/** وسم صغير (رأس السؤال، ونوع التفويض) */
export const SW_CHIP = "inline-flex shrink-0 items-center gap-gutter-xs rounded-sm bg-light-surface-container dark:bg-dark-surface-container px-gutter-sm py-gutter-xs font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant";
/** خيار في بطاقة السؤال: off/on */
const OPTION = "flex w-full min-w-0 items-start gap-gutter-sm rounded-sm border px-gutter-md py-gutter-sm text-start transition-colors duration-state-change [overflow-wrap:anywhere]";
export const SW_OPTION = {
  off: `${OPTION} border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest enabled:hover:bg-light-surface-container dark:enabled:hover:bg-dark-surface-container`,
  on: `${OPTION} border-light-primary dark:border-dark-primary bg-light-surface-container-high dark:bg-dark-surface-container-high`,
} as const;
