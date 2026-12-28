import { expect, it } from "vite-plus/test";
import { homeView, position, project, dragView } from "./missionOrbit";
it("rotates the globe in either direction and clamps tilt", () => {
  const view = dragView(homeView, 100, 500, 300);
  expect(view.pitch).toBe(1.2);
  expect(project(0, 0, view).x).toBeCloseTo(74);
  expect(dragView(view, -100, -500, 300)).toEqual({ pitch: -1.2, yaw: 0 });
});
it("keeps six or fewer touch targets inside the phone and apart through a full spin", () => {
  for (let count = 1; count <= 6; count++) {
    for (let step = 0; step < 360; step++) {
      const points = Array.from({ length: count }, (_, i) =>
        position(i, count, (step * Math.PI) / 180),
      );
      for (const [i, p] of points.entries()) {
        if (p.x < 14 || p.x > 86 || p.y * 3 < 25 || p.y * 3 > 275) throw Error("clipped");
        for (const q of points.slice(i + 1))
          if (Math.abs(p.x - q.x) < 28 && Math.abs(p.y - q.y) * 3 < 50) throw Error("overlap");
      }
    }
  }
});
