/**
 * Server dashboard (in the control room, ?control only; never in the driver app): signal health,
 * failure reports and per-signal timing figures for the demo. The live log stays where it was in
 * the control room, next to this. Everything here is SIMULATED, from the server's demo engine
 * (see services/dashboard.ts):
 *   signal health    the server's simulated controllers: last heartbeat and health
 *   failure reports  neighbours reporting a signal silent, the server confirming it, the phone's link
 *   signal network   the server's green plan, its LoRa relay and its confidence in the position
 *   timing figures   worked out here from the frame, not Dr Darwin Brain's own outputs
 */
import { useEffect, useMemo, useState } from 'react'
import { Card, Chip } from '../components/ui'
import { clock, type DemoFrame, type DemoRoute, type DemoStatus, type DemoView } from '../services/demo'
import { hasSignalNetwork } from '../services/signalMessages'
import { darwinCalculations, failureReports, GREEN_LEAD_S, reporterLabel, REQUEST_LEAD_S, signalHealth, type Health, type ReceivedDemoEvent } from '../services/dashboard'

type Props = {
  route: DemoRoute | null
  status: DemoStatus | null
  view: DemoView
  /** Newest first, with the wall-clock time each one came in. */
  events: ReceivedDemoEvent[]
  /** Wall-clock ms of the latest demo frame, for the lag check. */
  frameReceivedAt: number | null
}

const healthLabel: Record<Health, string> = { healthy: 'Healthy', waiting: 'Waiting', fault: 'Fault', unknown: 'Unknown' }
// Healthy is green, waiting amber, fault red, unknown grey (see .health in styles.css).

const wallTime = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const km = (m: number) => `${(m / 1000).toFixed(2)} km`

/** Seconds until something is due: "in 1:05", or "due now" once it has passed. */
const dueIn = (s: number | null) => (s === null ? '—' : s > 0 ? `in ${clock(s)}` : 'due now')

function HealthDot({ health }: { health: Health }) {
  return (
    <span className="health" data-health={health}>
      <i className="health-dot" aria-hidden="true" />
      {healthLabel[health]}
    </span>
  )
}

/** The server's green plan and LoRa relay, and how sure it is of the ambulance's position. */
function SignalNetwork({ route, frame }: { route: DemoRoute | null; frame: DemoFrame | null }) {
  const network = !!frame && hasSignalNetwork(frame.scenario)
  const out = frame && route ? route.signals.filter((s) => !frame.plan.includes(s.id)).map((s) => s.id) : []
  return (
    <Card className="dash-network">
      <div className="control-row">
        <h2>Signal network</h2>
        {network && out.length > 0 && <Chip tone="danger">Without {out.join(', ')}</Chip>}
      </div>
      {!frame ? (
        <p className="muted">Start a scenario to see the green plan and the relay.</p>
      ) : !network ? (
        <p className="muted">Without ALIVE: no green plan and no LoRa relay.</p>
      ) : (
        <>
          <p className="dash-sub">
            <strong>Green plan</strong> {frame.plan.join(' → ')}
          </p>
          <span className="dash-sub muted">LoRa relay (the server alerts the first signal; each alerts the next)</span>
          <ul className="dash-relay">
            {frame.relay.map((h) => (
              <li key={`${h.from}-${h.to}`}>
                <Chip tone={h.via === 'lora' ? 'info' : 'neutral'}>
                  {h.from === 'server' ? 'Server' : h.from} → {h.to}
                  {h.distanceM !== null ? ` · ${h.distanceM} m` : ''}
                </Chip>
              </li>
            ))}
          </ul>
          <div className="control-row">
            <strong className="dash-sub">Position</strong>
            <Chip tone={frame.online ? 'ok' : 'danger'}>{frame.online ? 'GPS' : 'Estimated (phone offline)'}</Chip>
          </div>
          <div className={`demo-confidence ${frame.confidence < 0.5 ? 'low' : ''}`} role="meter" aria-label="Confidence in the position" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(frame.confidence * 100)}>
            <span style={{ width: `${frame.confidence * 100}%` }} />
          </div>
          <span className="muted dash-sub">
            Confidence {Math.round(frame.confidence * 100)}% · last GPS fix {frame.positionAgeS < 1 ? 'fresh' : `${Math.round(frame.positionAgeS)} s old`}
            {frame.estimate ? ` · estimate ${Math.abs(Math.round(frame.estimate.distanceAlongM - frame.distanceAlongM))} m ${frame.estimate.distanceAlongM >= frame.distanceAlongM ? 'ahead of' : 'behind'} the real position` : ''}
          </span>
        </>
      )}
    </Card>
  )
}

export function ServerDashboard({ route, status, view, events, frameReceivedAt }: Props) {
  // A wall clock for the lag check; ticks once a second.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(t)
  }, [])

  const health = useMemo(() => (route ? signalHealth(route, status, view, events, frameReceivedAt, now) : []), [route, status, view, events, frameReceivedAt, now])
  const reports = useMemo(() => failureReports(events), [events])
  const calc = useMemo(() => (route ? darwinCalculations(route, view) : null), [route, view])

  return (
    <>
      <Card className="dash-health">
        <div className="control-row">
          <h2>Signal health</h2>
          <Chip tone="warn">Simulated controllers</Chip>
        </div>
        <p className="muted dash-note">The server's view of the 5 simulated demo controllers: their heartbeats over LoRa and what their neighbours report. Demo signals only.</p>
        <div className="dash-table-wrap">
          <table className="dash-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Junction</th>
                <th>Online</th>
                <th>Last heartbeat</th>
                <th>Health</th>
              </tr>
            </thead>
            <tbody>
              {health.map((r) => (
                <tr key={r.id}>
                  <td>
                    <strong>{r.id}</strong>
                  </td>
                  <td className="dash-name">{r.name}</td>
                  <td>{r.online === null ? '—' : r.online ? 'Yes' : 'No'}</td>
                  <td className="dash-num">{r.lastHeartbeatS === null ? '—' : `${clock(r.lastHeartbeatS)} story`}</td>
                  <td title={r.note}>
                    <HealthDot health={r.health} />
                    <span className="muted dash-sub">{r.note}</span>
                  </td>
                </tr>
              ))}
              {health.length === 0 && (
                <tr>
                  <td colSpan={5} className="muted">
                    Loading the demo route…
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="dash-legend muted">
          <span>
            <HealthDot health="healthy" /> · beating
          </span>
          <span>
            <HealthDot health="waiting" /> · suspected, being checked, awaiting confirmation or lagging
          </span>
          <span>
            <HealthDot health="fault" /> · confirmed failed or never confirmed</span>
          <span>
            <HealthDot health="unknown" /> · no demo or no ALIVE network
          </span>
        </div>
      </Card>

      <SignalNetwork route={route} frame={status ? view.frame : null} />

      <Card className="dash-failures">
        <div className="control-row">
          <h2>Failure reports</h2>
          {reports.length > 0 && <Chip tone="danger">{reports.length}</Chip>}
        </div>
        <ol className="dash-report-list" aria-live="polite">
          {reports.map((r) => (
            <li key={r.key}>
              <div className="control-row">
                <strong>{r.what}</strong>
                {r.clears && <Chip tone={r.resolvedS === null ? 'danger' : 'ok'}>{r.resolvedS === null ? 'Open' : `Cleared ${clock(r.resolvedS)}`}</Chip>}
              </div>
              <span className="muted dash-sub">
                {r.storyS === null ? '' : `${clock(r.storyS)} story · `}received {wallTime(r.receivedAt)} · by {reporterLabel(r.reportedBy)}
              </span>
              <span className="dash-sub">{r.detail}</span>
            </li>
          ))}
          {reports.length === 0 && <li className="muted">No failures reported. Try the Signal 03 failure or Driver loses internet scenario.</li>}
        </ol>
      </Card>

      <Card className="dash-darwin">
        <div className="control-row">
          <h2>Dr Darwin calculations</h2>
          <Chip tone="info">Calculated in the control room</Chip>
        </div>
        <p className="muted dash-note">
          Worked out from the server's demo frame: its position (or, offline, its estimate), its green plan and its LoRa relay. Not Dr Darwin Brain's own figures. Request due {REQUEST_LEAD_S} s and
          green {GREEN_LEAD_S} s before the ambulance arrives (the demo engine's defaults).
        </p>
        {calc ? (
          <>
            <p className="dash-speed">
              Speed <strong>{Math.round(calc.speedMps * 3.6)} km/h</strong>{' '}
              <span className="muted">{calc.speedSource === 'measured' ? '(measured from the demo frames)' : '(planned average: route distance ÷ With ALIVE journey time)'}</span>
              {calc.position === 'estimated' && (
                <>
                  {' '}
                  · <Chip tone={calc.confidence >= 0.5 ? 'warn' : 'danger'}>Estimated position, confidence {Math.round(calc.confidence * 100)}%</Chip>
                </>
              )}
            </p>
            <div className="dash-table-wrap">
              <table className="dash-table">
                <thead>
                  <tr>
                    <th>Signal</th>
                    <th>Distance left</th>
                    <th>ETA</th>
                    <th>Green request</th>
                    <th>Green needed</th>
                    <th>Via</th>
                  </tr>
                </thead>
                <tbody>
                  {calc.rows.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <strong>{r.id}</strong> <span className="muted dash-sub">{r.name}</span>
                      </td>
                      {r.passed ? (
                        <td colSpan={4} className="muted">
                          Passed
                        </td>
                      ) : !r.inPlan ? (
                        <td colSpan={4} className="muted">
                          Out of the green plan: no green asked
                        </td>
                      ) : (
                        <>
                          <td className="dash-num">{km(r.distanceM)}</td>
                          <td className="dash-num">{r.etaS === null ? '—' : clock(r.etaS)}</td>
                          <td className="dash-num">{r.state === 'requested' || r.state === 'green' || r.state === 'fault' ? 'sent' : dueIn(r.requestInS)}</td>
                          <td className="dash-num">{r.state === 'green' ? 'green' : r.state === 'fault' ? 'not confirmed' : dueIn(r.greenInS)}</td>
                        </>
                      )}
                      <td>{r.via === null ? '—' : `${r.via === 'lora' ? 'LoRa' : 'server'}${r.viaPlanned ? ' (next)' : ''}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <p className="muted">Start a scenario to see the figures.</p>
        )}
      </Card>
    </>
  )
}
