import { useEffect, useState } from 'react'

type Battery = EventTarget & { level: number; charging: boolean }

/** Battery level where the browser supports it; null otherwise. */
export function useBattery(): { level: number; charging: boolean } | null {
  const [state, setState] = useState<{ level: number; charging: boolean } | null>(null)
  useEffect(() => {
    const getBattery = (navigator as Navigator & { getBattery?: () => Promise<Battery> }).getBattery
    if (!getBattery) return
    let battery: Battery | null = null
    const update = () => battery && setState({ level: battery.level, charging: battery.charging })
    getBattery.call(navigator).then((b) => {
      battery = b
      update()
      b.addEventListener('levelchange', update)
      b.addEventListener('chargingchange', update)
    })
    return () => {
      battery?.removeEventListener('levelchange', update)
      battery?.removeEventListener('chargingchange', update)
    }
  }, [])
  return state
}

/** Keeps the screen on while `active` (used during a live trip). */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return
    let lock: WakeLockSentinel | null = null
    let cancelled = false
    const acquire = () =>
      navigator.wakeLock
        .request('screen')
        .then((l) => {
          if (cancelled) l.release()
          else lock = l
        })
        .catch(() => {})
    acquire()
    const onVisible = () => document.visibilityState === 'visible' && acquire()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisible)
      lock?.release()
    }
  }, [active])
}
