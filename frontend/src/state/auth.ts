import { authService } from '../services/auth'
import * as coordination from '../services/coordination'
import { loadNotifications } from '../services/notifications'
import { stopTracking } from '../services/location'
import { createStore, useStore } from '../lib/store'
import type { Driver, Session } from '../types'
import { loadDuty } from './duty'
import { loadTrips, tripInProgress } from './trip'

type AuthState = { status: 'loading' | 'signed_out' | 'signed_in'; session: Session | null; driver: Driver | null }

export const authStore = createStore<AuthState>({ status: 'loading', session: null, driver: null })
export const useAuth = () => useStore(authStore)

function signedIn(session: Session, driver: Driver) {
  authStore.set({ status: 'signed_in', session, driver })
  loadNotifications(driver.driverId)
  loadTrips(driver.driverId, session.token)
  if (driver.approval === 'approved') {
    coordination.connect(driver.driverId, session.token)
    loadDuty(driver.driverId)
  }
}

export async function restoreSession(): Promise<void> {
  const restored = await authService.restore().catch(() => null)
  if (restored) signedIn(restored.session, restored.driver)
  else authStore.set({ status: 'signed_out', session: null, driver: null })
}

export async function signIn(employeeId: string, pin: string): Promise<Driver> {
  const { session, driver } = await authService.login(employeeId, pin)
  signedIn(session, driver)
  return driver
}

/** Updates the signed-in driver's details (e.g. after approval or a profile change). */
export function setDriver(driver: Driver): void {
  const { session, driver: prev } = authStore.get()
  if (!session) return
  if (prev?.approval !== 'approved' && driver.approval === 'approved') signedIn(session, driver)
  else authStore.set((s) => ({ ...s, driver }))
}

export async function signOut(): Promise<boolean> {
  if (tripInProgress()) return false
  stopTracking()
  coordination.disconnect()
  await authService.logout()
  loadNotifications(null)
  authStore.set({ status: 'signed_out', session: null, driver: null })
  return true
}
