import { useEffect, useState } from 'react'
import { config } from '../config'
import { load, save } from '../lib/storage'
import { createStore, useStore } from '../lib/store'

export type Language = 'en' | 'kn'
export type ThemeChoice = 'light' | 'dark' | 'system'

export type Settings = {
  language: Language
  theme: ThemeChoice
  voice: boolean
  notifications: boolean
  controlRoomNumber: string
}

const defaults: Settings = {
  language: 'en',
  theme: 'system',
  voice: true,
  notifications: true,
  controlRoomNumber: config.controlRoomNumber,
}

export const settingsStore = createStore<Settings>({ ...defaults, ...load<Partial<Settings>>('settings', {}) })

export function updateSettings(patch: Partial<Settings>): void {
  settingsStore.set((s) => ({ ...s, ...patch }))
  save('settings', settingsStore.get())
}

export const useSettings = () => useStore(settingsStore)

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)')

/** The theme actually in use (resolves "system"). Also applies it to the page. */
export function useResolvedTheme(): 'light' | 'dark' {
  const { theme } = useSettings()
  const [systemDark, setSystemDark] = useState(darkQuery.matches)
  useEffect(() => {
    const onChange = () => setSystemDark(darkQuery.matches)
    darkQuery.addEventListener('change', onChange)
    return () => darkQuery.removeEventListener('change', onChange)
  }, [])
  const resolved = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme
  useEffect(() => {
    document.documentElement.dataset.theme = resolved
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#101010' : '#641B32')
  }, [resolved])
  return resolved
}
