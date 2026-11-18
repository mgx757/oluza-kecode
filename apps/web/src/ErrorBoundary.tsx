import { Component, type ErrorInfo, type ReactNode } from "react";
import { reportClientError } from "./clientLog";

/** بدل ما تطلع صفحة فاضية عند أي خطأ في العرض، نعرض الخطأ نفسه */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("KeyCode: خطأ في الواجهة", error);
    reportClientError("error-boundary", error, { stack: [error.stack, info.componentStack].filter(Boolean).join("\n") });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="crash">
        <h2>صار خطأ في الواجهة</h2>
        <pre dir="ltr">{`${error.name}: ${error.message}\n\n${error.stack ?? ""}`}</pre>
        <button className="primary" onClick={() => this.setState({ error: null })}>
          حاول مرة ثانية
        </button>
      </div>
    );
  }
}
