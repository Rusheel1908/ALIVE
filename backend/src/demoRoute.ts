/**
 * The shared demo route: one real route (Koramangala BDA Complex to Sagar Hospitals, Jayanagar)
 * with 5 demo signals, used by every demo scenario. Built once by scripts/build-demo-route.ts
 * and committed as data/demo-route.json, so the demo never depends on OSRM being online.
 *
 * The signals are demo points placed on real OpenStreetMap traffic signal locations; ALIVE is not
 * connected to them. The timings are illustrative, not measured.
 */
import { readFileSync } from "node:fs";

export type LatLngTuple = [number, number];
export type NamedPoint = { name: string; lat: number; lng: number };

export type DemoSignal = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  distanceAlongM: number;
  osmNodeId: number | null;
  demoPoint: true;
};

export type DemoRoute = {
  start: NamedPoint;
  destination: NamedPoint;
  route: { geometry: LatLngTuple[]; distanceM: number; durationS: number; source: "OSRM"; fetchedAt: string };
  signals: DemoSignal[];
  timings: {
    illustrative: true;
    note: string;
    withoutAlive: { driveS: number; waitsS: Record<string, number> };
    withAlive: { journeyS: number; presentationS: number };
  };
  note: string;
  attribution: string;
  simulated: true;
};

export function loadDemoRoute(path: string): DemoRoute {
  return JSON.parse(readFileSync(path, "utf8")) as DemoRoute;
}

/** Total journey time without ALIVE: driving plus every red wait. */
export const withoutAliveTotalS = (t: DemoRoute["timings"]) => t.withoutAlive.driveS + Object.values(t.withoutAlive.waitsS).reduce((s, w) => s + w, 0);

const R = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversineM(a: LatLngTuple, b: LatLngTuple): number {
  const dLat = rad(b[0] - a[0]);
  const dLng = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * Projects a point onto a polyline: how far along it the nearest point is (along, metres) and
 * how far the point is from the line (offset, metres). Flat-earth per segment, fine at city scale.
 */
export function projectOnLine(p: LatLngTuple, line: LatLngTuple[]): { along: number; offset: number } {
  let best = { along: 0, offset: Infinity };
  let walked = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i];
    const b = line[i + 1];
    const kx = R * rad(1) * Math.cos(rad(a[0]));
    const ky = R * rad(1);
    const bx = (b[1] - a[1]) * kx;
    const by = (b[0] - a[0]) * ky;
    const px = (p[1] - a[1]) * kx;
    const py = (p[0] - a[0]) * ky;
    const len2 = bx * bx + by * by;
    const t = len2 ? Math.max(0, Math.min(1, (px * bx + py * by) / len2)) : 0;
    const offset = Math.hypot(px - t * bx, py - t * by);
    const segLen = Math.sqrt(len2);
    if (offset < best.offset) best = { along: walked + t * segLen, offset };
    walked += segLen;
  }
  return best;
}
