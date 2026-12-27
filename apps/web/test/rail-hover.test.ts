import { expect, it } from "vitest";
import { zoomAt } from "../src/seework/RailHover";

it("الأيقونة تحت الماوس أكبر شي، وتصغر بالبعد لين ترجع لحجمها", () => {
  expect(zoomAt(0)).toBeCloseTo(1.42);
  expect(zoomAt(-30)).toBe(zoomAt(30));
  expect(zoomAt(20)).toBeGreaterThan(zoomAt(50));
  expect(zoomAt(84)).toBe(1);
  expect(zoomAt(400)).toBe(1);
});
