import { createStore, useStore } from '../lib/store'

export type Route =
  | { name: 'login' }
  | { name: 'register' }
  | { name: 'forgotPin' }
  | { name: 'pending'; driverId: string }
  | { name: 'dashboard' }
  | { name: 'chooseHospital'; mode: 'new' | 'change' }
  | { name: 'routePreview' }
  | { name: 'liveTrip' }
  | { name: 'summary'; tripId: string }
  | { name: 'history' }
  | { name: 'tripDetail'; tripId: string }
  | { name: 'profile' }
  | { name: 'settings' }
  | { name: 'notifications' }

export const navStore = createStore<Route[]>([{ name: 'dashboard' }])
export const useRoute = () => {
  const stack = useStore(navStore)
  return stack[stack.length - 1]
}

export const nav = {
  push: (r: Route) => navStore.set((s) => [...s, r]),
  replace: (r: Route) => navStore.set((s) => [...s.slice(0, -1), r]),
  reset: (r: Route) => navStore.set([r]),
  back: () => navStore.set((s) => (s.length > 1 ? s.slice(0, -1) : s)),
  canGoBack: () => navStore.get().length > 1,
}
