import { useEffect, useMemo, useState } from "react";
import { FALLBACK_MODELS } from "@seework/shared";
import { isRemoteMode } from "./deviceAuth";
import { createServerClient } from "./serverClient";
import { voiceRecorder } from "./voiceRecorder";

export * from "./feedState";
export * from "./serverClient";

/** يوصل حالة الاتصال (serverClient) بالشاشات. الاتصال يبدأ مع أول شاشة وينقفل معها */
export type Server = ReturnType<typeof useServer>;

export function useServer() {
  const [client] = useState(createServerClient);
  const [snapshot, setSnapshot] = useState(client.snapshot);
  useEffect(() => {
    const unsubscribe = client.subscribe(() => setSnapshot(client.snapshot()));
    const stop = client.start();
    return () => {
      unsubscribe();
      stop();
    };
  }, [client]);

  const { connected } = snapshot;
  const { send } = client.actions;
  // المايك يشتغل على جهاز المستخدم بس
  useEffect(() => voiceRecorder.connect(connected && !isRemoteMode() ? send : null), [connected, send]);

  return useMemo(
    () => ({
      ...snapshot,
      ...client.actions,
      /** قائمة Claude (الاستخدام القديم)؛ المحرّكات الثانية من modelsByEngine عبر modelsFor */
      models: snapshot.modelsByEngine["claude-code"] ?? FALLBACK_MODELS,
    }),
    [snapshot, client],
  );
}
