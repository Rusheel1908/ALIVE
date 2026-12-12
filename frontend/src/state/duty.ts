import { load, save } from '../lib/storage'
import { createStore, useStore } from '../lib/store'
import * as coordination from '../services/coordination'
import { startTracking, stopTracking } from '../services/location'
import { tripInProgress } from './trip'

export const dutyStore = createStore<boolean>(false)
export const useDuty = () => useStore(dutyStore)

let owner: string | null = null

function apply() {
  if (dutyStore.get()) startTracking()
  else stopTracking()
}

export function loadDuty(driverId: string): void {
  owner = driverId
  // A trip still in progress after a restart keeps the driver on duty.
  dutyStore.set(load<boolean>(`duty.${driverId}`, false) || tripInProgress())
  apply()
}

/** Returns false if the change is not allowed (cannot go off duty during a trip). */
export function setDuty(on: boolean): boolean {
  if (!on && tripInProgress()) return false
  dutyStore.set(on)
  if (owner) save(`duty.${owner}`, on)
  apply()
  coordination.send('duty_changed', null, { onDuty: on })
  return true
}
