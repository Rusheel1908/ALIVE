import { config } from '../config'
import { newTripId } from '../lib/crypto'
import { cumulativeDistances, haversine, projectOnLine, type LatLng } from '../lib/geo'
import { load, save } from '../lib/storage'
import { createStore, useStore } from '../lib/store'
import { tr } from '../i18n'
import * as coordination from '../services/coordination'
import { locationStore, onFix, type Fix } from '../services/location'
import { notify } from '../services/notifications'
import { speak } from '../services/voice'
import { fetchTrip, fetchTripHistory, type ServerTrip } from '../services/tripHistory'
import type { AliveEventType } from '../services/coordination'
import type { Place, RouteInfo, Signal, SignalState, Trip, TripEventType, TripState, TripStats } from '../types'

type TripStoreState = { active: Trip | null; history: Trip[] }

export const tripStore = createStore<TripStoreState>({ active: null, history: [] })
export const useTrips = () => useStore(tripStore)

let owner: string | null = null
let authToken: string | null = null

export function loadTrips(driverId: string, token?: string): void {
  owner = driverId
  authToken = token ?? null
  tripStore.set({ active: load<Trip | null>(`trip.active.${driverId}`, null), history: load<Trip[]>(`trip.history.${driverId}`, []) })
  void syncTripHistory()
}

// ---------- trip history from the server ----------

/** A trip the server has but this phone does not (e.g. recorded on another phone). */
function fromServer(st: ServerTrip): Trip | null {
  if (!st.stats) return null
  const summary = st.route as { distanceM?: number; durationS?: number; provider?: string; geometry?: [number, number][] } | null
  const geometry = Array.isArray(summary?.geometry) ? summary.geometry.map(([lat, lng]) => ({ lat, lng })) : []
  const route: RouteInfo | null = geometry.length
    ? { geometry, cumulative: cumulativeDistances(geometry), distanceM: summary?.distanceM ?? 0, durationS: summary?.durationS ?? 0, provider: summary?.provider ?? 'server' }
    : null
  const start = st.start as (LatLng & { label?: string }) | null
  return {
    id: st.tripId,
    driverId: st.driverId,
    state: st.stats.outcome === 'completed' ? 'completed' : 'cancelled',
    start: start && Number.isFinite(start.lat) ? start : { lat: NaN, lng: NaN },
    hospital: (st.hospital as Place | null) ?? null,
    route,
    signals: st.signals.map((x) => ({
      id: x.id,
      name: x.name,
      location: x.location,
      distanceAlongM: x.distanceAlongM,
      state: x.state as SignalState,
      verified: x.verified,
      source: 'server' as const,
    })),
    createdAt: st.startedAt,
    startedAt: st.startedAt,
    endedAt: st.endedAt ?? undefined,
    progressAlongM: 0,
    offRouteM: 0,
    distanceTravelledM: st.stats.distanceM,
    path: [],
    events: [],
    hospitalChanges: 0,
    stats: {
      durationS: st.stats.durationS,
      distanceM: st.stats.distanceM,
      signalsCoordinated: st.stats.signalsCoordinated,
      signalsConfirmed: st.stats.signalsConfirmed,
      estimatedSavedS: st.stats.estimatedSavedS ?? st.stats.signalsCoordinated * config.assumedSignalDelayS,
      calculatedSavedS: st.stats.calculatedSavedS,
      calculatedFrom: st.stats.signalSavings.filter((x) => x.covered).length,
      completedAt: st.stats.completedAt,
      outcome: st.stats.outcome,
    },
  }
}

/** Adds the server's calculated time saved to trips on this phone, and adds trips only the server has. */
function mergeServerTrips(local: Trip[], server: ServerTrip[]): Trip[] {
  const byId = new Map(local.map((t) => [t.id, t]))
  for (const st of server) {
    if (!st.stats) continue
    const mine = byId.get(st.tripId)
    if (mine?.stats) {
      byId.set(st.tripId, {
        ...mine,
        stats: { ...mine.stats, calculatedSavedS: st.stats.calculatedSavedS, calculatedFrom: st.stats.signalSavings.filter((x) => x.covered).length },
      })
    } else if (!mine) {
      const t = fromServer(st)
      if (t) byId.set(t.id, t)
    }
  }
  return [...byId.values()].sort((a, b) => (b.startedAt ?? b.createdAt) - (a.startedAt ?? a.createdAt))
}

function applyServerTrips(server: ServerTrip[], forOwner: string) {
  if (owner !== forOwner || !server.length) return
  tripStore.set((s) => ({ ...s, history: mergeServerTrips(s.history, server) }))
  persist()
}

/** Fetches the trip history from the server and merges it in. Quietly does nothing while offline. */
export async function syncTripHistory(): Promise<void> {
  if (config.authMode === 'local' || !authToken || !owner) return
  const forOwner = owner
  const server = await fetchTripHistory(authToken)
  if (server) applyServerTrips(server, forOwner)
}

async function refreshTrip(tripId: string): Promise<void> {
  if (config.authMode === 'local' || !authToken || !owner) return
  const forOwner = owner
  const st = await fetchTrip(authToken, tripId)
  if (st) applyServerTrips([st], forOwner)
}

function persist() {
  if (!owner) return
  const { active, history } = tripStore.get()
  save(`trip.active.${owner}`, active)
  save(`trip.history.${owner}`, history)
}

export const tripInProgress = () => tripStore.get().active?.state === 'going_to_hospital'

// ---------- state machine ----------

const allowed: Record<TripState, TripState[]> = {
  choosing_hospital: ['route_preview'],
  route_preview: ['choosing_hospital', 'going_to_hospital'],
  going_to_hospital: ['reached_hospital', 'cancelled'],
  reached_hospital: ['completed'],
  completed: [],
  cancelled: [],
}

function to(t: Trip, next: TripState): Trip {
  if (!allowed[t.state].includes(next)) throw new Error(`Invalid trip transition: ${t.state} → ${next}`)
  return { ...t, state: next }
}

function update(fn: (t: Trip) => Trip) {
  const { active } = tripStore.get()
  if (!active) return
  tripStore.set((s) => ({ ...s, active: fn(active) }))
  persist()
}

/** Records an event on the trip; if `send` is given it is also sent to the server. */
function record(t: Trip, type: TripEventType, data: Record<string, unknown> = {}, send?: AliveEventType): Trip {
  const at = Date.now()
  if (send) {
    const id = coordination.send(send, t.id, data)
    return { ...t, events: [...t.events, { id, type, at, data, synced: false }] }
  }
  return { ...t, events: [...t.events, { id: `${type}-${at}`, type, at, data, synced: false, localOnly: true }] }
}

const routeSummary = (r: RouteInfo | null) =>
  r && { distanceM: Math.round(r.distanceM), durationS: Math.round(r.durationS), provider: r.provider, geometry: r.geometry.map((p) => [p.lat, p.lng]) }
const signalSummary = (signals: Signal[]) => signals.map((s) => ({ id: s.id, name: s.name, location: s.location, distanceAlongM: Math.round(s.distanceAlongM) }))

// ---------- actions ----------

export function beginTrip(driverId: string, start: LatLng): Trip {
  const existing = tripStore.get().active
  if (existing && existing.state === 'going_to_hospital') return existing
  const trip: Trip = {
    id: newTripId(),
    driverId,
    state: 'choosing_hospital',
    start,
    hospital: null,
    route: null,
    signals: [],
    createdAt: Date.now(),
    progressAlongM: 0,
    offRouteM: 0,
    distanceTravelledM: 0,
    path: [],
    events: [],
    hospitalChanges: 0,
  }
  tripStore.set((s) => ({ ...s, active: trip }))
  persist()
  return trip
}

/** Drops a trip that was never started (driver backed out before START TRIP). */
export function discardDraft(): void {
  const t = tripStore.get().active
  if (t && (t.state === 'choosing_hospital' || t.state === 'route_preview')) {
    tripStore.set((s) => ({ ...s, active: null }))
    persist()
  }
}

/** Before the trip starts, the starting point follows the driver's current GPS position. */
export function setStart(p: LatLng): void {
  update((t) => (t.state === 'choosing_hospital' || t.state === 'route_preview' ? { ...t, start: { lat: p.lat, lng: p.lng } } : t))
}

export function selectHospital(place: Place): void {
  update((t) => ({ ...to(t, 'route_preview'), hospital: place, route: null, signals: [] }))
}

export function backToHospitalChoice(): void {
  update((t) => to(t, 'choosing_hospital'))
}

export function setPlan(route: RouteInfo, signals: Signal[], signalsAvailable: boolean): void {
  update((t) => (t.state === 'route_preview' ? { ...t, route, signals, signalsAvailable } : t))
}

export function startTrip(): void {
  update((t) => {
    if (!t.route || !t.hospital) throw new Error('Route not ready')
    const started = { ...to(t, 'going_to_hospital'), startedAt: Date.now() }
    return record(
      started,
      'trip_started',
      { start: t.start, hospital: t.hospital, route: routeSummary(t.route), signals: signalSummary(t.signals) },
      'trip_started',
    )
  })
  speak(tr('voice_trip_started'), `${tripStore.get().active?.id}:start`)
}

/** New destination (or a new route to the same one) during a live trip. */
export function changeRoute(place: Place, route: RouteInfo, signals: Signal[], signalsAvailable: boolean, reason: 'hospital_changed' | 'reroute'): void {
  update((t) => {
    if (t.state !== 'going_to_hospital') return t
    const newIds = new Set(signals.map((s) => s.id))
    const released = t.signals.filter((s) => s.state !== 'passed' && !newIds.has(s.id)).map((s) => s.id)
    let next = t
    if (released.length) next = record(next, 'signals_released', { signalIds: released, reason }, 'signals_released')
    const kept = new Map(t.signals.map((s) => [s.id, s]))
    const merged = signals.map((s) => {
      const old = kept.get(s.id)
      return old ? { ...s, state: old.state, verified: old.verified, source: old.source, everRequested: old.everRequested, everConfirmed: old.everConfirmed } : s
    })
    next = { ...next, hospital: place, route, signals: merged, signalsAvailable, progressAlongM: 0, offRouteM: 0, hospitalChanges: t.hospitalChanges + (reason === 'hospital_changed' ? 1 : 0) }
    return record(next, 'hospital_changed', { reason, hospital: place, route: routeSummary(route), signals: signalSummary(signals) }, 'hospital_changed')
  })
}

const order: SignalState[] = ['waiting', 'priority_requested', 'turning_green', 'green_confirmed', 'passed']

export function applySignalStatus(m: coordination.SignalStatusMessage): void {
  const t = tripStore.get().active
  if (!t || t.id !== m.tripId || t.state !== 'going_to_hospital') return
  const sig = t.signals.find((s) => s.id === m.signalId)
  if (!sig || !order.includes(m.state)) return
  const verified = Boolean(m.verified)
  update((trip) => {
    const signals = trip.signals.map((s) =>
      s.id !== m.signalId
        ? s
        : {
            ...s,
            state: m.state,
            verified,
            source: 'server' as const,
            updatedAt: m.at || Date.now(),
            everRequested: s.everRequested || order.indexOf(m.state) >= 1,
            everConfirmed: s.everConfirmed || (m.state === 'green_confirmed' && verified),
          },
    )
    const next = { ...trip, signals }
    return { ...next, events: [...next.events, { id: `sig-${m.signalId}-${m.state}-${m.at}`, type: 'signal_status', at: Date.now(), data: { ...m }, synced: true }] }
  })
  if (m.state === 'priority_requested') speak(tr('voice_priority'), `${t.id}:${sig.id}:req`)
  if (m.state === 'green_confirmed' && verified) speak(tr('voice_green'), `${t.id}:${sig.id}:green`)
  if (m.state === 'passed' && verified) speak(tr('voice_passed'), `${t.id}:${sig.id}:passed`)
}

let lastGpsSentAt = 0

function handleFix(fix: Fix): void {
  const t = tripStore.get().active
  if (!t || t.state !== 'going_to_hospital' || !t.route) return
  const p = { lat: fix.lat, lng: fix.lng }
  const good = fix.accuracy <= config.lowAccuracyM
  const proj = projectOnLine(p, t.route.geometry, t.route.cumulative)
  const prev = t.path[t.path.length - 1]
  const step = prev ? haversine(prev, p) : 0
  const addDistance = good && prev && prev.accuracy <= config.lowAccuracyM && step > 3 && step < 500

  let next: Trip = {
    ...t,
    path: [...t.path, { ...p, at: fix.at, accuracy: Math.round(fix.accuracy) }],
    distanceTravelledM: t.distanceTravelledM + (addDistance ? step : 0),
    lastFixAt: fix.at,
  }

  // Progress along the route is only trusted from a reasonably accurate fix.
  if (fix.accuracy <= config.lowAccuracyM * 2) {
    next = { ...next, progressAlongM: proj.along, offRouteM: proj.offset }
    if (good && proj.offset <= 40) {
      for (const s of next.signals) {
        if (s.state !== 'passed' && proj.along > s.distanceAlongM + config.passMarginM) {
          next = {
            ...next,
            signals: next.signals.map((x) => (x.id === s.id ? { ...x, state: 'passed', verified: false, source: 'gps', updatedAt: Date.now() } : x)),
          }
          next = record(next, 'signal_passed_gps', { signalId: s.id, name: s.name }, 'signal_passed_gps')
          speak(tr('voice_passed'), `${t.id}:${s.id}:passed`)
        }
      }
    }
    const upcoming = next.signals.find((s) => s.state !== 'passed')
    if (upcoming && upcoming.distanceAlongM - proj.along < config.approachAlertM) {
      speak(tr('voice_approaching'), `${t.id}:${upcoming.id}:approach`, 10 * 60_000)
    }
    if (proj.offset > config.offRouteM && good) speak(tr('voice_off_route'), `${t.id}:offroute`, 90_000)
  }

  tripStore.set((s) => ({ ...s, active: next }))
  persist()

  if (fix.at - lastGpsSentAt >= config.gpsSendIntervalMs) {
    lastGpsSentAt = fix.at
    coordination.send('gps', t.id, {
      lat: fix.lat,
      lng: fix.lng,
      accuracy: fix.accuracy,
      speed: fix.speed,
      heading: fix.heading,
      distanceAlongM: Math.round(next.progressAlongM),
      offRouteM: Math.round(next.offRouteM),
      lowConfidence: !good,
    })
  }
}

export type ArrivalCheck = { ok: true } | { ok: false; distanceM: number | null }

/** Ends the trip at the hospital. Without `confirmed`, it checks the GPS position first. */
export function reachHospital(confirmed: boolean): ArrivalCheck {
  const t = tripStore.get().active
  if (!t || t.state !== 'going_to_hospital' || !t.hospital) return { ok: false, distanceM: null }
  const fix = locationStore.get().fix
  const distanceM = fix ? haversine(fix, t.hospital.location) : null
  const near = fix !== null && distanceM !== null && distanceM <= config.arrivalRadiusM && fix.accuracy <= config.lowAccuracyM * 2
  if (!near && !confirmed) return { ok: false, distanceM }
  update((trip) =>
    record(to(trip, 'reached_hospital'), 'hospital_arrival', { distanceToHospitalM: distanceM && Math.round(distanceM), confirmedByDriver: !near }, 'hospital_arrival'),
  )
  speak(tr('voice_arrived'), `${t.id}:arrived`)
  finish('completed')
  return { ok: true }
}

export function cancelTrip(): void {
  const t = tripStore.get().active
  if (!t || t.state !== 'going_to_hospital') return
  update((trip) => to(trip, 'cancelled'))
  finish('cancelled')
}

function finish(outcome: 'completed' | 'cancelled') {
  const t = tripStore.get().active
  if (!t) return
  const endedAt = Date.now()
  let next = t
  const outstanding = t.signals.filter((s) => s.state !== 'passed').map((s) => s.id)
  if (outstanding.length) next = record(next, 'signals_released', { signalIds: outstanding, reason: outcome }, 'signals_released')
  const stats: TripStats = {
    durationS: Math.round((endedAt - (t.startedAt ?? t.createdAt)) / 1000),
    distanceM: Math.round(t.distanceTravelledM),
    signalsCoordinated: t.signals.filter((s) => s.everRequested).length,
    signalsConfirmed: t.signals.filter((s) => s.everConfirmed).length,
    estimatedSavedS: t.signals.filter((s) => s.everRequested).length * config.assumedSignalDelayS,
    calculatedSavedS: null,
    calculatedFrom: 0,
    completedAt: endedAt,
    outcome,
  }
  if (outcome === 'completed') next = to(next, 'completed')
  next = record({ ...next, endedAt, stats }, outcome === 'completed' ? 'trip_completed' : 'trip_cancelled', { ...stats }, outcome === 'completed' ? 'trip_completed' : 'trip_cancelled')
  tripStore.set((s) => ({ active: null, history: [next, ...s.history] }))
  persist()
  if (outcome === 'completed') notify(tr('notif_completed_title'), tr('notif_completed_body', { id: t.id, hospital: t.hospital?.name ?? '' }))
  else notify(tr('notif_cancelled_title'), t.id)
}

// ---------- background wiring (started once by the app) ----------

let started = false

export function initTripRuntime(): void {
  if (started) return
  started = true
  onFix(handleFix)
  coordination.onSignalStatus(applySignalStatus)
  coordination.onAck((eventId) => {
    const mark = (t: Trip) => (t.events.some((e) => e.id === eventId) ? { ...t, events: t.events.map((e) => (e.id === eventId ? { ...e, synced: true } : e)) } : t)
    tripStore.set((s) => ({ active: s.active && mark(s.active), history: s.history.map(mark) }))
    persist()
    // Once the server has the end of a trip, it has calculated the time saved: fetch it.
    const ended = tripStore.get().history.find((t) => t.events.some((e) => e.id === eventId && (e.type === 'trip_completed' || e.type === 'trip_cancelled')))
    if (ended) void refreshTrip(ended.id)
  })

  let gpsStatus = locationStore.get().status
  locationStore.subscribe(() => {
    const status = locationStore.get().status
    if (status === gpsStatus) return
    const was = gpsStatus
    gpsStatus = status
    if (!tripInProgress()) return
    if (status === 'lost' && was === 'ok') {
      update((t) => record(t, 'gps_lost', { lastFixAt: locationStore.get().lastFixAt }))
      speak(tr('voice_gps_lost'), 'gps-lost', 30_000)
    }
    if (status === 'ok' && was === 'lost') {
      update((t) => record(t, 'gps_restored'))
      speak(tr('voice_gps_restored'), 'gps-restored', 30_000)
    }
  })

  let conn = coordination.coordinationStore.get().connection
  coordination.coordinationStore.subscribe(() => {
    const { connection, everConnected } = coordination.coordinationStore.get()
    if (connection === conn) return
    const was = conn
    conn = connection
    if (!tripInProgress() || !everConnected) return
    if (was === 'connected' && connection !== 'connected') update((t) => record(t, 'network_lost'))
    if (connection === 'connected' && was !== 'connected') {
      update((t) => record(t, 'network_restored'))
      speak(tr('voice_net_restored'), 'net-restored', 30_000)
    }
  })
}
