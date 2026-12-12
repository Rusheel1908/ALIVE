import { config } from '../config'
import { createStore, useStore } from '../lib/store'
import type { RegisteredHospital } from '../types'

/**
 * Hospitals a driver can register with. The list comes from the back end (GET /api/hospitals);
 * this copy is used until it arrives or when the server cannot be reached.
 * Names only: destination hospitals for trips come from live map data.
 */
const builtIn: RegisteredHospital[] = [
  { id: 'st-johns', name: "St. John's Medical College Hospital", area: 'Koramangala' },
  { id: 'victoria', name: 'Victoria Hospital', area: 'Fort, KR Market' },
  { id: 'bowring', name: 'Bowring and Lady Curzon Hospital', area: 'Shivajinagar' },
  { id: 'kc-general', name: 'K. C. General Hospital', area: 'Malleshwaram' },
  { id: 'nimhans', name: 'NIMHANS', area: 'Hosur Road' },
  { id: 'jayadeva', name: 'Sri Jayadeva Institute of Cardiovascular Sciences', area: 'Jayanagar 9th Block' },
  { id: 'kidwai', name: 'Kidwai Memorial Institute of Oncology', area: 'Dr M H Marigowda Road' },
  { id: 'ramaiah', name: 'M S Ramaiah Memorial Hospital', area: 'New BEL Road' },
  { id: 'manipal-oar', name: 'Manipal Hospital, Old Airport Road', area: 'HAL' },
  { id: 'narayana', name: 'Narayana Health City', area: 'Bommasandra' },
  { id: 'fortis-bg', name: 'Fortis Hospital, Bannerghatta Road', area: 'Bannerghatta Road' },
  { id: 'apollo-bg', name: 'Apollo Hospitals, Bannerghatta Road', area: 'Bannerghatta Road' },
  { id: 'sakra', name: 'Sakra World Hospital', area: 'Bellandur' },
  { id: 'sagar-jayanagar', name: 'Sagar Hospitals, Jayanagar', area: 'Jayanagar' },
  { id: 'bgs-gleneagles', name: 'BGS Gleneagles Global Hospital', area: 'Kengeri' },
  { id: 'esi-rajajinagar', name: 'ESIC Model Hospital, Rajajinagar', area: 'Rajajinagar' },
]

const hospitalsStore = createStore<RegisteredHospital[]>(builtIn)
export const useHospitals = () => useStore(hospitalsStore)

let loading: Promise<void> | null = null

/** Fetches the server's list once; on failure the built-in list stays and a later call tries again. */
export function loadHospitals(): Promise<void> {
  loading ??= fetch(`${config.backendUrl}/api/hospitals`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((list: unknown) => {
      if (Array.isArray(list) && list.length && list.every((h) => h && typeof h.id === 'string' && typeof h.name === 'string')) {
        hospitalsStore.set(list as RegisteredHospital[])
      }
    })
    .catch(() => {
      loading = null
    })
  return loading
}

export const hospitalName = (id: string) => hospitalsStore.get().find((h) => h.id === id)?.name ?? id
