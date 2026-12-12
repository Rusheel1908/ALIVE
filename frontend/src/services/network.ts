import { createStore, useStore } from '../lib/store'

export type LinkType = 'cellular' | 'wifi' | 'unknown' | 'none'
type NetworkState = { online: boolean; link: LinkType }

type NetInfo = EventTarget & { type?: string; effectiveType?: string }
const connection = (navigator as Navigator & { connection?: NetInfo }).connection

function read(): NetworkState {
  if (!navigator.onLine) return { online: false, link: 'none' }
  const type = connection?.type
  if (type === 'wifi' || type === 'ethernet') return { online: true, link: 'wifi' }
  if (type === 'cellular') return { online: true, link: 'cellular' }
  return { online: true, link: 'unknown' }
}

export const networkStore = createStore<NetworkState>(read())
export const useNetwork = () => useStore(networkStore)

const refresh = () => networkStore.set(read())
window.addEventListener('online', refresh)
window.addEventListener('offline', refresh)
connection?.addEventListener('change', refresh)
