/** عملية نشر على GitHub كما يعرضها تبويب Git */
export interface Deployment {
  id: number;
  environment: string;
  /** live = المنشور الحين في بيئته؛ old = حل محله نشر أحدث */
  state: "live" | "old" | "running" | "waiting" | "failed";
  at: string;
  sha: string;
  ref?: string;
  by?: string;
  /** الموقع المنشور */
  url?: string;
  /** سجل التشغيل */
  logUrl?: string;
  /** تشغيل GitHub Actions اللي سواه: منه «أصلحه» */
  run?: number;
}

/** تشغيل واقف ينتظر موافقة على النشر في بيئة محمية */
export interface DeployApproval {
  run: number;
  workflow: string;
  title: string;
  branch: string;
  sha: string;
  url: string;
  at: string;
  environments: { id: number; name: string; /** حساب gh يقدر يقرر */ mine: boolean }[];
}

export interface DeployView {
  deployments: Deployment[];
  approvals: DeployApproval[];
}
export const MAX_DEPLOY_NOTE = 300;
