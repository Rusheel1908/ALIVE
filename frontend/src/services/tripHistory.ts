/**
 * Trip history kept by the ALIVE back end (GET /api/trips/history, GET /api/trips/:tripId).
 * The server measures each trip itself, including the calculated time saved from the GPS
 * trace at each signal. Mirrors ServerTrip in backend/src/trips.ts.
 */
import { config } from '../config'

export type ServerSignalSaving = {
  signalId: string
  name: string
  passedOnGreen: boolean
  covered: boolean
  stoppedS: number
  usualWaitS: number
  savedS: number
  timing: 'junction' | 'city_default'
}

export type ServerTrip = {
  tripId: string
  driverId: string
  status: 'live' | 'completed' | 'cancelled' | 'abandoned'
  startedAt: number
  endedAt: number | null
  arrivedAt: number | null
  start: unknown
  hospital: unknown
  route: unknown
  signals: { id: string; name: string; location: { lat: number; lng: number }; distanceAlongM: number; state: string; verified: boolean; passedOnGreen: boolean }[]
  stats: {
    durationS: number
    distanceM: number
    signalsCoordinated: number
    signalsConfirmed: number
    estimatedSavedS: number | null
    calculatedSavedS: number | null
    signalSavings: ServerSignalSaving[]
    completedAt: number
    outcome: 'completed' | 'cancelled'
  } | null
}

async function get<T>(path: string, token: string): Promise<T | null> {
  try {
    const res = await fetch(`${config.backendUrl}${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) })
    return res.ok ? ((await res.json()) as T) : null
  } catch {
    return null
  }
}

/** The driver's finished trips, newest first; null when the server cannot be reached. */
export async function fetchTripHistory(token: string): Promise<ServerTrip[] | null> {
  return (await get<{ trips: ServerTrip[] }>('/api/trips/history', token))?.trips ?? null
}

export async function fetchTrip(token: string, tripId: string): Promise<ServerTrip | null> {
  return (await get<{ trip: ServerTrip }>(`/api/trips/${encodeURIComponent(tripId)}`, token))?.trip ?? null
}
