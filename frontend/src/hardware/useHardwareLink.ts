/**
 * The 3D view's connection to the server: the control channel (admin key), the demo status and
 * the hardware frames the server derives from the demo engine. It also keeps the story clock
 * running smoothly between frames, so packets can fly at 60 fps.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { io, type Socket } from 'socket.io-client'
import { config } from '../config'
import type { DemoStatus, ScenarioId } from '../services/demo'
import type { HardwareFrame, Packet } from '../services/hardware'

export const KEY_STORE = 'alive.controlKey' // shared with the control room

export type LinkState = 'no-key' | 'connecting' | 'connected' | 'refused'

/** The story clock: the last frame's time, extrapolated at the demo speed while running. */
export type StoryClock = { storyS: number; receivedAt: number; speed: number; running: boolean; durationS: number }

export function storyNow(c: StoryClock): number {
  if (!c.running) return c.storyS
  // Never run more than 1.5 s of presentation ahead of the last frame (frames come 4 times a second).
  const ahead = Math.min(1.5, (performance.now() - c.receivedAt) / 1000)
  return Math.min(c.durationS, c.storyS + ahead * c.speed)
}

const HISTORY = 400

export function useHardwareLink(initial: HardwareFrame | null) {
  const [key, setKey] = useState(() => sessionStorage.getItem(KEY_STORE) ?? '')
  const [link, setLink] = useState<LinkState>(key ? 'connecting' : 'no-key')
  const [error, setError] = useState('')
  const [status, setStatus] = useState<DemoStatus | null>(null)
  // The live frame from the server; before the first one (or after a stop), the idle state from the model.
  const [live, setFrame] = useState<HardwareFrame | null>(null)
  const frame = live ?? initial
  const [history, setHistory] = useState<Packet[]>([])
  const clock = useRef<StoryClock>({ storyS: 0, receivedAt: 0, speed: 1, running: false, durationS: 0 })
  /** Every packet known from recent frames, by id (the flight layer reads it each animation frame). */
  const packets = useRef(new Map<string, Packet>())
  const socket = useRef<Socket | null>(null)
  const seen = useRef(new Set<string>())
  const frameScenario = useRef<string | null>(null)
  /** Story time of the last hardware frame: a frame or status earlier than it is a new run. */
  const lastStoryS = useRef(-1)

  useEffect(() => {
    if (!key) return
    const s = io(`${config.backendUrl}/control`, {
      auth: { adminKey: key },
      query: { role: 'control' },
      forceNew: true,
      transports: ['websocket', 'polling'],
      reconnectionDelayMax: 5_000,
    })
    socket.current = s
    s.on('connect', () => {
      setLink('connected')
      setError('')
    })
    s.on('disconnect', () => setLink('connecting'))
    s.on('connect_error', (e: Error) => {
      if (e.message === 'unauthorized' || e.message.startsWith('control room is off')) {
        setLink('refused')
        setError(e.message === 'unauthorized' ? 'That admin key is not correct.' : 'The control channel is off: set ADMIN_KEY on the server.')
        sessionStorage.removeItem(KEY_STORE)
        s.close()
      } else setLink('connecting')
    })
    const clearBuffers = () => {
      packets.current.clear()
      seen.current.clear()
      setHistory([])
    }
    s.on('demo:status', (st: DemoStatus | null) => {
      setStatus(st)
      // Start or reset: the run begins again, so the packets and history from before go.
      if (st && st.storyS + 1e-6 < lastStoryS.current - 1) {
        clearBuffers()
        lastStoryS.current = st.storyS
      }
      const c = clock.current
      if (st) {
        c.storyS = st.storyS
        c.receivedAt = performance.now()
        c.speed = st.speed
        c.running = st.state === 'running'
        c.durationS = st.durationS
      } else c.running = false
    })
    s.on('hardware:frame', (f: HardwareFrame | null) => {
      if (!f) {
        clearBuffers()
        lastStoryS.current = -1
        setFrame(null)
        return
      }
      const c = clock.current
      // A frame earlier than the last one, or another scenario, is a new run: start the buffers again.
      if (f.storyS + 1e-6 < lastStoryS.current - 1 || f.scenario !== frameScenario.current) clearBuffers()
      frameScenario.current = f.scenario
      lastStoryS.current = f.storyS
      c.storyS = f.storyS
      c.receivedAt = performance.now()
      c.durationS = f.durationS
      for (const p of f.packets) packets.current.set(p.id, p)
      for (const [id, p] of packets.current) if (p.atS < f.storyS - 60) packets.current.delete(id)
      const fresh = f.packets.filter((p) => p.atS <= f.storyS && !seen.current.has(p.id))
      if (fresh.length) {
        for (const p of fresh) seen.current.add(p.id)
        setHistory((h) => [...fresh.reverse(), ...h].slice(0, HISTORY))
      }
      setFrame(f)
    })
    return () => {
      s.close()
      socket.current = null
    }
  }, [key])

  const submitKey = useCallback((k: string) => {
    sessionStorage.setItem(KEY_STORE, k)
    setLink('connecting')
    setError('')
    setKey(k)
  }, [])

  const command = useCallback((event: string, ...args: unknown[]) => {
    return new Promise<{ status?: DemoStatus | null; error?: string }>((resolve) => {
      const s = socket.current
      if (!s?.connected) return resolve({ error: 'not_connected' })
      s.timeout(5_000).emit(event, ...args, (err: Error | null, res: { status?: DemoStatus | null; error?: string }) => resolve(err ? { error: 'timeout' } : res))
    })
  }, [])

  const start = useCallback((scenario: ScenarioId) => command('demo:start', { scenario }), [command])

  return { key, link, error, status, frame, history, clock, packets, submitKey, command, start }
}
