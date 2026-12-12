/**
 * Control room for the demo (open the app with ?control). Needs the server's admin key.
 * Shows the server's live log and the live trips, and has the network switch that cuts the
 * phones off from the server to show the signals carrying on over LoRa. It also runs the
 * simulated demo scenarios (DemoPanel).
 * For the people running the demo, so it is in English only.
 */
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { io, type Socket } from 'socket.io-client'
import { config } from '../config'
import { useResolvedTheme } from '../state/settings'
import { AliveMark } from '../components/Icons'
import { Button, Card, Chip, Field, TextInput, Toggle, type Tone } from '../components/ui'
import { DemoPanel, type DemoEvent, type DemoFrame, type DemoRoute, type DemoScenario, type DemoStatus } from './DemoPanel'

type LogKind = 'system' | 'auth' | 'driver' | 'trip' | 'signal' | 'camera' | 'network'
type LogEntry = { id: number; at: number; kind: LogKind; text: string; tripId?: string; signalId?: string; driverId?: string }
type SignalState = 'waiting' | 'priority_requested' | 'turning_green' | 'green_confirmed' | 'passed'
type LiveTrip = {
  tripId: string
  driverId: string
  alongM: number
  speedMps: number
  lastGpsAt: number
  signals: { id: string; name: string; distanceAlongM: number; state: SignalState; verified: boolean; source: string }[]
}

const KEY_STORE = 'alive.controlKey'
const KEEP = 500
const DEMO_KEEP = 200

const kindTone: Record<LogKind, Tone> = { system: 'neutral', auth: 'neutral', driver: 'info', trip: 'ok', signal: 'warn', camera: 'verified', network: 'danger' }
const stateLabel: Record<SignalState, string> = {
  waiting: 'Waiting',
  priority_requested: 'Priority requested',
  turning_green: 'Turning green',
  green_confirmed: 'Green',
  passed: 'Passed',
}

function signalTone(state: SignalState, verified: boolean): Tone {
  if (state === 'green_confirmed' || state === 'passed') return verified ? 'verified' : 'ok'
  if (state === 'turning_green') return 'warn'
  if (state === 'priority_requested') return 'info'
  return 'neutral'
}

const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })

export function ControlRoom() {
  useResolvedTheme()
  const [key, setKey] = useState(() => sessionStorage.getItem(KEY_STORE) ?? '')
  const [draft, setDraft] = useState('')
  const [status, setStatus] = useState<'idle' | 'connecting' | 'connected' | 'refused'>(key ? 'connecting' : 'idle')
  const [error, setError] = useState('')
  const [log, setLog] = useState<LogEntry[]>([])
  const [trips, setTrips] = useState<LiveTrip[]>([])
  const [now, setNow] = useState(0)
  const [online, setOnline] = useState(true)
  const [busy, setBusy] = useState(false)
  const [filter, setFilter] = useState<LogKind | 'all'>('all')
  const socket = useRef<Socket | null>(null)
  const [scenarios, setScenarios] = useState<DemoScenario[]>([])
  const [demoRoute, setDemoRoute] = useState<DemoRoute | null>(null)
  const [demoStatus, setDemoStatus] = useState<DemoStatus | null>(null)
  const [demoFrame, setDemoFrame] = useState<DemoFrame | null>(null)
  const [demoEvents, setDemoEvents] = useState<DemoEvent[]>([])

  // The demo route and scenario list are public and do not change while the server runs.
  useEffect(() => {
    if (status !== 'connected' || demoRoute) return
    const get = <T,>(path: string) => fetch(`${config.backendUrl}${path}`).then((r) => (r.ok ? (r.json() as Promise<T>) : null))
    void Promise.all([get<DemoScenario[]>('/api/demo/scenarios'), get<DemoRoute>('/api/demo/route')])
      .then(([list, route]) => {
        if (list) setScenarios(list)
        if (route) setDemoRoute(route)
      })
      .catch(() => {})
  }, [status, demoRoute])

  useEffect(() => {
    if (!key) return
    const s = io(`${config.backendUrl}/control`, {
      auth: { adminKey: key },
      query: { role: 'control' }, // keeps the control room connected while the network switch is off
      forceNew: true,
      transports: ['websocket', 'polling'],
      reconnectionDelayMax: 5_000,
    })
    socket.current = s
    s.on('connect', () => {
      setStatus('connected')
      setError('')
    })
    s.on('disconnect', () => setStatus('connecting'))
    s.on('connect_error', (e: Error) => {
      if (e.message === 'unauthorized' || e.message.startsWith('control room is off')) {
        setStatus('refused')
        setError(e.message === 'unauthorized' ? 'That admin key is not correct.' : 'The control room is off: set ADMIN_KEY on the server.')
        sessionStorage.removeItem(KEY_STORE)
        s.close()
      } else setStatus('connecting')
    })
    s.on('log:backlog', (entries: LogEntry[]) => setLog(entries.slice(-KEEP).reverse()))
    s.on('log', (e: LogEntry) => setLog((list) => (list.some((x) => x.id === e.id) ? list : [e, ...list].slice(0, KEEP))))
    s.on('trips', (list: LiveTrip[]) => {
      setTrips(list)
      setNow(Date.now())
    })
    s.on('network', (n: { online: boolean }) => setOnline(n.online))
    let lastDemo: DemoStatus | null = null
    s.on('demo:status', (st: DemoStatus | null) => {
      // A new run (start or reset) clears the event list.
      if (!st || !lastDemo || lastDemo.scenario !== st.scenario || st.storyS < lastDemo.storyS) setDemoEvents([])
      lastDemo = st
      setDemoStatus(st)
      if (!st) setDemoFrame(null)
    })
    s.on('demo:frame', (f: DemoFrame) => setDemoFrame(f))
    s.on('demo:event', (e: DemoEvent) => setDemoEvents((list) => [e, ...list].slice(0, DEMO_KEEP)))
    return () => {
      s.close()
      socket.current = null
    }
  }, [key])

  const signIn = (e: FormEvent) => {
    e.preventDefault()
    if (!draft.trim()) return
    sessionStorage.setItem(KEY_STORE, draft.trim())
    setStatus('connecting')
    setKey(draft.trim())
  }

  const switchNetwork = (next: boolean) => {
    if (!socket.current?.connected) return
    setBusy(true)
    socket.current.timeout(5_000).emit('network:set', next, (err: unknown, res?: { online: boolean }) => {
      setBusy(false)
      if (!err && res) setOnline(res.online)
    })
  }

  const sendDemo = (cmd: 'start' | 'pause' | 'resume' | 'reset' | 'stop' | 'speed', arg?: unknown) => {
    const s = socket.current
    if (!s?.connected) return
    const done = (err: unknown, res?: { status?: DemoStatus | null }) => {
      if (!err && res && 'status' in res) setDemoStatus(res.status ?? null)
    }
    if (cmd === 'start' || cmd === 'speed') s.timeout(5_000).emit(`demo:${cmd}`, arg, done)
    else s.timeout(5_000).emit(`demo:${cmd}`, done)
  }

  const shown = useMemo(() => (filter === 'all' ? log : log.filter((e) => e.kind === filter)), [log, filter])

  if (!key || status === 'refused') {
    return (
      <div className="control-room control-signin">
        <Card>
          <div className="control-title">
            <AliveMark size={36} />
            <h1>ALIVE Control Room</h1>
          </div>
          <p className="muted">Live log, live trips, the network switch and the demo scenarios.</p>
          <form onSubmit={signIn}>
            <Field label="Admin key" error={error || null}>
              <TextInput type="password" value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus autoComplete="off" />
            </Field>
            <Button type="submit" block>
              Open control room
            </Button>
          </form>
        </Card>
      </div>
    )
  }

  return (
    <div className="control-room">
      <header className="control-header">
        <div className="control-title">
          <AliveMark size={32} />
          <h1>ALIVE Control Room</h1>
        </div>
        <Chip tone={status === 'connected' ? 'ok' : 'warn'}>{status === 'connected' ? 'Connected to server' : 'Connecting…'}</Chip>
      </header>

      <DemoPanel scenarios={scenarios} route={demoRoute} status={demoStatus} frame={demoFrame} events={demoEvents} connected={status === 'connected'} send={sendDemo} />

      <div className="control-grid">
        <div className="control-side">
          <Card className="control-network">
            <div className="control-row">
              <div>
                <h2>Network</h2>
                <p className="muted">{online ? 'Phones can reach the server.' : 'Phones are cut off. Signals carry on over LoRa and the estimated position.'}</p>
              </div>
              <Toggle checked={online} onChange={switchNetwork} label="Phone to server network" disabled={busy || status !== 'connected'} />
            </div>
            <Chip tone={online ? 'ok' : 'danger'}>{online ? 'Network ON' : 'Network OFF'}</Chip>
          </Card>

          <Card>
            <h2>Live trips</h2>
            {trips.length === 0 && <p className="muted">No trip in progress.</p>}
            {trips.map((t) => (
              <div key={t.tripId} className="control-trip">
                <div className="control-row">
                  <strong>{t.tripId}</strong>
                  <span className="muted">
                    {(t.alongM / 1000).toFixed(2)} km · {Math.round(t.speedMps * 3.6)} km/h · GPS {Math.max(0, Math.round((now - t.lastGpsAt) / 1000))} s ago
                  </span>
                </div>
                <ol className="control-signals">
                  {t.signals.map((s) => (
                    <li key={s.id}>
                      <span className="control-signal-name">{s.name}</span>
                      <span className="muted">{(s.distanceAlongM / 1000).toFixed(2)} km</span>
                      <Chip tone={signalTone(s.state, s.verified)} title={`source: ${s.source}`}>
                        {stateLabel[s.state]}
                        {s.verified ? ' ✓' : ''}
                      </Chip>
                    </li>
                  ))}
                </ol>
              </div>
            ))}
          </Card>
        </div>

        <Card className="control-log">
          <div className="control-row">
            <h2>Live log</h2>
            <select className="input control-filter" value={filter} onChange={(e) => setFilter(e.target.value as LogKind | 'all')} aria-label="Show">
              <option value="all">Everything</option>
              {(Object.keys(kindTone) as LogKind[]).map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          </div>
          <ol className="control-log-list" aria-live="polite">
            {shown.map((e) => (
              <li key={e.id}>
                <time className="muted">{time(e.at)}</time>
                <Chip tone={kindTone[e.kind]}>{e.kind}</Chip>
                <span>{e.text}</span>
              </li>
            ))}
            {shown.length === 0 && <li className="muted">Nothing yet.</li>}
          </ol>
        </Card>
      </div>
    </div>
  )
}
