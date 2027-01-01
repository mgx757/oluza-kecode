/** خطأ طلع في مخرجات برنامج شغّال: خادم شغّله الوكيل في الخلفية، أو أمر في الطرفية */
export interface RunError {
  id: string;
  /** أمر العملية؛ بدونه = الطرفية */
  command?: string;
  title: string;
  /** أسطر الخطأ كما طلعت، بدون الأسرار المعروفة */
  log: string;
  /** كم مرة تكرر */
  count: number;
  at: number;
}
