/**
 * The demo panel of the control room: runs the backend's demo engine (backend/src/demoEngine.ts)
 * and shows what it reports. Everything here is simulated and the timings are illustrative.
 *
 * The route is drawn as a straight strip from start to hospital: the ambulance, the estimated
 * position while the phone is offline, the 5 demo signals with their state, the LoRa relay, and
 * each simulated controller's heartbeat and health.
 */
import { Button, Card, Chip, type Tone } from '../components/ui'

export type DemoScenarioId = 'without-alive' | 'with-alive' | 'signal-failure' | 'internet-loss'
export type DemoSignalState = 'normal' | 'red' | 'requested' | 'green' | 'fault' | 'passed' | 'restored' | 'suspected' | 'out' | 'checking' | 'withheld'
export type DemoHealth = 'ok' | 'suspected' | 'failed' | 'checking'
export type DemoScenario = { id: DemoScenarioId; title: string; summary: string; storyS: number; presentationS: number }
export type DemoStatus = { scenario: DemoScenarioId; state: 'running' | 'paused' | 'done'; storyS: number; durationS: number; presentationS: number; speed: number }
export type DemoRelayHop = { from: string; to: string; via: 'lora' | 'server'; distanceM: number | null }
export type DemoFrame = {
  scenario: DemoScenarioId
  storyS: number
  durationS: number
  distanceAlongM: number
  waitingAt: string | null
  online: boolean
  position: 'gps' | 'estimated'
  positionAgeS: number
  confidence: number
  estimate: { distanceAlongM: number } | null
  signals: { id: string; state: DemoSignalState; via: 'server' | 'lora' | null }[]
  controllers: { id: string; up: boolean; health: DemoHealth; lastHeartbeatS: number | null }[]
  plan: string[]
  relay: DemoRelayHop[]
  done: boolean
}
export type DemoEvent = { atS: number; kind: 'start' | 'signal' | 'link' | 'network' | 'brain' | 'position' | 'arrived'; text: string; signalId?: string }
export type DemoRoute = { start: { name: string }; destination: { name: string }; route: { distanceM: number }; signals: { id: string; name: string; distanceAlongM: number }[] }

type Command = 'start' | 'pause' | 'resume' | 'reset' | 'stop' | 'speed'

const SPEEDS = [1, 5, 13, 30, 60]

const stateLabel: Record<DemoSignalState, string> = {
  normal: 'Usual cycle',
  red: 'Red',
  requested: 'Green requested',
  green: 'Green',
  fault: 'No confirmation',
  passed: 'Passed',
  restored: 'Back to cycle',
  suspected: 'Suspected',
  out: 'Out of plan',
  checking: 'Checking',
  withheld: 'Green withheld',
}
const stateTone: Record<DemoSignalState, Tone> = {
  normal: 'neutral',
  red: 'danger',
  requested: 'info',
  green: 'verified',
  fault: 'danger',
  passed: 'neutral',
  restored: 'ok',
  suspected: 'warn',
  out: 'danger',
  checking: 'warn',
  withheld: 'warn',
}
const healthTone: Record<DemoHealth, Tone> = { ok: 'ok', suspected: 'warn', failed: 'danger', checking: 'warn' }
const kindTone: Record<DemoEvent['kind'], Tone> = { start: 'neutral', signal: 'info', link: 'warn', network: 'danger', brain: 'verified', position: 'warn', arrived: 'ok' }

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

export function DemoPanel({
  scenarios,
  route,
  status,
  frame,
  events,
  connected,
  send,
}: {
  scenarios: DemoScenario[]
  route: DemoRoute | null
  status: DemoStatus | null
  frame: DemoFrame | null
  events: DemoEvent[]
  connected: boolean
  send: (cmd: Command, arg?: unknown) => void
}) {
  const live = status && frame && frame.scenario === status.scenario ? frame : null
  const names = new Map(route?.signals.map((s) => [s.id, s.name]))

  return (
    <Card className="demo-panel">
      <div className="control-row">
        <div>
          <h2>Demo scenarios</h2>
          <p className="muted">Simulated on the shared demo route. The signals are demo points; ALIVE is not connected to them. Timings are illustrative.</p>
        </div>
        <Chip tone="info">Simulated</Chip>
      </div>

      <div className="demo-scenarios">
        {scenarios.map((s, i) => (
          <Button
            key={s.id}
            variant={status?.scenario === s.id ? 'primary' : 'secondary'}
            disabled={!connected}
            onClick={() => send('start', { scenario: s.id })}
            title={s.summary}
          >
            {String(i + 1).padStart(2, '0')} {s.title} · {s.presentationS} s
          </Button>
        ))}
        {scenarios.length === 0 && <p className="muted">No demo route on the server (backend/data/demo-route.json).</p>}
      </div>

      {status && (
        <>
          <div className="demo-controls">
            {status.state === 'paused' ? (
              <Button variant="secondary" disabled={!connected} onClick={() => send('resume')}>
                Resume
              </Button>
            ) : (
              <Button variant="secondary" disabled={!connected || status.state === 'done'} onClick={() => send('pause')}>
                Pause
              </Button>
            )}
            <Button variant="secondary" disabled={!connected} onClick={() => send('reset')}>
              Reset
            </Button>
            <Button variant="ghost" disabled={!connected} onClick={() => send('stop')}>
              Stop
            </Button>
            <label className="demo-speed">
              <span className="muted">Speed</span>
              <select className="input control-filter" value={SPEEDS.includes(Math.round(status.speed)) ? Math.round(status.speed) : ''} onChange={(e) => send('speed', Number(e.target.value))} disabled={!connected}>
                {!SPEEDS.includes(Math.round(status.speed)) && <option value="">{status.speed.toFixed(1)}×</option>}
                {SPEEDS.map((x) => (
                  <option key={x} value={x}>
                    {x}×
                  </option>
                ))}
              </select>
            </label>
            <Chip tone={status.state === 'running' ? 'ok' : status.state === 'paused' ? 'warn' : 'neutral'}>
              {status.state === 'running' ? 'Running' : status.state === 'paused' ? 'Paused' : 'Arrived'}
            </Chip>
            <span className="muted demo-time">
              Journey {clock(live?.storyS ?? status.storyS)} / {clock(status.durationS)}
            </span>
          </div>
          <div className="demo-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(((live?.storyS ?? status.storyS) / status.durationS) * 100)}>
            <span style={{ width: `${((live?.storyS ?? status.storyS) / status.durationS) * 100}%` }} />
          </div>
        </>
      )}

      {live && route && (
        <>
          <RouteStrip route={route} frame={live} />
          <div className="demo-detail">
            <div>
              <h3>Signals and controllers</h3>
              <ol className="demo-signals">
                {live.signals.map((s) => {
                  const c = live.controllers.find((x) => x.id === s.id)
                  const beat = c?.lastHeartbeatS != null ? live.storyS - c.lastHeartbeatS : null
                  return (
                    <li key={s.id}>
                      <strong>{s.id}</strong>
                      <span className="control-signal-name" title={names.get(s.id)}>
                        {names.get(s.id)}
                      </span>
                      <Chip tone={stateTone[s.state]} title={s.via ? `via ${s.via}` : undefined}>
                        {stateLabel[s.state]}
                        {s.via === 'lora' ? ' · LoRa' : ''}
                      </Chip>
                      <Chip tone={c ? healthTone[c.health] : 'neutral'} title="Controller health as the server sees it">
                        {c?.up ? '♥' : '✕'} {beat == null ? '–' : beat < 1 ? 'now' : `${Math.round(beat)} s ago`}
                        {c && c.health !== 'ok' ? ` · ${c.health}` : ''}
                      </Chip>
                    </li>
                  )
                })}
              </ol>
              <p className="muted demo-plan">
                Green plan: {live.plan.join(' → ')}
                {live.signals.length !== live.plan.length ? ` (without ${live.signals.filter((s) => !live.plan.includes(s.id)).map((s) => s.id).join(', ')})` : ''}
              </p>
            </div>
            <div>
              <h3>Position</h3>
              <div className="control-row">
                <Chip tone={live.online ? 'ok' : 'danger'}>{live.online ? 'Phone online · GPS' : 'Phone offline · estimated'}</Chip>
                <span className="muted">GPS fix {live.positionAgeS < 1 ? 'fresh' : `${Math.round(live.positionAgeS)} s old`}</span>
              </div>
              <div className={`demo-confidence ${live.confidence < 0.5 ? 'low' : ''}`} title="Confidence in the position">
                <span style={{ width: `${live.confidence * 100}%` }} />
              </div>
              <p className="muted">
                Confidence {Math.round(live.confidence * 100)}%
                {live.estimate ? ` · estimate ${Math.round(live.estimate.distanceAlongM - live.distanceAlongM)} m ahead of the real position` : ''}
                {live.waitingAt ? ` · stopped at ${live.waitingAt}` : ''}
              </p>
            </div>
          </div>
        </>
      )}

      {events.length > 0 && (
        <ol className="control-log-list demo-events" aria-live="polite">
          {events.map((e, i) => (
            <li key={`${e.atS}-${i}`}>
              <time className="muted">{clock(e.atS)}</time>
              <Chip tone={kindTone[e.kind]}>{e.kind}</Chip>
              <span>{e.text}</span>
            </li>
          ))}
        </ol>
      )}
    </Card>
  )
}

/** The route as a straight line from start to hospital, with everything placed by distance along it. */
function RouteStrip({ route, frame }: { route: DemoRoute; frame: DemoFrame }) {
  const W = 1000
  const L = 40
  const R = W - 40
  const Y = 70
  const D = route.route.distanceM
  const x = (m: number) => L + (Math.max(0, Math.min(D, m)) / D) * (R - L)
  const at = new Map(route.signals.map((s) => [s.id, s.distanceAlongM]))
  return (
    <svg className="demo-strip" viewBox={`0 0 ${W} 140`} role="img" aria-label={`Ambulance ${Math.round(frame.distanceAlongM)} m along the route`}>
      {frame.relay
        .filter((h) => h.via === 'lora' && at.has(h.from) && at.has(h.to))
        .map((h) => {
          const a = x(at.get(h.from)!)
          const b = x(at.get(h.to)!)
          return <path key={`${h.from}-${h.to}`} className="demo-relay" d={`M ${a} ${Y - 10} Q ${(a + b) / 2} ${Y - 55} ${b} ${Y - 10}`} />
        })}
      <line className="demo-road" x1={L} y1={Y} x2={R} y2={Y} />
      <line className="demo-road-done" x1={L} y1={Y} x2={x(frame.distanceAlongM)} y2={Y} />
      <text className="demo-end" x={L} y={Y + 48} textAnchor="start">
        {route.start.name}
      </text>
      <text className="demo-end" x={R} y={Y + 48} textAnchor="end">
        {route.destination.name}
      </text>
      {route.signals.map((s) => {
        const st = frame.signals.find((f) => f.id === s.id)?.state ?? 'normal'
        const c = frame.controllers.find((f) => f.id === s.id)
        return (
          <g key={s.id} className={`demo-sig demo-sig-${st}`}>
            <circle cx={x(s.distanceAlongM)} cy={Y} r={11} />
            <text x={x(s.distanceAlongM)} y={Y + 28} textAnchor="middle">
              {s.id}
              {c && !c.up ? ' ✕' : ''}
            </text>
          </g>
        )
      })}
      {frame.estimate && <circle className="demo-estimate" cx={x(frame.estimate.distanceAlongM)} cy={Y} r={9} />}
      <g className="demo-ambulance" transform={`translate(${x(frame.distanceAlongM)} ${Y})`}>
        <rect x={-13} y={-9} width={26} height={18} rx={4} />
        <path d="M -4 0 H 4 M 0 -4 V 4" />
      </g>
    </svg>
  )
}
