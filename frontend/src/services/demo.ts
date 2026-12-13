/**
 * The demo, as the control room sees it: types that mirror backend/src/demoEngine.ts and
 * backend/src/demoRoute.ts, and the two read-only demo endpoints. Everything here is simulated:
 * a demo route, demo signals and illustrative timings, never a live trip.
 */
import { config } from '../config'

export type ScenarioId = 'without-alive' | 'with-alive' | 'signal-failure' | 'internet-loss'
export type DemoSignalState = 'normal' | 'red' | 'requested' | 'green' | 'fault' | 'passed' | 'restored' | 'suspected' | 'out' | 'checking' | 'withheld'
export type DemoHealth = 'ok' | 'suspected' | 'failed' | 'checking'
export type DemoRelayHop = { from: string; to: string; via: Via; distanceM: number | null }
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
  /** Age of the last GPS fix, the confidence in the position (0 to 1), and the server's estimate while offline. */
  positionAgeS: number
  confidence: number
  estimate: { distanceAlongM: number; lat: number; lng: number } | null
  signals: { id: string; state: DemoSignalState; via: Via | null }[]
  /** The simulated controllers, the signals in the green plan and the relay that alerts them. */
  controllers: { id: string; up: boolean; health: DemoHealth; lastHeartbeatS: number | null }[]
  plan: string[]
  relay: DemoRelayHop[]
  done: boolean
  simulated: true
}

export type DemoEvent = {
  atS: number
  kind: 'start' | 'signal' | 'link' | 'network' | 'brain' | 'position' | 'arrived'
  text: string
  signalId?: string
  state?: DemoSignalState
  via?: Via
  online?: boolean
  health?: DemoHealth
  reporter?: string
  plan?: string[]
  relay?: DemoRelayHop[]
  confidence?: number
  errorM?: number
  etas?: { signalId: string; etaS: number }[]
}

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

/** The uncertainty circle: 20 m at full confidence, growing to 400 m as the confidence falls to 0. */
export const uncertaintyM = (confidence: number) => 20 + 380 * (1 - Math.max(0, Math.min(1, confidence)))

/**
 * Where the server places the ambulance while the phone is offline: the demo engine's own
 * estimate (the last GPS fix moved on at the last GPS speed) and its confidence in it, which
 * falls with the age of that fix. Null while the phone is online.
 */
export function predictedPosition(frame: DemoFrame | null): { lat: number; lng: number; radiusM: number; confidence: number; ageS: number } | null {
  if (!frame || frame.online || !frame.estimate) return null
  return { lat: frame.estimate.lat, lng: frame.estimate.lng, radiusM: uncertaintyM(frame.confidence), confidence: frame.confidence, ageS: frame.positionAgeS }
}

/** Story seconds as m:ss. */
export const clock = (s: number) => {
  const t = Math.max(0, Math.round(s))
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`
}

/** One piece of a journey on the comparison timeline: driving, or waiting at a red signal. */
export type JourneyPart = { kind: 'drive' | 'wait'; startS: number; endS: number; signalId?: string }

export type JourneyComparison = {
  withoutAlive: { totalS: number; driveS: number; waitS: number; parts: JourneyPart[] }
  withAlive: { totalS: number; parts: JourneyPart[]; signalAtS: { id: string; atS: number }[] }
  savedS: number
  signals: { id: string; name: string; withoutS: number; withS: number }[]
}

/**
 * Both demo journeys, worked out from the route's illustrative timings the same way the demo
 * engine plans them (backend/src/demoEngine.ts): without ALIVE the ambulance drives at one speed
 * and waits its full red at every signal; with ALIVE it drives the whole route in the With ALIVE
 * journey time and waits at none. Computed, not typed in, so it follows the timings if they change.
 */
export function compareJourneys(route: DemoRoute): JourneyComparison {
  const t = route.timings
  const D = route.route.distanceM
  const signals = [...route.signals].sort((a, b) => a.distanceAlongM - b.distanceAlongM)

  const parts: JourneyPart[] = []
  let atM = 0
  let atS = 0
  const drive = (toM: number) => {
    if (toM <= atM) return
    const endS = atS + ((toM - atM) / D) * t.withoutAlive.driveS
    parts.push({ kind: 'drive', startS: atS, endS })
    atM = toM
    atS = endS
  }
  for (const s of signals) {
    drive(s.distanceAlongM)
    const w = t.withoutAlive.waitsS[s.id] ?? 0
    if (w > 0) {
      parts.push({ kind: 'wait', startS: atS, endS: atS + w, signalId: s.id })
      atS += w
    }
  }
  drive(D)
  const withoutTotal = atS
  const waitS = withoutTotal - t.withoutAlive.driveS

  const withTotal = t.withAlive.journeyS
  return {
    withoutAlive: { totalS: withoutTotal, driveS: t.withoutAlive.driveS, waitS, parts },
    withAlive: { totalS: withTotal, parts: [{ kind: 'drive', startS: 0, endS: withTotal }], signalAtS: signals.map((s) => ({ id: s.id, atS: (s.distanceAlongM / D) * withTotal })) },
    savedS: withoutTotal - withTotal,
    signals: signals.map((s) => ({ id: s.id, name: s.name, withoutS: t.withoutAlive.waitsS[s.id] ?? 0, withS: 0 })),
  }
}

/**
 * Seconds as spoken minutes for the audience: "20 min" when it is close to a whole minute,
 * otherwise the two minutes it falls between, "6–7 min", so a 6:30 journey is not overstated.
 */
export function minutesText(s: number) {
  const m = Math.max(0, s) / 60
  if (Math.abs(m - Math.round(m)) < 0.1) return `${Math.round(m)} min`
  return `${Math.floor(m)}–${Math.ceil(m)} min`
}
