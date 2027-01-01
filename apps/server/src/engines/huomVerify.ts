/**
 * تحقق محرّك HUOM من شغله: دور غيّر كوداً ما ينتهي قبل ما ينفحص، وفحص فاشل يرجع للنموذج يصلحه.
 *
 * - للمشروع فحوص اعتمدها المستخدم: المحرّك يشغّلها بنفسه (run_checks)، بدون بطاقة لأنها أوامره هو.
 * - ما فيه: نطلب من النموذج يختار فحصاً مناسباً، وأمره يمر على الموافقة مثل أي أمر.
 * - المستخدم رفض الفحص، أو تكرر نفس الفشل، أو خلصت المحاولات: نوقف ونقولها له، بدل ما يقول الوكيل «تم» وهو مو متأكد.
 *
 * هنا القرار بس، بدون أي تنفيذ.
 */

export const MAX_FIXES = 3;
const MAX_ASKS = 2;

/** توثيق وصور ونصوص: ما لها فحص */
const NO_CHECK = /\.(?:md|mdx|txt|rst|adoc|csv|png|jpe?g|gif|webp|svg|ico|pdf)$|(?:^|[\\/])(?:LICENSE|CHANGELOG|\.gitignore|\.gitattributes|\.editorconfig)$/i;
/** أمر يفحص: اختبار أو بناء أو أنواع أو تنسيق، في أشهر اللغات */
const CHECK = /\b(?:tests?|specs?|vitest|jest|mocha|ava|playwright|cypress|pytest|unittest|tox|nox|mypy|pyright|ruff|flake8|pylint|tsc|vue-tsc|type-?check|lint|eslint|biome|stylelint|build|compile|py_compile|compileall|check|clippy|vet|phpunit|phpstan|rspec|rubocop|gradlew?|mvnw?|ctest|make|xcodebuild)\b|\bnode\s+(?:--test|--check|-c)\b/i;
const DECLINED = /^The user did not (?:allow|approve)/;

/** المستخدم قال بنفسه لا تشغّل ولا تفحص: طلبه يغلب. الباقي يشوفه النموذج في رسالته */
const NO_RUN = /(?:\b(?:do not|don['’]?t|dont|never|without|no need to|skip)\s+(?:\w+\s+){0,3}?(?:run|runn?ing|test|tests|testing|check|checks|checking|execute|verify)\b)|(?:(?:لا|ما|بدون|بلا|دون|من غير)\s+(?:أن\s+|ما\s+|أي\s+|حاجة\s+)?(?:ت?شغ[ّ]?ل|ت?شغيل|ت?فحص|ت?ختبر|اختبار|ت?نف[ّ]?ذ|تنفيذ))/iu;
export const saidNoRun = (message: string) => NO_RUN.test(message);

export type CheckState = "none" | "passed" | "failed" | "declined";
export type NextStep =
  | { do: "finish"; why?: "unchecked" | "failing" }
  /** المحرّك يشغّل فحوص المشروع المعتمدة */
  | { do: "run" }
  /** رسالة للنموذج، والدور يكمل */
  | { do: "ask"; text: string };

const base = (file: string) => file.split(/[\\/]/).at(-1)!;
/** نفس الفشل؟ الأوقات تتغيّر كل تشغيل فما تنحسب؛ وباقي الأرقام هي الخطأ نفسه (expected 2, got 3) */
const signature = (text: string) => text.replace(/\d+(?::\d+){1,2}(?:\.\d+)?/g, "").replace(/\d+(?:\.\d+)?\s*(?:ms|seconds?|secs?|sec|s|minutes?|mins?|m)\b/gi, "").replace(/\bduration_ms\s+[\d.]+/g, "").replace(/\s+/g, " ").slice(-4000);
/** يعرض أو يغيّر ملفات، وما يفحصها: «git diff -- test/a.js» فيه اسم الملف وكلمة test */
const VIEWER = /^(?:git|cat|type|less|more|head|tail|ls|dir|tree|find|grep|rg|echo|cd|pwd|sed|awk|cp|mv|rm|mkdir|touch|code|get-\w+|select-string|set-\w+|write-\w+|copy-item|move-item|remove-item|gc|gci|sls)$/i;
/** يشغّل ملفاً */
const RUNNER = /^(?:node|deno|bun|tsx|ts-node|npx|python\d?(?:\.\d+)?|py|ruby|php|perl|lua|java|go|cargo|dotnet|swift|rscript|bash|sh|zsh|pwsh|powershell)(?:\.exe)?$/i;
/** الأجزاء اللي تشتغل فعلاً في سطر أمر */
const parts = (command: string) => command.split(/&&|\|\||[;|\n]/).map((x) => x.trim().replace(/^(?:\w+=\S*\s+)+/, "")).filter(Boolean);

export class TurnCheck {
  private readonly changed = new Set<string>();
  state: CheckState = "none";
  private fixes = 0;
  private asks = 0;
  private last = "";
  private repeated = false;

  /** نتيجة كل أداة اشتغلت في الدور */
  note(name: string, args: Record<string, unknown>, r: { text: string; isError: boolean }): void {
    if (name === "edit_file" || name === "write_file") {
      if (r.isError || typeof args.path !== "string") return;
      this.changed.add(args.path);
      // شغل جديد بعد آخر فحص: النتيجة القديمة ما عادت تكفي
      if (!NO_CHECK.test(args.path)) this.state = "none";
      return;
    }
    if (!this.pending()) return;
    const result = this.outcome(name, args, r);
    if (!result) return;
    this.state = result;
    if (result !== "failed") return;
    const now = signature(r.text);
    this.repeated = now === this.last;
    this.last = now;
  }

  private outcome(name: string, args: Record<string, unknown>, r: { text: string; isError: boolean }): CheckState | null {
    if (name === "run_checks" || name === "diagnostics" || name === "affected_tests") {
      if (DECLINED.test(r.text)) return "declined";
      // الأداة نفسها ما اشتغلت (ما فيه فحوص للمشروع مثلاً): مو نتيجة
      if (r.isError) return null;
      const first = r.text.split("\n", 1)[0]!;
      if (/^(?:Checks failed|Affected tests failed|Problems found)/.test(first)) return "failed";
      // ما خلصت، أو ما فيه اختبار يغطي الملف: مو نجاح، فالفحص لسا مطلوب
      return /^(?:Checks passed|Affected tests passed|No errors)/.test(first) ? "passed" : null;
    }
    if (name !== "run_command" || typeof args.command !== "string") return null;
    const checks = parts(args.command).some((p) => {
      const program = p.split(/\s+/, 1)[0]!.replace(/^["']|["']$/g, "").split(/[\\/]/).at(-1)!;
      if (VIEWER.test(program)) return false;
      // تشغيل الملف اللي تغيّر نفسه فحص كمان (node sum.js)
      return CHECK.test(p) || ((RUNNER.test(program) || /^\.?[\\/]/.test(p)) && [...this.changed].some((f) => p.includes(base(f))));
    });
    if (!checks) return null;
    return DECLINED.test(r.text) ? "declined" : r.isError ? "failed" : "passed";
  }

  /** تغيّر كود في هذا الدور؟ */
  private pending(): boolean {
    return [...this.changed].some((f) => !NO_CHECK.test(f));
  }

  /** النموذج يبي ينهي رده. canRun: للمشروع فحوص معتمدة والأداة موجودة */
  next(canRun: boolean): NextStep {
    if (!this.pending() || this.state === "passed" || this.state === "declined") return { do: "finish" };
    if (this.state === "failed") {
      if (this.repeated || this.fixes >= MAX_FIXES) return { do: "finish", why: "failing" };
      this.fixes++;
      return { do: "ask", text: "The last check failed. Find the cause in its output, fix it, then run the check again. If the failure was there before your change, or you can't fix it, leave it and tell the user exactly what fails." };
    }
    if (canRun) return { do: "run" };
    if (this.asks >= MAX_ASKS) return { do: "finish", why: "unchecked" };
    this.asks++;
    const files = [...this.changed].slice(0, 8).join(", ");
    return { do: "ask", text: `You changed ${files} but did not check the result. Run the smallest check that would catch a mistake there: its tests, a type check, a build, or the file itself. Use what the project already has, and don't install anything. If the user told you not to run or check things, don't. If nothing can check it, reply in one sentence saying it was not checked.` };
  }

  get attempts(): number {
    return this.fixes;
  }
}
