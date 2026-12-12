export type LatLng = { lat: number; lng: number }

const R = 6_371_000
const rad = (d: number) => (d * Math.PI) / 180
const deg = (r: number) => (r * 180) / Math.PI

export function haversine(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Compass bearing from a to b, 0–360°, clockwise from north. */
export function bearing(a: LatLng, b: LatLng): number {
  const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat))
  const x =
    Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) -
    Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng))
  return (deg(Math.atan2(y, x)) + 360) % 360
}

export function cumulativeDistances(points: LatLng[]): number[] {
  const out = [0]
  for (let i = 1; i < points.length; i++) out.push(out[i - 1] + haversine(points[i - 1], points[i]))
  return out
}

export type Projection = { along: number; offset: number; point: LatLng; segment: number }

/** Closest point on a polyline to p, with the distance along the line to that point. */
export function projectOnLine(p: LatLng, points: LatLng[], cum: number[]): Projection {
  const kx = Math.cos(rad(p.lat)) * (Math.PI / 180) * R
  const ky = (Math.PI / 180) * R
  let best: Projection = { along: 0, offset: Infinity, point: points[0], segment: 0 }
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]
    const b = points[i + 1]
    const ax = (a.lng - p.lng) * kx
    const ay = (a.lat - p.lat) * ky
    const bx = (b.lng - p.lng) * kx
    const by = (b.lat - p.lat) * ky
    const dx = bx - ax
    const dy = by - ay
    const len2 = dx * dx + dy * dy
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2))
    const cx = ax + t * dx
    const cy = ay + t * dy
    const d = Math.hypot(cx, cy)
    if (d < best.offset) {
      best = {
        offset: d,
        segment: i,
        along: cum[i] + t * (cum[i + 1] - cum[i]),
        point: { lat: a.lat + t * (b.lat - a.lat), lng: a.lng + t * (b.lng - a.lng) },
      }
    }
  }
  return best
}

/** The part of a polyline from `along` metres to the end. */
export function sliceFrom(points: LatLng[], cum: number[], along: number): LatLng[] {
  if (along <= 0) return points
  const i = cum.findIndex((c) => c > along)
  if (i <= 0) return points.slice(-1)
  const a = points[i - 1]
  const b = points[i]
  const t = (along - cum[i - 1]) / (cum[i] - cum[i - 1] || 1)
  return [{ lat: a.lat + t * (b.lat - a.lat), lng: a.lng + t * (b.lng - a.lng) }, ...points.slice(i)]
}

export function lerp(a: LatLng, b: LatLng, t: number): LatLng {
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t }
}

export function lerpAngle(a: number, b: number, t: number): number {
  const d = ((b - a + 540) % 360) - 180
  return (a + d * t + 360) % 360
}
