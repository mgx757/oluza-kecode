const patterns = [
  ["subagent_blocked", /أوقف طلب الوكيل الفرعي/i],
  ["plan_policy_blocked", /تعذّر تقييد أدوات .*لوضع التخطيط|تعذّر التحقق.*وضع التخطيط|تعذّر تفعيل التخطيط الآمن/i],
  ["policy_blocked", /ما طبّق (?:وضع الأمان|قواعد الموافقة) المطلوب/i],
  ["managed_auth_blocked", /ما بدأنا Claude: .*إعدادات Claude/i],
  ["unsupported_version", /إصدار.*(?:غير مدعوم|أقل إصدار مدعوم)|إصداره غير مدعوم|يدعم إصدار OpenCode|\b(?:unsupported (?:engine |cli )?version|version (?:is )?(?:unsupported|too old)|minimum supported version)\b/i],
  ["missing_dependency", /غير مثبّت|opencode غير موجود|\b(?:enoent|command not found|not installed|missing dependenc(?:y|ies)|cannot find (?:module|package)|module_not_found)\b/i],
  ["model_unavailable", /النموذج.*غير متاح|\b(?:model_(?:unavailable|not_available)|model (?:is )?(?:(?:temporarily|currently) )?(?:unavailable|not available)|model [^\r\n]{1,80} is (?:unavailable|not available))\b/i],
  ["model_not_found", /\b(?:model[_ ]not[_ ]found|(?:provider)?modelnotfound(?:error)?|(?:unknown|invalid) model|model (?:was |is )?not found|model [^\r\n]{1,80} (?:was not found|does not exist))\b/i],
  ["invalid_credentials", /(?:مفتاح|مصدر مصادقة) ثاني|\b(?:invalid[_ ](?:api[_ -]?key|credentials?|token)|incorrect api[_ -]?key|expired (?:credentials?|token)|cloud_credential_error|invalid authentication credentials)\b/i],
  ["authentication_required", /يحتاج (?:تسجيل دخول|مفتاح API)|ما فيه مفتاح API محفوظ|سجّل دخول.*codex login|\b(?:authentication[_ ]required|login required|sign-in required|not authenticated|not logged in|please (?:log|sign) in|missing api[_ -]?key|providerauth(?:entication)?error|unauthenticated)\b/i],
  ["insufficient_permissions", /\b(?:insufficient[_ ]permissions?|permission[_ ]denied|access[_ ]denied|forbidden|oauth_org_not_allowed|eacces|eperm)\b/i],
  ["quota_limit", /\b(?:insufficient[_ ]quota|quota[_ ]exceeded|exceeded (?:your )?(?:current )?quota|usage[_ ]limit(?:_exceeded)?|out of credits|credit balance is too low|billing_error|error_max_budget_usd|usageLimitExceeded|sessionBudgetExceeded)\b/i],
  ["rate_limit", /\b(?:rate[_ -]limit(?:ed|_exceeded|_error)?|too many requests|ratelimiterror|rateLimitExceeded)\b/i],
  ["timeout", /انتهت مهلة|(?:الخادم ما رد بقائمة الأوامر|المحرّك ما رد بمستويات الاستدلال)|\b(?:timeout|timed out|etimedout|esockettimedout|deadline exceeded)\b/i],
  ["connection_failed", /غير متصل بالخادم|\b(?:econnrefused|econnreset|econnaborted|enotfound|eai_again|enetunreach|network error|connection (?:failed|refused|reset|closed|lost)|failed to (?:connect|fetch)|unable to connect|fetch failed|socket hang up|httpConnectionFailed|responseStreamConnectionFailed|responseStreamDisconnected)\b/i],
  ["provider_unavailable", /\b(?:provider (?:is )?unavailable|service unavailable|overloaded(?:_error)?|bad gateway|serverOverloaded)\b/i],
  ["invalid_credentials", /\b(?:authentication_failed|unauthorized)\b|(?:http(?: status)?|status(?:[ _]?code)?)[\s":=]+401\b|^401\b/i],
  ["insufficient_permissions", /(?:\bhttp(?: status)?|\bstatus(?:[ _]?code)?)[\s":=]+403\b|^403\b/i],
  ["rate_limit", /(?:\bhttp(?: status)?|\bstatus(?:[ _]?code)?)[\s":=]+429\b|^429\b/i],
  ["timeout", /(?:\bhttp(?: status)?|\bstatus(?:[ _]?code)?)[\s":=]+(?:408|504)\b|^(?:408|504)\b/i],
  ["provider_unavailable", /(?:\bhttp(?: status)?|\bstatus(?:[ _]?code)?)[\s":=]+(?:502|503|529)\b|^(?:502|503|529)\b/i],
  ["engine_stopped", /توقفت عملية.*بشكل غير متوقع|\b(?:process exited unexpectedly|engine (?:crashed|stopped unexpectedly))\b/i],
  ["engine_not_ready", /غير جاهز بعد|(?:Codex|OpenCode|Claude) مو جاهز/i],
  ["startup_failed", /تعذّر (?:بدء تشغيل|تشغيل)|فشل تشغيل|\b(?:failed to (?:start|launch) (?:the )?(?:engine|process|claude|codex|opencode)|engine startup failed|startup failure)\b/i],
] as const;

export type EngineErrorKind = (typeof patterns)[number][0] | "unexpected_engine_error";

/** Returns a fixed category. Provider messages and codes are never used as display text. */
export function classifyEngineError(message: string, code?: string): EngineErrorKind | undefined {
  const text = message.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  return patterns.find(([, pattern]) => pattern.test(text))?.[0]
    ?? patterns.find(([kind, pattern]) => code && (code === kind || pattern.test(code)))?.[0];
}
