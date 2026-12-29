export const homeView = { yaw: 0, pitch: 0.25 };
export function dragView(start: typeof homeView, dx: number, dy: number, width: number) {
  const size = Math.max(1, width);
  return {
    yaw: (start.yaw + (dx / size) * Math.PI * 1.5) % (2 * Math.PI),
    pitch: Math.max(-1.2, Math.min(1.2, start.pitch + (dy / size) * Math.PI)),
  };
}
// Keep touch targets on the rim, even when the corresponding point is behind the globe.
export function position(index: number, count: number, yaw: number) {
  const angle = (2 * Math.PI * index) / count - Math.PI / 2 + yaw;
  return { x: 50 + 34 * Math.cos(angle), y: 50 + 38 * Math.sin(angle) };
}
export function project(longitude: number, latitude: number, view: typeof homeView) {
  const theta = longitude + view.yaw;
  const x = Math.sin(theta) * Math.cos(latitude);
  const y = Math.sin(latitude);
  const z = Math.cos(theta) * Math.cos(latitude);
  const c = Math.cos(view.pitch),
    s = Math.sin(view.pitch);
  return { x: 50 + 24 * x, y: 50 + 24 * (y * c - z * s), depth: z * c + y * s };
}
