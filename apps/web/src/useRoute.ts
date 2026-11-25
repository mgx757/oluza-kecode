import { useCallback, useEffect, useState } from "react";
import { hashFor, parseHash, type Route } from "./nav";

/** المسار الحالي من location.hash، يتزامن في الاتجاهين (زر الرجوع، تعديل الرابط، navigate) */
/** رابط قديم (#/chats/<id>): نكتب مكانه الرابط الجديد بدون خطوة في سجل التصفح */
function readRoute(): Route {
  const r = parseHash(location.hash);
  if (/^#\/?chats(?:[/?]|$)/.test(location.hash)) history.replaceState(history.state, "", hashFor(r));
  return r;
}

export function useRoute(): [Route, (r: Route) => void] {
  const [route, setRoute] = useState<Route>(readRoute);
  useEffect(() => {
    const onHash = () => setRoute(readRoute());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const navigate = useCallback((r: Route) => {
    const next = hashFor(r);
    // الرابط نفسه ما يطلق hashchange، فنحدّث الحالة مباشرة
    if (location.hash === next) setRoute(r);
    else location.hash = next;
  }, []);
  return [route, navigate];
}
