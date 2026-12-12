import { uid } from '../lib/crypto'
import { load, save } from '../lib/storage'
import { createStore, useStore } from '../lib/store'
import { settingsStore } from '../state/settings'

export type AppNotification = { id: string; title: string; body: string; at: number; read: boolean }

export const notificationsStore = createStore<AppNotification[]>([])
export const useNotifications = () => useStore(notificationsStore)

let owner: string | null = null

export function loadNotifications(driverId: string | null): void {
  owner = driverId
  notificationsStore.set(driverId ? load<AppNotification[]>(`notifications.${driverId}`, []) : [])
}

function persist() {
  if (owner) save(`notifications.${owner}`, notificationsStore.get())
}

/** Adds an in-app notification, and a system notification when the app is in the background. */
export function notify(title: string, body: string): void {
  notificationsStore.set((list) => [{ id: uid(), title, body, at: Date.now(), read: false }, ...list].slice(0, 50))
  persist()
  const { notifications } = settingsStore.get()
  if (notifications && document.visibilityState === 'hidden' && 'Notification' in window && Notification.permission === 'granted') {
    new Notification(title, { body, icon: '/favicon.svg', tag: 'alive' })
  }
}

export function markAllRead(): void {
  notificationsStore.set((list) => list.map((n) => ({ ...n, read: true })))
  persist()
}

export function clearNotifications(): void {
  notificationsStore.set([])
  persist()
}
