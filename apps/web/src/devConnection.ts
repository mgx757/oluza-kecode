/**
 * أدوات تجربة إعادة الاتصال من console المتصفح. وضع التطوير بس: useServer يستدعيها تحت import.meta.env.DEV،
 * فما تدخل نسخة الإنتاج (اختبار dev-tools يبني الإنتاج ويتأكد)
 */
export interface DevConnectionApi {
  /** يقطع الاتصال فجأة: بدون إغلاق نظيف، والخادم ما يدري لين ينكشف بالنبض */
  drop(): void;
  /** يمنع إعادة الاتصال لين هالوقت (ملي ثانية من الحين) */
  block(ms: number): void;
}

export interface DevConnectionTools {
  dropConnection(): string;
  offline(seconds: number): string;
}

type Target = { __seework?: Partial<DevConnectionTools> & Record<string, unknown> };

/** يركّب window.__seework.dropConnection وoffline، ويرجع دالة تشيلهم */
export function installDevConnectionTools(target: Target, api: DevConnectionApi): () => void {
  const tools: DevConnectionTools = {
    dropConnection() {
      api.drop();
      return "انقطع الاتصال فجأة؛ إعادة الاتصال تعمل بشكل طبيعي.";
    },
    offline(seconds: number) {
      if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) throw new TypeError("offline(seconds): عدد ثواني موجب");
      api.block(seconds * 1000);
      api.drop();
      return `منقطع ${seconds} ث؛ بعدها يعود الاتصال طبيعياً.`;
    },
  };
  target.__seework = { ...target.__seework, ...tools };
  return () => {
    if (target.__seework?.dropConnection === tools.dropConnection) {
      const { dropConnection: _d, offline: _o, ...rest } = target.__seework;
      if (Object.keys(rest).length) target.__seework = rest;
      else delete target.__seework;
    }
  };
}
