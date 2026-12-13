/**
 * Control room for the demo (open the app with ?control). Needs the server's admin key.
 * Shows the server's live log and the live trips, and has the network switch that cuts the
 * phones off from the server to show the signals carrying on over LoRa.
 * The presenter panel on top runs the simulated demo scenarios (see PresenterPanel); the demo
 * panel below it (see DemoPanel) shows the simulated signal network: controller health, the green
 * plan, the LoRa relay and position confidence. The server dashboard (see ServerDashboard) shows
 * signal health, failure reports and per-signal timing figures for the demo, with the live log alongside.
 * For the people running the demo, so it is in English only.
 */
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { io, type Socket } from 'socket.io-client'
import { config } from '../config'
import { useResolvedTheme } from '../state/settings'
import { AliveMark } from '../components/Icons'
import { Button, Card, Chip, Field, TextInput, Toggle, type Tone } from '../components/ui'
import { PresenterPanel, type DemoCommand } from './PresenterPanel'
import { ServerDashboard } from './ServerDashboard'
import { emptyView, fetchDemoRoute, fetchDemoScenarios, nextView, type DemoEvent, type DemoFrame, type DemoRoute, type DemoScenario, type DemoStatus, type DemoView } from '../services/demo'
import type { ReceivedDemoEvent } from '../services/dashboard'
import { DemoPanel } from './DemoPanel'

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

/** The server's reasons for refusing a demo command, for the presenter. */
const refusal: Record<string, string> = {
  demo_route_missing: 'The server has no demo route.',
  no_demo: 'No scenario is running.',
  finished: 'The scenario has finished. Reset or start one.',
  no_alive_network: 'Without ALIVE has no ALIVE network to act on.',
  already_failed: 'Signal 03 is already down.',
  not_failed: 'Signal 03 is not down.',
  already_passed: 'The ambulance is already past Signal 03.',
  once_per_run: 'That works once per run. Reset to try again.',
  already_offline: 'The phone is already offline.',
  already_online: 'The phone is already online.',
  bad_speed: 'That speed is not allowed.',
}

const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })

export function ControlRoom() {
  const theme = useResolvedTheme()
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
  const [demoStatus, setDemoStatus] = useState<DemoStatus | null>(null)
  const [demoView, setDemoView] = useState<DemoView>(emptyView)
  const [demoEvents, setDemoEvents] = useState<ReceivedDemoEvent[]>([])
  const [frameReceivedAt, setFrameReceivedAt] = useState<number | null>(null)
  const [demoRoute, setDemoRoute] = useState<DemoRoute | null>(null)
  const [scenarios, setScenarios] = useState<DemoScenario[]>([])
  const [loadError, setLoadError] = useState('')
  const socket = useRef<Socket | null>(null)

  // The demo route and scenarios are public and read-only; the presenter panel and the server dashboard both use them.
  useEffect(() => {
    if (!key) return
    Promise.all([fetchDemoRoute(), fetchDemoScenarios()])
      .then(([r, s]) => {
        setDemoRoute(r)
        setScenarios(s)
        setLoadError('')
      })
      .catch(() => setLoadError('Could not load the demo route from the server.'))
  }, [key])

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
    s.on('demo:status', (st: DemoStatus | null) => {
      setDemoStatus(st)
      if (!st) {
        setDemoView(emptyView)
        setDemoEvents([])
        setFrameReceivedAt(null)
      }
    })
    s.on('demo:frame', (f: DemoFrame) => {
      setDemoView((v) => nextView(v, f))
      setFrameReceivedAt(Date.now())
    })
    s.on('demo:event', (e: DemoEvent) => {
      // Kept with the time it came in, for the failure reports.
      const got = { ...e, receivedAt: Date.now() }
      setDemoEvents((list) => (e.kind === 'start' ? [got] : [got, ...list].slice(0, DEMO_KEEP)))
    })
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

  /** Sends a demo command; resolves to an error message, or null when the server took it. */
  const sendDemo = (c: DemoCommand) =>
    new Promise<string | null>((resolve) => {
      const s = socket.current
      if (!s?.connected) return resolve('Not connected to the server.')
      const done = (err: unknown, res?: { status?: DemoStatus | null; error?: string }) => {
        if (err) return resolve('The server did not answer.')
        if (res && 'status' in res) setDemoStatus(res.status ?? null)
        if (res?.error) return resolve(refusal[res.error] ?? res.error)
        resolve(null)
      }
      const fresh = () => {
        setDemoView(emptyView)
        setDemoEvents([])
        setFrameReceivedAt(null)
      }
      const emit = s.timeout(5_000)
      if (c.cmd === 'start') {
        fresh()
        emit.emit('demo:start', { scenario: c.scenario, settings: { speed: c.speed } }, done)
      } else if (c.cmd === 'reset') {
        fresh()
        emit.emit('demo:reset', done)
      } else if (c.cmd === 'speed') emit.emit('demo:speed', c.speed, done)
      else if (c.cmd === 'network') emit.emit('demo:network', c.online, done)
      else emit.emit(`demo:${c.cmd}`, done)
    })

  /** The demo panel's controls (reset and speed as well), on the same socket. */
  const sendDemoPanel = (cmd: 'start' | 'pause' | 'resume' | 'reset' | 'stop' | 'speed', arg?: unknown) => {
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
          <p className="muted">Presenter panel, demo scenarios, live log, live trips and the network switch for the demo.</p>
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

      <PresenterPanel
        theme={theme}
        connected={status === 'connected'}
        route={demoRoute}
        scenarios={scenarios}
        loadError={loadError}
        status={demoStatus}
        view={demoView}
        events={demoEvents}
        send={sendDemo}
      />

      <DemoPanel scenarios={scenarios} route={demoRoute} status={demoStatus} frame={demoView.frame} events={demoEvents} connected={status === 'connected'} send={sendDemoPanel} />

      <section className="dashboard" aria-labelledby="dashboard-title">
        <div className="control-row">
          <h2 id="dashboard-title" className="dashboard-title">
            Server dashboard
          </h2>
          <Chip tone="warn">SIMULATED · demo signals only</Chip>
        </div>
        <div className="control-grid">
          <div className="control-side dashboard-main">
            <ServerDashboard route={demoRoute} status={demoStatus} view={demoView} events={demoEvents} frameReceivedAt={frameReceivedAt} />

            <div className="dashboard-pair">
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
      </section>
    </div>
  )
}
