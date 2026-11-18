import { useCallback, useEffect, useState } from "react";
import { hashFor, parseHash, type Route } from "./nav";

/** المسار الحالي من location.hash، يتزامن في الاتجاهين (زر الرجوع، تعديل الرابط، navigate) */
export function useRoute(): [Route, (r: Route) => void] {
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash));
  useEffect(() => {
    const onHash = () => setRoute(parseHash(location.hash));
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
