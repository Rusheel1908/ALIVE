/**
 * Presenter panel (in the control room, ?control only; never in the driver app): picks and runs
 * a demo scenario on the server's demo engine, shows it on the demo map, and lists what happened.
 * Everything it shows is SIMULATED: a demo route, demo signals and illustrative timings.
 *
 * The server can start (with a speed), pause, resume, reset (same scenario from the start, clean)
 * and stop a scenario, change its speed while it runs, and take the live commands: Signal 03
 * fail and restore, the phone's internet off and on, and complete the trip now. The live
 * commands work in any ALIVE scenario (not Without ALIVE, which has no ALIVE network).
 * The Comparison button opens the without / with ALIVE comparison full screen (see Comparison).
 */
import { useMemo, useState } from 'react'
import { Button, Card, Chip, Segmented, type Tone } from '../components/ui'
import { DemoMap } from '../components/DemoMap'
import { ComparisonOverlay } from './Comparison'
import { clock, predictedPosition, type DemoEvent, type DemoRoute, type DemoScenario, type DemoStatus, type DemoView, type ScenarioId } from '../services/demo'

type Pace = '0.5' | '1' | '2' | '4'
const paces: { value: Pace; label: string }[] = [
  { value: '0.5', label: '×0.5' },
  { value: '1', label: '×1' },
  { value: '2', label: '×2' },
  { value: '4', label: '×4' },
]

export type DemoCommand =
  | { cmd: 'start'; scenario: ScenarioId; speed: number }
  | { cmd: 'speed'; speed: number }
  | { cmd: 'network'; online: boolean }
  | { cmd: 'pause' | 'resume' | 'reset' | 'stop' | 'fail' | 'restore' | 'complete' }

type Props = {
  theme: 'light' | 'dark'
  connected: boolean
  /** The demo route and scenarios, loaded once by the control room (the server dashboard uses the route too). */
  route: DemoRoute | null
  scenarios: DemoScenario[]
  loadError: string
  status: DemoStatus | null
  view: DemoView
  events: DemoEvent[]
  send: (c: DemoCommand) => Promise<string | null>
}

function eventTone(e: DemoEvent): Tone {
  if (e.kind === 'arrived') return 'ok'
  if (e.kind === 'link') return e.online ? 'ok' : 'danger'
  if (e.state === 'red' || e.state === 'fault' || e.state === 'out') return 'danger'
  if (e.state === 'suspected' || e.state === 'checking' || e.state === 'withheld') return 'warn'
  if (e.kind === 'brain') return 'verified'
  if (e.state === 'green') return 'verified'
  if (e.state === 'requested') return 'info'
  return 'neutral'
}

const stateText: Record<DemoStatus['state'], string> = { running: 'Running', paused: 'Paused', done: 'Finished' }

export function PresenterPanel({ theme, connected, route, scenarios, loadError, status, view, events, send }: Props) {
  const [picked, setPicked] = useState<ScenarioId>('without-alive')
  const [pace, setPace] = useState<Pace>('1')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [comparing, setComparing] = useState(false)

  const run = async (c: DemoCommand) => {
    setBusy(true)
    setError((await send(c)) ?? '')
    setBusy(false)
  }

  const scenario = scenarios.find((s) => s.id === picked)
  const baseSpeed = scenario ? scenario.storyS / Math.max(1, scenario.presentationS) : 1
  const speed = baseSpeed * Number(pace)
  const live = status && status.state !== 'done'
  const runningScenario = scenarios.find((s) => s.id === status?.scenario)
  // While a scenario runs, the pace applies to it at once (relative to its own base speed).
  const choosePace = (p: Pace) => {
    setPace(p)
    if (live && runningScenario) void run({ cmd: 'speed', speed: (runningScenario.storyS / Math.max(1, runningScenario.presentationS)) * Number(p) })
  }

  const predicted = useMemo(() => predictedPosition(view.frame), [view.frame])
  const redTimer = useMemo(() => {
    const { frame, wait } = view
    if (!route || !frame || !wait) return null
    if (frame.signals.find((s) => s.id === wait.signalId)?.state !== 'red') return null
    const totalS = route.timings.withoutAlive.waitsS[wait.signalId] ?? 0
    return { signalId: wait.signalId, totalS, leftS: Math.max(0, totalS - (frame.storyS - wait.startS)) }
  }, [route, view])

  const frame = view.frame
  // Live commands: any ALIVE scenario that is still running.
  const liveOk = !!live && status.scenario !== 'without-alive'
  const s03Up = frame?.controllers.find((c) => c.id === 'S03')?.up ?? true
  const progress = status ? Math.min(1, status.storyS / Math.max(1, status.durationS)) : 0
  const off = !connected || busy
  // The comparison is the natural next step once the without or with ALIVE run has finished.
  const compareNext = status?.state === 'done' && (status.scenario === 'without-alive' || status.scenario === 'with-alive')

  return (
    <section className="presenter">
      {status && (
        <div className="simulated-banner" role="status">
          SIMULATED · demo route, demo signals, illustrative timings
        </div>
      )}
      <div className="presenter-grid">
        <Card className="presenter-controls">
          <div className="control-row">
            <h2>Presenter</h2>
            {status ? <Chip tone={status.state === 'running' ? 'ok' : status.state === 'paused' ? 'warn' : 'neutral'}>{stateText[status.state]}</Chip> : <Chip>Idle</Chip>}
          </div>

          <label className="presenter-label" htmlFor="demo-scenario">
            Scenario
          </label>
          <select id="demo-scenario" className="input" value={picked} onChange={(e) => setPicked(e.target.value as ScenarioId)} disabled={!scenarios.length}>
            {scenarios.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title} ({clock(s.storyS)} story)
              </option>
            ))}
          </select>
          {scenario && <p className="muted presenter-summary">{scenario.summary}</p>}

          <span className="presenter-label">Speed</span>
          <Segmented label="Speed" value={pace} options={paces} onChange={choosePace} />
          <p className="muted presenter-summary">{scenario ? `Plays in about ${clock(scenario.storyS / speed)}.` : ''} {live ? 'Changes the running scenario at once.' : ''}</p>

          <div className="presenter-buttons">
            <Button onClick={() => run({ cmd: 'start', scenario: picked, speed })} disabled={off || !scenario}>
              {live ? 'Restart' : 'Start'}
            </Button>
            {status?.state === 'paused' ? (
              <Button variant="secondary" onClick={() => run({ cmd: 'resume' })} disabled={off}>
                Resume
              </Button>
            ) : (
              <Button variant="secondary" onClick={() => run({ cmd: 'pause' })} disabled={off || status?.state !== 'running'}>
                Pause
              </Button>
            )}
            <Button variant="secondary" onClick={() => run({ cmd: 'reset' })} disabled={off || !status} title="Same scenario from the start, clean state">
              Reset
            </Button>
            <Button variant="ghost" onClick={() => run({ cmd: 'stop' })} disabled={off || !status}>
              Stop
            </Button>
          </div>

          <span className="presenter-label">For the audience</span>
          <Button variant={compareNext ? 'primary' : 'secondary'} className="presenter-compare" onClick={() => setComparing(true)} disabled={!route} aria-haspopup="dialog">
            Comparison: without vs with ALIVE
          </Button>
          {compareNext && <p className="muted presenter-summary">Scenario finished. Show the comparison full screen; Esc closes it.</p>}

          <span className="presenter-label">Live controls</span>
          <div className="presenter-buttons">
            <Button variant="danger" onClick={() => run({ cmd: 'fail' })} disabled={off || !liveOk || !s03Up} title="Signal 03's controller goes quiet now">
              Signal 03 fail
            </Button>
            <Button variant="secondary" onClick={() => run({ cmd: 'restore' })} disabled={off || !liveOk || s03Up} title="Signal 03's controller comes back; it rejoins the plan once its checks pass">
              Signal 03 restore
            </Button>
            <Button variant="secondary" onClick={() => run({ cmd: 'network', online: false })} disabled={off || !liveOk || !frame?.online} title="The phone loses its internet now">
              Net off
            </Button>
            <Button variant="secondary" onClick={() => run({ cmd: 'network', online: true })} disabled={off || !liveOk || !!frame?.online} title="The phone gets its internet back now">
              Net on
            </Button>
            <Button variant="secondary" onClick={() => run({ cmd: 'complete' })} disabled={off || !live} title="Everything still to come happens now; the ambulance arrives">
              Complete trip
            </Button>
          </div>
          <p className="muted presenter-summary">
            {status?.scenario === 'without-alive' ? 'Without ALIVE has no ALIVE network: only Complete trip works here.' : 'Signal 03 fail and Net off work once per run; Reset to try again.'}
          </p>

          {(error || loadError) && <p className="presenter-error">{error || loadError}</p>}
        </Card>

        <Card className="presenter-map-card">
          <div className="presenter-map">
            {route ? <DemoMap theme={theme} route={route} frame={frame} predicted={predicted} lastGps={view.lastFix} redTimer={redTimer} status={status} events={events} /> : <div className="presenter-map-empty muted">{loadError || 'Loading the demo route…'}</div>}
          </div>
          <div className="presenter-progress" aria-hidden="true">
            <span style={{ width: `${progress * 100}%` }} />
          </div>
          <div className="presenter-stats">
            <span>
              Story time <strong>{clock(status?.storyS ?? 0)}</strong> of {clock(status?.durationS ?? 0)}
            </span>
            <span>{frame ? `${(frame.distanceAlongM / 1000).toFixed(2)} km` : '—'}</span>
            <Chip tone={!frame || frame.online ? 'ok' : 'danger'}>{!frame || frame.online ? 'Phone online · GPS' : `Phone offline · estimated · ${Math.round(frame.confidence * 100)}% confidence`}</Chip>
            {status && <span className="muted">×{status.speed.toFixed(1)} story speed</span>}
          </div>
          <div className="presenter-legend muted">
            <span><i className="lg lg-amb" /> Ambulance</span>
            <span><i className="lg lg-pred" /> Estimated (offline)</span>
            <span><i className="lg lg-gps" /> Last GPS fix</span>
            <span title="Grows as the server's confidence in the estimate falls"><i className="lg lg-circle" /> Uncertainty</span>
            <span title="Heartbeat, request, ack and passed messages between the demo signals, as the server's simulated signal network sends them.">
              <i className="lg lg-msg" /> Signal messages
            </span>
          </div>
        </Card>

        <Card className="presenter-events">
          <h2>Event history</h2>
          <ol className="control-log-list presenter-event-list" aria-live="polite">
            {events.map((e, i) => (
              <li key={`${e.atS}-${i}`}>
                <time className="muted">{clock(e.atS)}</time>
                <Chip tone={eventTone(e)}>{e.state ?? e.kind}</Chip>
                <span>
                  {e.text}
                  {e.via === 'lora' ? ' · LoRa' : ''}
                </span>
              </li>
            ))}
            {events.length === 0 && <li className="muted">Start a scenario to see its events.</li>}
          </ol>
        </Card>
      </div>
      {comparing && route && <ComparisonOverlay route={route} onClose={() => setComparing(false)} />}
    </section>
  )
}
