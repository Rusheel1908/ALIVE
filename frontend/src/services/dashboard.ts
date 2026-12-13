/**
 * The server dashboard in the control room (?control only): signal health, failure reports and
 * per-signal timing figures, from what the server's demo engine reports. Everything here is
 * SIMULATED: demo signals on a demo route, never real signal control.
 *
 * Signal health is the server's view of its simulated controllers (each frame's controllers:
 * last heartbeat and health), and the failure reports are its signal network's events: a
 * neighbour reporting a signal silent, the server confirming it, and the phone's link.
 *
 * The timing figures are worked out here from the frame (the server's position or, offline, its
 * estimate, its green plan and its relay), not taken from Dr Darwin Brain. When the back end
 * forwards the Brain's own ETAs (backend/src/brain.ts, BrainEta), show those instead.
 */
import { hasSignalNetwork } from './signalMessages'
import type { DemoEvent, DemoHealth, DemoRoute, DemoSignalState, DemoStatus, DemoView, Via } from './demo'

/** A demo event and the wall-clock time the control room received it. */
export type ReceivedDemoEvent = DemoEvent & { receivedAt: number }

// ---------- signal health ----------

/** green = healthy, amber = waiting on a confirmation or lagging, red = fault, grey = unknown. */
export type Health = 'healthy' | 'waiting' | 'fault' | 'unknown'

export type SignalHealthRow = {
  id: string
  name: string
  /** null when there is nothing to judge by (no demo, or no ALIVE network in the scenario). */
  online: boolean | null
  /** Story seconds of the last heartbeat, or null when there is none. */
  lastHeartbeatS: number | null
  health: Health
  note: string
}

/** Frames come about every 250 ms; none for this long (wall clock) while the demo runs counts as lagging. */
export const LAG_MS = 2_000

const healthNote: Record<DemoHealth, string> = {
  ok: '',
  suspected: 'Neighbours report it silent; not confirmed yet',
  failed: 'Confirmed failed: out of the green plan',
  checking: 'Heard again: being checked before it rejoins the plan',
}
const healthOf: Record<DemoHealth, Health> = { ok: 'healthy', suspected: 'waiting', checking: 'waiting', failed: 'fault' }

const healthyNote: Partial<Record<DemoSignalState, string>> = {
  green: 'Holding green for the ambulance',
  passed: 'Ambulance through',
  restored: 'Back to its usual cycle',
}

/**
 * The server's view of each signal: its controller's last heartbeat and health from the latest
 * frame, a green that was never confirmed, and a lagging feed. Pure: the same inputs always give
 * the same rows. events are newest first; frameReceivedAt and now are wall-clock ms.
 */
export function signalHealth(route: DemoRoute, status: DemoStatus | null, view: DemoView, events: DemoEvent[], frameReceivedAt: number | null, now: number): SignalHealthRow[] {
  const frame = view.frame
  return route.signals.map((sig): SignalHealthRow => {
    const base = { id: sig.id, name: sig.name }
    if (!status || !frame) return { ...base, online: null, lastHeartbeatS: null, health: 'unknown', note: 'No demo running' }
    if (!hasSignalNetwork(frame.scenario)) return { ...base, online: null, lastHeartbeatS: null, health: 'unknown', note: 'No ALIVE network in this scenario' }
    const state = frame.signals.find((s) => s.id === sig.id)?.state ?? 'normal'
    const c = frame.controllers.find((x) => x.id === sig.id)
    const lastHeartbeatS = c?.lastHeartbeatS ?? null
    const h = c?.health ?? 'ok'
    // Online as far as the server knows: until it confirms a failure, a quiet controller still counts.
    const beat = { ...base, online: h !== 'failed', lastHeartbeatS }
    if (h !== 'ok') return { ...beat, health: healthOf[h], note: healthNote[h] }
    // A green that was never confirmed stays a fault for the rest of the run.
    if (state === 'fault' || events.some((e) => e.kind === 'signal' && e.signalId === sig.id && e.state === 'fault')) return { ...beat, health: 'fault', note: 'Green asked, never confirmed' }
    if (state === 'requested') return { ...beat, health: 'waiting', note: 'Green requested, no confirmation yet' }
    const lagMs = status.state === 'running' && frameReceivedAt !== null ? now - frameReceivedAt : 0
    if (lagMs > LAG_MS) return { ...beat, health: 'waiting', note: `Lagging: no update for ${Math.round(lagMs / 1000)} s` }
    return { ...beat, health: 'healthy', note: healthyNote[state] ?? 'Usual cycle' }
  })
}

// ---------- failure reports ----------

/** Who raised a report: the server, or a neighbouring signal (S02 reporting S03 silent over LoRa). */
export type Reporter = { kind: 'server' } | { kind: 'signal'; signalId: string }

export type FailureReport = {
  key: string
  /** Story seconds, or null for a report that is not from the demo story. */
  storyS: number | null
  /** Wall-clock ms when the control room received it. */
  receivedAt: number
  /** The signal it is about, or null for the phone's link. */
  signalId: string | null
  what: string
  detail: string
  reportedBy: Reporter
  /** Whether it can clear (a silent signal heard again, the link back), and when it did (null while it stands). */
  clears: boolean
  resolvedS: number | null
}

export const reporterLabel = (r: Reporter) => (r.kind === 'server' ? 'ALIVE server (demo engine)' : `Signal ${r.signalId}`)

/**
 * Failure reports, newest first (events are newest first too): a neighbour reporting a signal
 * silent, the server confirming it failed, a green never confirmed, and the phone losing its
 * internet. A signal's reports clear when it is heard again or back in the plan, the phone's when it is back online.
 */
export function failureReports(events: ReceivedDemoEvent[]): FailureReport[] {
  const out: FailureReport[] = []
  const oldestFirst = [...events].reverse()
  const clear = (signalId: string | null, atS: number) => {
    for (const r of out) if (r.clears && r.signalId === signalId && r.resolvedS === null) r.resolvedS = atS
  }
  oldestFirst.forEach((e, i) => {
    const base = { key: `${e.atS}-${i}`, storyS: e.atS, receivedAt: e.receivedAt, detail: e.text, resolvedS: null }
    if (e.kind === 'network' && e.signalId && e.reporter) {
      if (e.state === 'normal') return clear(e.signalId, e.atS) // heard again before it was confirmed: a false alarm
      out.push({ ...base, signalId: e.signalId, what: `${e.signalId} silent`, reportedBy: { kind: 'signal', signalId: e.reporter }, clears: true })
    } else if (e.kind === 'network' && e.signalId && e.state === 'out') {
      out.push({ ...base, signalId: e.signalId, what: `${e.signalId} confirmed failed`, reportedBy: { kind: 'server' }, clears: true })
    } else if (e.kind === 'network' && e.signalId && e.state === 'restored') {
      clear(e.signalId, e.atS)
    } else if (e.kind === 'signal' && e.state === 'fault' && e.signalId) {
      out.push({ ...base, signalId: e.signalId, what: `${e.signalId}: no confirmation of the green`, reportedBy: { kind: 'server' }, clears: false })
    } else if (e.kind === 'link' && e.online === false) {
      out.push({ ...base, signalId: null, what: 'Phone lost its internet', reportedBy: { kind: 'server' }, clears: true })
    } else if (e.kind === 'link' && e.online) {
      clear(null, e.atS)
    }
  })
  return out.reverse()
}

// ---------- Dr Darwin calculations (done here, not by the Brain) ----------

/**
 * Mirrors defaultSettings() in backend/src/demoEngine.ts: the server asks a signal for a green
 * 60 story seconds before the ambulance reaches it, and the signal is green 20 s before. Keep
 * these in step if the back end changes its defaults.
 */
export const REQUEST_LEAD_S = 60
export const GREEN_LEAD_S = 20

/** Below this the measured speed is treated as "not moving" and the planned average is used. */
const MIN_SPEED_MPS = 0.5

export type DarwinRow = {
  id: string
  name: string
  state: DemoSignalState
  passed: boolean
  /** Metres left along the route to the signal (0 once passed). */
  distanceM: number
  etaS: number | null
  /** Seconds until the green request is due and until the signal must be green; negative means already due. */
  requestInS: number | null
  greenInS: number | null
  /** How the signal is or would be reached, null when the scenario has no ALIVE network. */
  via: Via | null
  /** true when via is what would be used next (from the server's relay), not what the server used. */
  viaPlanned: boolean
  /** false when the server has taken the signal out of its green plan (failed). */
  inPlan: boolean
}

export type DarwinCalc = { speedMps: number; speedSource: 'measured' | 'planned'; position: 'gps' | 'estimated'; confidence: number; rows: DarwinRow[] }

/**
 * Per-signal distance, ETA, request timing and route, from the latest demo frame: from the
 * server's position, or its estimate while the phone is offline, as the server itself works. Pure.
 */
export function darwinCalculations(route: DemoRoute, view: DemoView): DarwinCalc | null {
  const frame = view.frame
  if (!frame) return null
  const measured = view.lastFix?.speedMps ?? 0
  const planned = route.route.distanceM / route.timings.withAlive.journeyS
  const speedSource = measured > MIN_SPEED_MPS ? 'measured' : 'planned'
  const speedMps = speedSource === 'measured' ? measured : planned
  const network = hasSignalNetwork(frame.scenario)
  const atM = !frame.online && frame.estimate ? frame.estimate.distanceAlongM : frame.distanceAlongM
  const rows = route.signals.map((sig): DarwinRow => {
    const s = frame.signals.find((x) => x.id === sig.id)
    const state = s?.state ?? 'normal'
    const left = sig.distanceAlongM - atM
    const passed = state === 'passed' || state === 'restored' || left < 0
    const etaS = passed ? null : Math.max(0, left) / speedMps
    const hop = frame.relay.find((h) => h.to === sig.id)
    const via = !network ? null : (s?.via ?? (frame.online ? (hop?.via ?? 'server') : 'lora'))
    return {
      id: sig.id,
      name: sig.name,
      state,
      passed,
      distanceM: Math.max(0, left),
      etaS,
      requestInS: etaS === null ? null : etaS - REQUEST_LEAD_S,
      greenInS: etaS === null ? null : etaS - GREEN_LEAD_S,
      via,
      viaPlanned: network && !s?.via,
      inPlan: !network || frame.plan.includes(sig.id),
    }
  })
  return { speedMps, speedSource, position: frame.position, confidence: frame.confidence, rows }
}
