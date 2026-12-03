export function composerText(arabic: string, english: string): string {
  return typeof document !== "undefined" && /^en(?:-|$)/i.test(document.documentElement.lang) ? english : arabic;
}
