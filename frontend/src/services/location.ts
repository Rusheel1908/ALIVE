import { config } from '../config'
import { bearing, haversine } from '../lib/geo'
import { createStore, useStore } from '../lib/store'

export type Fix = {
  lat: number
  lng: number
  accuracy: number
  heading: number | null
  speed: number | null
  at: number
  /** Direction of travel: GPS heading when moving, otherwise worked out from the last movement. */
  course: number | null
}

let lastMoved: { lat: number; lng: number } | null = null
let lastCourse: number | null = null

function courseFor(lat: number, lng: number, heading: number | null, speed: number | null): number | null {
  const p = { lat, lng }
  if (heading !== null && Number.isFinite(heading) && (speed ?? 0) > 1.5) lastCourse = heading
  else if (lastMoved && haversine(lastMoved, p) > 6) lastCourse = bearing(lastMoved, p)
  if (!lastMoved || haversine(lastMoved, p) > 6) lastMoved = p
  return lastCourse
}

export type LocationStatus = 'off' | 'waiting' | 'ok' | 'lost' | 'denied' | 'unsupported'

type LocationState = { status: LocationStatus; fix: Fix | null; lastFixAt: number | null }

export const locationStore = createStore<LocationState>({ status: 'off', fix: null, lastFixAt: null })
export const useLocation = () => useStore(locationStore)

const fixListeners = new Set<(fix: Fix) => void>()
let watchId: number | null = null
let staleTimer: number | null = null

/** Called with every new GPS fix (live trip tracking subscribes to this). */
export function onFix(listener: (fix: Fix) => void): () => void {
  fixListeners.add(listener)
  return () => fixListeners.delete(listener)
}

/** Start continuous tracking (aims for updates every 2–3 s; the device decides the real rate). */
export function startTracking(): void {
  if (watchId !== null) return
  if (!('geolocation' in navigator)) {
    locationStore.set((s) => ({ ...s, status: 'unsupported' }))
    return
  }
  locationStore.set((s) => ({ ...s, status: s.fix ? s.status : 'waiting' }))
  const options: PositionOptions = { enableHighAccuracy: true, maximumAge: 0, timeout: 10_000 }
  const onPosition = (pos: GeolocationPosition) => {
    const heading = pos.coords.heading ?? null
    const speed = pos.coords.speed ?? null
    const fix: Fix = {
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
      accuracy: pos.coords.accuracy,
      heading,
      speed,
      at: pos.timestamp || Date.now(),
      course: courseFor(pos.coords.latitude, pos.coords.longitude, heading, speed),
    }
    locationStore.set({ status: 'ok', fix, lastFixAt: Date.now() })
    fixListeners.forEach((l) => l(fix))
  }
  const onError = (err: GeolocationPositionError) => {
    // A single slow reading is not "lost": the timer below decides that (no position for 15 s).
    if (err.code === err.PERMISSION_DENIED) locationStore.set((s) => ({ ...s, status: 'denied' }))
  }
  watchId = navigator.geolocation.watchPosition(onPosition, onError, options)

  // Many devices send no new reading while standing still (e.g. stopped at a signal). When readings
  // go quiet, ask for a fresh position; GPS counts as lost only if that also fails for 15 s.
  let polling = false
  staleTimer = window.setInterval(() => {
    const s = locationStore.get()
    const quietMs = s.lastFixAt ? Date.now() - s.lastFixAt : Infinity
    if (quietMs > 4_000 && !polling) {
      polling = true
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          polling = false
          onPosition(pos)
        },
        (err) => {
          polling = false
          onError(err)
        },
        options,
      )
    }
    if (s.status === 'ok' && quietMs > config.gpsStaleMs) locationStore.set({ ...s, status: 'lost' })
  }, 2_000)
}

export function stopTracking(): void {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId)
  if (staleTimer !== null) clearInterval(staleTimer)
  watchId = null
  staleTimer = null
  locationStore.set((s) => ({ ...s, status: 'off' }))
}

/** One-off request, used on the permissions screen to trigger the browser's prompt. */
export function requestOnce(): Promise<boolean> {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) return resolve(false)
    navigator.geolocation.getCurrentPosition(
      () => resolve(true),
      (err) => resolve(err.code !== err.PERMISSION_DENIED),
      { enableHighAccuracy: true, timeout: 15_000 },
    )
  })
}
