/**
 * The server dashboard in the control room (?control only): signal health, failure reports and
 * per-signal timing figures. All of it is worked out in the browser from the demo route, the
 * demo frames and the demo events the server already sends. Everything here is SIMULATED: demo
 * signals on a demo route, never real signal control.
 *
 * Signal health is ILLUSTRATIVE until the signal network (task R3): the back end sends no signal
 * heartbeats yet, so signalHealth makes them up from the demo frames (a signal "beats" with every
 * frame, and a faulty one stops from its fault event onward). Once real heartbeats arrive, give
 * signalHealth that data instead; the table only reads SignalHealthRow.
 *
 * The timing figures are calculated here, not by Dr Darwin Brain. When the back end forwards the
 * Brain's own ETAs (backend/src/brain.ts, BrainEta), show those in place of darwinCalculations.
 */
import { hasSignalNetwork } from './signalMessages'
import type { DemoEvent, DemoRoute, DemoSignalState, DemoStatus, DemoView, Via } from './demo'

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

const healthyNote: Partial<Record<DemoSignalState, string>> = {
  green: 'Holding green for the ambulance',
  passed: 'Ambulance through',
  restored: 'Back to its usual cycle',
}

/**
 * ILLUSTRATIVE until the signal network (R3), see the note at the top. Pure: the same inputs
 * always give the same rows. events are newest first; frameReceivedAt and now are wall-clock ms.
 */
export function signalHealth(route: DemoRoute, status: DemoStatus | null, view: DemoView, events: DemoEvent[], frameReceivedAt: number | null, now: number): SignalHealthRow[] {
  const frame = view.frame
  return route.signals.map((sig): SignalHealthRow => {
    const base = { id: sig.id, name: sig.name }
    if (!status || !frame) return { ...base, online: null, lastHeartbeatS: null, health: 'unknown', note: 'No demo running' }
    if (!hasSignalNetwork(frame.scenario)) return { ...base, online: null, lastHeartbeatS: null, health: 'unknown', note: 'No ALIVE network in this scenario' }
    const state = frame.signals.find((s) => s.id === sig.id)?.state ?? 'normal'
    // A signal that never confirmed stops beating at its fault and stays red for the rest of the run.
    const faultAtS = events.find((e) => e.kind === 'signal' && e.signalId === sig.id && e.state === 'fault')?.atS ?? (state === 'fault' ? frame.storyS : null)
    if (faultAtS !== null) return { ...base, online: false, lastHeartbeatS: faultAtS, health: 'fault', note: 'No confirmation; stopped answering' }
    const beat = { ...base, online: true, lastHeartbeatS: frame.storyS }
    if (state === 'requested') return { ...beat, health: 'waiting', note: 'Green requested, no confirmation yet' }
    const lagMs = status.state === 'running' && frameReceivedAt !== null ? now - frameReceivedAt : 0
    if (lagMs > LAG_MS) return { ...beat, health: 'waiting', note: `Lagging: no update for ${Math.round(lagMs / 1000)} s` }
    return { ...beat, health: 'healthy', note: healthyNote[state] ?? 'Usual cycle' }
  })
}

// ---------- failure reports ----------

/**
 * Who raised a report. Today always the server (its demo engine). From R3 the neighbouring
 * signals will report too, e.g. S02 and S04 reporting that S03 stopped answering.
 */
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
  /** Story seconds when it cleared (link back), or null while it stands. */
  resolvedS: number | null
}

export const reporterLabel = (r: Reporter) => (r.kind === 'server' ? 'ALIVE server (demo engine)' : `Signal ${r.signalId}`)

/** Failure reports from the demo's fault and link-lost events, newest first (events are newest first too). */
export function failureReports(events: ReceivedDemoEvent[]): FailureReport[] {
  const out: FailureReport[] = []
  const oldestFirst = [...events].reverse()
  oldestFirst.forEach((e, i) => {
    const key = `${e.atS}-${i}`
    if (e.kind === 'signal' && e.state === 'fault' && e.signalId) {
      out.push({
        key,
        storyS: e.atS,
        receivedAt: e.receivedAt,
        signalId: e.signalId,
        what: `${e.signalId}: no confirmation of the green`,
        detail: e.text,
        reportedBy: { kind: 'server' },
        resolvedS: null,
      })
    } else if (e.kind === 'link' && e.online === false) {
      out.push({ key, storyS: e.atS, receivedAt: e.receivedAt, signalId: null, what: 'Phone lost its internet', detail: e.text, reportedBy: { kind: 'server' }, resolvedS: null })
    } else if (e.kind === 'link' && e.online) {
      const open = out.findLast((r) => r.signalId === null && r.resolvedS === null)
      if (open) open.resolvedS = e.atS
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
  /** true when via is what would be used next (from the phone's link), not what the server used. */
  viaPlanned: boolean
}

export type DarwinCalc = { speedMps: number; speedSource: 'measured' | 'planned'; rows: DarwinRow[] }

/** Per-signal distance, ETA, request timing and route, from the latest demo frame. Pure. */
export function darwinCalculations(route: DemoRoute, view: DemoView): DarwinCalc | null {
  const frame = view.frame
  if (!frame) return null
  const measured = view.lastFix?.speedMps ?? 0
  const planned = route.route.distanceM / route.timings.withAlive.journeyS
  const speedSource = measured > MIN_SPEED_MPS ? 'measured' : 'planned'
  const speedMps = speedSource === 'measured' ? measured : planned
  const network = hasSignalNetwork(frame.scenario)
  const rows = route.signals.map((sig): DarwinRow => {
    const s = frame.signals.find((x) => x.id === sig.id)
    const state = s?.state ?? 'normal'
    const left = sig.distanceAlongM - frame.distanceAlongM
    const passed = state === 'passed' || state === 'restored' || left < 0
    const etaS = passed ? null : Math.max(0, left) / speedMps
    const via = !network ? null : (s?.via ?? (frame.online ? 'server' : 'lora'))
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
    }
  })
  return { speedMps, speedSource, rows }
}
