/** سؤال سجل npm عن ثغرات الحزم. لحاله بدون git: تجهيز الاختبارات يحمّله قبلها كلها */

const ENDPOINT = "https://registry.npmjs.org/-/npm/v1/security/advisories/bulk";
const TIMEOUT_MS = 10_000;

export type Advisory = { title?: unknown; severity?: unknown; url?: unknown; vulnerable_versions?: unknown };
export type AdvisoryFetch = (body: Record<string, string[]>) => Promise<Record<string, Advisory[]>>;

const askNpm: AdvisoryFetch = async (body) => {
  const res = await fetch(ENDPOINT, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as Record<string, Advisory[]>;
};
let ask = askNpm;
/** للاختبارات: ما تطلع للشبكة */
export function setAdvisoryFetch(fn: AdvisoryFetch) {
  ask = fn;
}

export const askAdvisories: AdvisoryFetch = (body) => ask(body);
