import type { LatLng } from '../lib/geo'
import type { Place, RouteInfo, Signal } from '../types'
import { getRoute, signalsAlongRoute } from './mapData'

export type Plan = { route: RouteInfo; signals: Signal[]; signalsAvailable: boolean }

/** Real route to the hospital plus the real traffic signals on it. Signal lookup failing does not block the route. */
export async function planRoute(from: LatLng, to: Place): Promise<Plan> {
  const route = await getRoute(from, to.location)
  try {
    return { route, signals: await signalsAlongRoute(route), signalsAvailable: true }
  } catch {
    return { route, signals: [], signalsAvailable: false }
  }
}

export const isValidPoint = (p: LatLng | null | undefined): p is LatLng => !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng)
