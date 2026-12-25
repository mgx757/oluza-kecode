import type { Call } from "./projectPolicy.js";

/**
 * «مواقع بدون سؤال» في سياسة المشروع: قراءة اسم الموقع من رابط أو أمر، ومطابقته مع القائمة.
 * أي عنوان ما نقدر نقرأ موقعه بثقة = null، والقرار فوق يعامله كموقع برا القائمة.
 * نقرأ نص الأمر بس: سكربت يتصل من داخله، أو npm install، ما ينكشف. قاعدة عمل، مو عزل.
 */

const HOST = /^(?:[a-z0-9_](?:[a-z0-9_.-]*[a-z0-9_])?|\[[0-9a-f:.]+\])$/;
const LOOPBACK = /^(?:localhost|(?:.+\.)localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\])$/;

export const isLoopback = (host: string) => LOOPBACK.test(host);

/** الموقع اللي يروح له الرابط؛ null = ما ينقرأ (متغيّر، أو شرطة مايلة عكسية تنقرأ بطريقتين…) */
export function hostOf(url: string): string | null {
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(url.trim())?.[1];
  if (!authority || authority.includes("\\")) return null;
  try {
    const host = new URL(url.trim()).hostname.toLowerCase().replace(/\.$/, "");
    return HOST.test(host) && !host.includes("..") ? host : null;
  } catch {
    return null;
  }
}

/** يوحّد سطر المستخدم: رابط كامل يصير اسم موقعه، و*.example.com تعني فروعه. null = مو موقع */
export function siteRule(text: string): string | null {
  const t = text.trim();
  const star = t.startsWith("*.");
  const rest = star ? t.slice(2) : t;
  const host = hostOf(/^[a-z][a-z0-9+.-]*:\/\//i.test(rest) ? rest : `https://${rest}`);
  if (!host || !(host.includes(".") || host.startsWith("[") || host === "localhost")) return null;
  // *.com تفتح نص الإنترنت
  if (star && (host.split(".").length < 2 || /^[\d.]+$/.test(host))) return null;
  return star ? `*.${host}` : host;
}

export const siteListed = (host: string, rules: readonly string[]): boolean =>
  rules.some((r) => (r.startsWith("*.") ? host.endsWith(r.slice(1)) : host === r));

export interface NamedSite {
  host: string | null;
  /** أمر يتصل بالموقع فعلاً، مو نص يذكره */
  connects: boolean;
}

const URLS = /\b(?:git\+)?(?:https?|wss?|s?ftps?|ssh|git|rsync):\/\/[^\s"'<>|;)]*/gi;
const urlsIn = (text: string) => (text.match(URLS) ?? []).map((u) => hostOf(u.replace(/^git\+/i, "")));

const FETCH = new Set(["curl", "wget", "iwr", "irm", "invoke-webrequest", "invoke-restmethod", "start-bitstransfer", "http", "https", "xh", "aria2c"]);
const REMOTE = new Set(["ssh", "sftp", "ftp", "telnet", "nc", "ncat"]);
const COPY = new Set(["scp", "rsync"]);
const QUIET = new Set(["cd", "set-location", "echo", "printf", "write-output", "write-host", "true"]);
const QUIET_GIT = new Set(["add", "commit", "tag", "status", "log", "diff", "show", "grep"]);
/** خيارات بعدها قيمة مو موقع */
const VALUE_OPTIONS: Record<string, RegExp> = {
  curl: /^(?:-[a-zA-Z]*[odHXuAbceFTKmwrC]|--(?:output|data\S*|header|request|user|user-agent|cookie|cookie-jar|form|upload-file|config|max-time|write-out|range|cert|key|cacert|json|retry\S*|connect-timeout))$/,
  wget: /^(?:-[oOPUtTe]|--(?:output-document|directory-prefix|header|user-agent|post-data|tries|timeout))$/,
  ssh: /^-[bcDEeFIiJLlmOopQRSWw]$/,
  powershell: /^-(?:outfile|headers|method|body|contenttype|infile|useragent|timeoutsec|websession|sessionvariable|credential|destination)$/i,
};
const optionsOf = (program: string) => VALUE_OPTIONS[program === "sftp" ? "ssh" : /^(?:iwr|irm|invoke-|start-)/.test(program) ? "powershell" : program];

/** مواقع مكتوبة بدون https:// مع برامج التنزيل والاتصال، وgit@host:path */
function bareSites({ program, args }: Call): (string | null)[] {
  if (program === "git") {
    return args.flatMap((a) => {
      const m = /^[\w.-]+@([\w.-]+):/.exec(a);
      return m ? [hostOf(`ssh://${m[1]}`)] : [];
    });
  }
  if (!FETCH.has(program) && !REMOTE.has(program) && !COPY.has(program)) return [];
  const takesValue = optionsOf(program);
  const plain = args.filter((a, i) => a && !/^-/.test(a) && !(i > 0 && takesValue?.test(args[i - 1]!)) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(a));
  if (COPY.has(program)) {
    // C:\x مسار ويندوز، مو جهاز اسمه C
    return plain.flatMap((a) => {
      const m = /^(?:[^@\s/\\]+@)?([^:\s/\\]{2,}):/.exec(a);
      return m ? [hostOf(`ssh://${m[1]}`)] : [];
    });
  }
  if (REMOTE.has(program)) return plain.slice(0, 1).map((a) => hostOf(`ssh://${a.replace(/^[^@]*@/, "")}`));
  return plain.flatMap((a) => {
    if (/[$%`]/.test(a)) return [null];
    return /^(?:[^@\s/]+@)?(?:localhost|\[[0-9a-f:.]+\]|[\w-]+(?:\.[\w-]+)+)(?::\d+)?(?:[/?#]|$)/i.test(a) ? [hostOf(`https://${a}`)] : [];
  });
}

/** المواقع المذكورة في الأمر؛ أمر يقرأ أو يكتب نصاً بس (echo، git commit) ما ينحسب */
export function sitesInCommand(text: string, calls: readonly Call[], hidden: boolean): NamedSite[] {
  const quiet = (c: Call) => QUIET.has(c.program) || (c.program === "git" && QUIET_GIT.has(c.args[0] ?? ""));
  if (!hidden && calls.length && calls.every(quiet)) return [];
  const out: NamedSite[] = [];
  for (const c of calls) {
    const connects = FETCH.has(c.program) || REMOTE.has(c.program) || COPY.has(c.program) || c.program === "git";
    // الكلمات هنا بدون علامات التنصيص، فرابط مقسوم بينها ينقرأ مثل ما بيوصل للبرنامج
    for (const host of [...c.args.flatMap(urlsIn), ...bareSites(c)]) out.push({ host, connects });
  }
  for (const host of urlsIn(text)) out.push({ host, connects: false });
  return out.filter((s) => s.host === null || !isLoopback(s.host));
}
