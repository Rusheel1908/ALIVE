/**
 * The demo, as the control room sees it: types that mirror backend/src/demoEngine.ts and
 * backend/src/demoRoute.ts, and the two read-only demo endpoints. Everything here is simulated:
 * a demo route, demo signals and illustrative timings, never a live trip.
 */
import { config } from '../config'

export type ScenarioId = 'without-alive' | 'with-alive' | 'signal-failure' | 'internet-loss'
export type DemoSignalState = 'normal' | 'red' | 'requested' | 'green' | 'fault' | 'passed' | 'restored'
export type Via = 'server' | 'lora'
export type LatLngTuple = [number, number]

export type DemoScenario = { id: ScenarioId; title: string; summary: string; storyS: number; presentationS: number }

export type DemoSignal = { id: string; name: string; lat: number; lng: number; distanceAlongM: number }

export type DemoRoute = {
  start: { name: string; lat: number; lng: number }
  destination: { name: string; lat: number; lng: number }
  route: { geometry: LatLngTuple[]; distanceM: number }
  signals: DemoSignal[]
  timings: { withoutAlive: { driveS: number; waitsS: Record<string, number> }; withAlive: { journeyS: number; presentationS: number } }
  attribution: string
}

export type DemoStatus = { scenario: ScenarioId; state: 'running' | 'paused' | 'done'; storyS: number; durationS: number; presentationS: number; speed: number }

export type DemoFrame = {
  scenario: ScenarioId
  storyS: number
  durationS: number
  distanceAlongM: number
  lat: number
  lng: number
  waitingAt: string | null
  online: boolean
  position: 'gps' | 'estimated'
  signals: { id: string; state: DemoSignalState; via: Via | null }[]
  done: boolean
  simulated: true
}

export type DemoEvent = { atS: number; kind: 'start' | 'signal' | 'link' | 'arrived'; text: string; signalId?: string; state?: DemoSignalState; via?: Via; online?: boolean }

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${config.backendUrl}${path}`)
  if (!res.ok) throw new Error(`${path}: ${res.status}`)
  return (await res.json()) as T
}

export const fetchDemoRoute = () => getJson<DemoRoute>('/api/demo/route')
export const fetchDemoScenarios = () => getJson<DemoScenario[]>('/api/demo/scenarios')

const R = 6_371_000
const rad = (d: number) => (d * Math.PI) / 180
function haversineM(a: LatLngTuple, b: LatLngTuple) {
  const h = Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

/**
 * The point a distance (route metres, as the server counts them) along the demo route. The
 * route's distance and its geometry's own length differ by a few metres, so it scales, as the
 * demo engine does.
 */
export function pointAlongRoute(route: DemoRoute, m: number): LatLngTuple {
  const line = route.route.geometry
  const lengths = line.map((p, i) => (i ? haversineM(line[i - 1], p) : 0))
  const total = lengths.reduce((s, x) => s + x, 0)
  const target = Math.max(0, Math.min(total, m * (total / route.route.distanceM)))
  let walked = 0
  for (let i = 1; i < line.length; i++) {
    const seg = lengths[i]
    if (seg > 0 && walked + seg >= target) {
      const f = (target - walked) / seg
      return [line[i - 1][0] + f * (line[i][0] - line[i - 1][0]), line[i - 1][1] + f * (line[i][1] - line[i - 1][1])]
    }
    walked += seg
  }
  return line[line.length - 1]
}

/**
 * What the control room keeps from the frames it has seen: the latest frame, the last GPS fix
 * (with the speed measured between fixes) and when the ambulance started waiting at a signal.
 */
export type DemoView = {
  frame: DemoFrame | null
  lastFix: { lat: number; lng: number; alongM: number; storyS: number; speedMps: number } | null
  wait: { signalId: string; startS: number } | null
}
export const emptyView: DemoView = { frame: null, lastFix: null, wait: null }

export function nextView(prev: DemoView, frame: DemoFrame): DemoView {
  // A new scenario, or the clock went back (reset): forget what was tracked.
  const fresh = !prev.frame || prev.frame.scenario !== frame.scenario || frame.storyS < prev.frame.storyS
  const p = fresh ? emptyView : prev
  let lastFix = p.lastFix
  if (frame.position === 'gps') {
    const dt = lastFix ? frame.storyS - lastFix.storyS : 0
    const measured = lastFix && dt > 0 ? (frame.distanceAlongM - lastFix.alongM) / dt : 0
    lastFix = { lat: frame.lat, lng: frame.lng, alongM: frame.distanceAlongM, storyS: frame.storyS, speedMps: measured > 0 ? measured : (lastFix?.speedMps ?? 0) }
  }
  const wait = frame.waitingAt ? (p.wait?.signalId === frame.waitingAt ? p.wait : { signalId: frame.waitingAt, startS: frame.storyS }) : null
  return { frame, lastFix, wait }
}

/**
 * Where the server would place the ambulance while the phone is offline: the last fix moved on
 * at the last measured speed. The uncertainty radius grows with the age of that fix.
 * ILLUSTRATIVE until the back end reports its own confidence (task R4): 20 m plus 4 m per
 * second since the last fix, at most 400 m.
 */
export function predictedPosition(route: DemoRoute, view: DemoView): { lat: number; lng: number; radiusM: number } | null {
  const { frame, lastFix } = view
  if (!frame || frame.online || !lastFix) return null
  const age = Math.max(0, frame.storyS - lastFix.storyS)
  const [lat, lng] = pointAlongRoute(route, Math.min(route.route.distanceM, lastFix.alongM + lastFix.speedMps * age))
  return { lat, lng, radiusM: Math.min(400, 20 + 4 * age) }
}

/** Story seconds as m:ss. */
export const clock = (s: number) => {
  const t = Math.max(0, Math.round(s))
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`
}
