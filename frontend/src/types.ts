import type { LatLng } from './lib/geo'

export type { LatLng }

export type Approval = 'pending' | 'approved' | 'rejected'

/** A registered driver. Only driver details are kept: no ambulance records. */
export type Driver = {
  driverId: string
  fullName: string
  mobile: string
  employeeId: string
  hospitalId: string
  approval: Approval
  createdAt: number
  approvedAt?: number
}

export type Session = { token: string; driverId: string; expiresAt: number }

export type RegisteredHospital = { id: string; name: string; area: string }

/** A destination hospital found on the map (real OpenStreetMap / search data). */
export type Place = { id: string; name: string; address?: string; location: LatLng; distanceM?: number }

export type RouteInfo = {
  geometry: LatLng[]
  cumulative: number[]
  distanceM: number
  durationS: number
  provider: string
}

/**
 * Signal coordination states, in order. "green_confirmed" may only be shown in green
 * when `verified` is true (confirmed by the signal verification system, never by the app).
 */
export type SignalState = 'waiting' | 'priority_requested' | 'turning_green' | 'green_confirmed' | 'passed'

export type Signal = {
  id: string
  name: string
  location: LatLng
  distanceAlongM: number
  state: SignalState
  /** True only when the state was confirmed by the signal controller / camera, via the server. */
  verified: boolean
  /** Who last set the state: nobody yet, the server, or the app's own GPS (passage only). */
  source: 'none' | 'server' | 'gps'
  updatedAt?: number
  everRequested?: boolean
  everConfirmed?: boolean
}

export type TripState =
  | 'choosing_hospital'
  | 'route_preview'
  | 'going_to_hospital'
  | 'reached_hospital'
  | 'completed'
  | 'cancelled'

export type TripEventType =
  | 'trip_started'
  | 'hospital_changed'
  | 'signals_released'
  | 'signal_status'
  | 'signal_passed_gps'
  | 'gps_lost'
  | 'gps_restored'
  | 'network_lost'
  | 'network_restored'
  | 'off_route'
  | 'hospital_arrival'
  | 'trip_completed'
  | 'trip_cancelled'

export type TripEvent = {
  id: string
  type: TripEventType
  at: number
  data?: Record<string, unknown>
  /** false = recorded on this phone only; true = acknowledged by the server. */
  synced: boolean
  /** Some events are local-only records and are never sent. */
  localOnly?: boolean
}

export type PathPoint = { lat: number; lng: number; at: number; accuracy: number }

export type Trip = {
  id: string
  driverId: string
  state: TripState
  start: LatLng & { label?: string }
  hospital: Place | null
  route: RouteInfo | null
  signals: Signal[]
  /** false when the signal lookup failed, so the driver is told signals are unknown (not "none"). */
  signalsAvailable?: boolean
  createdAt: number
  startedAt?: number
  endedAt?: number
  progressAlongM: number
  offRouteM: number
  lastFixAt?: number
  distanceTravelledM: number
  path: PathPoint[]
  events: TripEvent[]
  hospitalChanges: number
  stats?: TripStats
}

export type TripStats = {
  durationS: number
  distanceM: number
  signalsCoordinated: number
  signalsConfirmed: number
  estimatedSavedS: number
  /** Calculated by the server from the GPS trace at each signal; null until it has (or without enough GPS). */
  calculatedSavedS: number | null
  /** How many signals the calculated figure is based on. */
  calculatedFrom?: number
  completedAt: number
  outcome: 'completed' | 'cancelled'
}
