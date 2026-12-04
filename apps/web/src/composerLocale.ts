/** الواجهة إنجليزية لما lang في <html> يبدأ بـ en (تضبطه initLocale في locale.ts) */
export function isEnglish(): boolean {
  return typeof document !== "undefined" && /^en(?:-|$)/i.test(document.documentElement.lang);
}

export function composerText(arabic: string, english: string): string {
  return isEnglish() ? english : arabic;
}

/** مثل composerText لأي قيمة (نص فيه عناصر JSX مثلاً) */
export function pick<T>(arabic: T, english: T): T {
  return isEnglish() ? english : arabic;
}
