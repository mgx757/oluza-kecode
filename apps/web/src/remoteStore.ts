import { useSyncExternalStore } from "react";
import type { PairingInfo, RemoteStatus, ServerEvent } from "@seework/shared";

export interface RemoteState {
  status: RemoteStatus | null;
  pairing: PairingInfo | null;
  /** آخر خطأ من أمر إدارة (مثل فشل التفعيل) */
  error?: string;
}

/** حالة الوصول البعيد من الخادم (تجي للاتصالات المحلية بس) */
export class RemoteStore {
  state: RemoteState = { status: null, pairing: null };
  private listeners = new Set<() => void>();

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  get = () => this.state;

  private set(next: RemoteState) {
    this.state = next;
    for (const fn of this.listeners) fn();
  }

  /** true = الحدث له */
  handle(event: ServerEvent): boolean {
    if (event.type === "remote-status") {
      this.set({ ...this.state, status: event.status, ...(event.error ? { error: event.error } : {}) });
      return true;
    }
    if (event.type === "remote-pairing") {
      this.set({ ...this.state, pairing: event.pairing });
      return true;
    }
    return false;
  }

  /** يمسح نتيجة الإقران المعروضة (بعد ما يقفل المستخدم التحذير) */
  dismissOutcome() {
    const p = this.state.pairing;
    if (!p?.outcome) return;
    const { outcome: _o, ...rest } = p;
    this.set({ ...this.state, pairing: Object.keys(rest).length ? rest : null });
  }
}

export const remoteStore = new RemoteStore();

// الثالث للعرض على الخادم (اختبارات renderToString)
export const useRemote = () => useSyncExternalStore(remoteStore.subscribe, remoteStore.get, remoteStore.get);
