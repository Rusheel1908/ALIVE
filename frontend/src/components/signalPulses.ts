/**
 * Draws the messages between demo signals on the demo map (Demo 02): small pulses that travel
 * along the route with a label (heartbeat, request, ack, passed). Control room only, and
 * SIMULATED: they show what the server's demo engine reports (see services/signalMessages.ts).
 *
 * The pulses run on their own clock, which only moves while the demo is running: a paused demo
 * freezes them where they are, and a reset clears them. With reduced motion nothing travels;
 * each label shows briefly where the message lands instead.
 */
import { useEffect, useRef, type RefObject } from 'react'
import { Marker, type Map as MLMap } from 'maplibre-gl'
import { pointAlongRoute, type DemoEvent, type DemoFrame, type DemoRoute, type DemoStatus, type ScenarioId } from '../services/demo'
import { heartbeatsBetween, messageLabel, messagesForEvent, type SignalMessage } from '../services/signalMessages'

type Pulse = { msg: SignalMessage; startMs: number; durMs: number; marker?: Marker; on?: MLMap }

// Presentation milliseconds, not story seconds: the pulses are there to be seen, not timed.
const MESSAGE_MS = 1800
const HEARTBEAT_MS = 1300
const STILL_MS = 2600
/** At most one heartbeat pulse per controller this often, so a fast demo does not flood the map. */
const BEAT_GAP_MS = 2500

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

function pulseElement(msg: SignalMessage, still: boolean) {
  const el = document.createElement('div')
  el.className = still ? 'demo-msg is-still' : 'demo-msg'
  el.dataset.kind = msg.kind
  el.innerHTML = `<span class="demo-msg-dot"></span><span class="demo-msg-label">${messageLabel[msg.kind]}</span>`
  el.title = `${messageLabel[msg.kind]}: ${msg.fromId} to ${msg.toId} (simulated)`
  return el
}

const ease = (p: number) => (p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2)

type Options = {
  mapRef: RefObject<MLMap | null>
  route: DemoRoute
  scenario: ScenarioId | null
  state: DemoStatus['state'] | null
  events: DemoEvent[]
  frame: DemoFrame | null
}

export function useSignalPulses({ mapRef, route, scenario, state, events, frame }: Options) {
  const pulses = useRef<Pulse[]>([])
  const clockMs = useRef(0)
  const lastBeat = useRef(new Map<string, number>())
  const prevFrame = useRef<DemoFrame | null>(null)
  const seen = useRef<{ oldest: DemoEvent | undefined; count: number }>({ oldest: undefined, count: 0 })
  const latest = useRef({ route, scenario, state, frame })
  useEffect(() => {
    latest.current = { route, scenario, state, frame }
  })

  const clear = () => {
    for (const p of pulses.current) p.marker?.remove()
    pulses.current = []
    lastBeat.current.clear()
  }

  const add = (msg: SignalMessage) => {
    const still = reducedMotion()
    pulses.current.push({ msg, startMs: clockMs.current, durMs: still ? STILL_MS : msg.kind === 'heartbeat' ? HEARTBEAT_MS : MESSAGE_MS })
  }

  // New demo events become pulses. The list is newest first and starts over with each run.
  useEffect(() => {
    const oldest = events[events.length - 1]
    if (oldest !== seen.current.oldest || events.length < seen.current.count) {
      clear()
      seen.current = { oldest, count: 0 }
    }
    const fresh = events.slice(0, events.length - seen.current.count).reverse()
    seen.current.count = events.length
    const { route: r, scenario: sc, frame: f } = latest.current
    if (!sc) return
    for (const e of fresh) messagesForEvent(e, r, sc, f?.distanceAlongM ?? 0, f?.relay ?? []).forEach(add)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events])

  // The controllers' heartbeats, from each new frame.
  useEffect(() => {
    const prev = prevFrame.current
    prevFrame.current = frame
    if (!frame) return
    for (const beat of heartbeatsBetween(route, prev, frame)) {
      const last = lastBeat.current.get(beat.fromId)
      if (last !== undefined && clockMs.current - last < BEAT_GAP_MS) continue
      lastBeat.current.set(beat.fromId, clockMs.current)
      add(beat)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame])

  // One animation loop: advance the pulse clock while running, and move (or show) every pulse
  // on the current map.
  useEffect(() => {
    let raf = 0
    let lastReal = performance.now()
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop)
      // Capped so a hidden tab does not jump every pulse to its end when it comes back.
      const dt = Math.min(200, now - lastReal)
      lastReal = now
      const { route: r, state: st } = latest.current
      if (!st) {
        if (pulses.current.length) clear()
        return
      }
      if (st !== 'paused') clockMs.current += dt
      const clock = clockMs.current

      const map = mapRef.current
      pulses.current = pulses.current.filter((p) => {
        const t = (clock - p.startMs) / p.durMs
        if (t >= 1) {
          p.marker?.remove()
          return false
        }
        if (!map) return true
        const still = p.marker?.getElement().classList.contains('is-still') ?? reducedMotion()
        // With reduced motion the label sits where the message lands (a heartbeat between the two).
        const at = still ? (p.msg.kind === 'heartbeat' ? (p.msg.fromM + p.msg.toM) / 2 : p.msg.toM) : p.msg.fromM + (p.msg.toM - p.msg.fromM) * ease(t)
        const [lat, lng] = pointAlongRoute(r, at)
        if (p.on !== map) {
          // The map was rebuilt (theme change): its old markers went with it.
          p.marker?.getElement().remove()
          p.marker = new Marker({ element: pulseElement(p.msg, still) }).setLngLat([lng, lat]).addTo(map)
          p.on = map
        } else p.marker?.setLngLat([lng, lat])
        const el = p.marker?.getElement()
        if (el) el.style.opacity = String(Math.min(1, t / 0.12, (1 - t) / 0.2))
        return true
      })
    }
    raf = requestAnimationFrame(loop)
    return () => {
      cancelAnimationFrame(raf)
      clear()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
}
