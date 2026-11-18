import { NavIcon, type NavIconName } from "./icons";

/** رأس الصفحة: عنوان، وصف، وإجراءات (زي رأس الصفحات في KeyCode) */
export function PageHead(props: { title: string; sub?: string; actions?: React.ReactNode }) {
  return (
    <div className="page-head">
      <div className="page-title">
        <h1>{props.title}</h1>
        {props.sub && <p className="page-sub">{props.sub}</p>}
      </div>
      {props.actions && <div className="page-actions">{props.actions}</div>}
    </div>
  );
}

/** الصفحة الفاضية بحالة «قريباً»: نفس تصميم الحالات الفاضية في KeyCode */
export function ComingSoon(props: { page: string; icon: NavIconName; title: string; text: string }) {
  return (
    <div className="page" data-page={props.page}>
      <PageHead title={props.title} />
      <div className="empty" role="status">
        <div className="empty-icon">
          <NavIcon name={props.icon} size={20} />
        </div>
        <h2>قريباً</h2>
        <p>{props.text}</p>
        <span className="badge tone-accent">قيد التطوير</span>
      </div>
    </div>
  );
}

/** الصفحات الفاضية: المحتوى (وصف ما بيجي) لكل قسم */
export const COMING_SOON: Record<"overview" | "tasks" | "brain" | "activity", { icon: NavIconName; title: string; text: string }> = {
  overview: { icon: "overview", title: "نظرة عامة", text: "ملخص مشاريعك وجلساتك الشغّالة وما ينتظر قرارك، في مكان واحد." },
  tasks: { icon: "tasks", title: "المهام", text: "قائمة مهام المشروع وربطها بجلسات الوكلاء." },
  brain: { icon: "brain", title: "عقل المشروع", text: "عقود وقواعد وقرارات المشروع محفوظة ومشتركة مع كل وكيل." },
  activity: { icon: "activity", title: "النشاط", text: "سجل الأحداث والتغييرات وقرارات المراجعة بترتيبها الزمني." },
};

/** حالة «تحقق من الخادم» (الإعدادات): نص وطابع (tone) من حالة الاتصال */
export function serverCheckStatus(s: { connected: boolean; checking: boolean; checkedAt?: number }): { tone: "success" | "danger" | "warning"; text: string } {
  if (!s.connected) return { tone: "danger", text: "غير متصل بالخادم. الواجهة تعيد المحاولة تلقائياً؛ تأكد أن pnpm dev شغّال." };
  if (s.checking) return { tone: "warning", text: "متصل. جارٍ فحص المحرّكات…" };
  if (s.checkedAt) return { tone: "success", text: `متصل بالخادم. آخر فحص للمحرّكات ${new Date(s.checkedAt).toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit" })}.` };
  return { tone: "success", text: "متصل بالخادم." };
}
