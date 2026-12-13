/**
 * ALIVE 3D Hardware Simulation (?hardware, served on port 5181 by `npm run dev:hardware`).
 *
 * The white 3D engineering workspace is the product; controls and telemetry sit in panels
 * around it. The scene shows state the server derives from the existing demo engine
 * (hardware:frame on the control channel). Nothing here runs a simulation of its own.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { fetchDemoRoute, fetchDemoScenarios, type DemoScenario, type ScenarioId } from '../services/demo'
import { fetchEyeHealth, fetchHardwareModel, runEyeCheck, PACKET_LABEL, type EyeHealth, type HardwareFrame, type HardwareModel, type Packet } from '../services/hardware'
import './hardware.css'
import { COLOR, JUNCTION_LABEL, PACKET_COLOR, SIGNAL_IDS } from './scene/layout'
import { MODULES, moduleState, type ModuleKey } from './scene/field'
import type { ConnectionGroup } from './scene/parts'
import { HardwareScene, type FlyRequest } from './scene/Scene'
import { useHardwareLink } from './useHardwareLink'

const REFUSAL: Record<string, string> = {
  no_demo: 'No scenario is running. Start one first.',
  finished: 'The scenario has finished. Reset to run it again.',
  no_alive_network: 'Without ALIVE there is no signal network to act on.',
  already_failed: 'Signal 03 is already down.',
  not_failed: 'Signal 03 is not down.',
  already_passed: 'The ambulance is already past Signal 03.',
  once_per_run: 'That works once per run. Reset to try again.',
  not_connected: 'Not connected to the server (enter the admin key).',
  timeout: 'The server did not answer.',
  unknown_scenario: 'Unknown scenario.',
  demo_route_missing: 'The server has no demo route.',
}

const GROUPS: { key: ConnectionGroup; label: string; color: string }[] = [
  { key: 'gps', label: 'GPS', color: COLOR.gps },
  { key: 'server', label: 'Server relay', color: COLOR.server },
  { key: 'lora', label: 'LoRa', color: COLOR.lora },
  { key: 'camera', label: 'Camera / Eye', color: COLOR.camera },
  { key: 'power', label: 'Power', color: COLOR.power },
  { key: 'signal', label: 'Signal I/O', color: COLOR.signal },
]

const mmss = (x: number) => {
  const s = Math.round(x)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function HardwareSim() {
  const [model, setModel] = useState<HardwareModel | null>(null)
  const [month, setMonth] = useState<number | null>(null)
  const [loadError, setLoadError] = useState('')
  const [signalsM, setSignalsM] = useState<number[]>([])
  const [scenarios, setScenarios] = useState<DemoScenario[]>([])
  const [scenario, setScenario] = useState<ScenarioId>('with-alive')
  const link = useHardwareLink(model?.frame ?? null)
  const [selected, setSelected] = useState<string | null>(null)
  const [fieldId, setFieldId] = useState('S03')
  const [explode, setExplode] = useState(true)
  const [fly, setFly] = useState<FlyRequest>(null)
  const [show, setShow] = useState<Record<ConnectionGroup, boolean>>({ gps: true, server: true, lora: true, camera: true, power: true, signal: true })
  const [toast, setToast] = useState('')
  const [draftKey, setDraftKey] = useState('')
  const [busy, setBusy] = useState(false)
  const labels = useRef<HTMLDivElement>(null)

  useEffect(() => {
    Promise.all([fetchDemoRoute(), fetchDemoScenarios()])
      .then(([r, s]) => {
        setSignalsM(r.signals.map((x) => x.distanceAlongM))
        setScenarios(s.filter((x) => x.id !== 'without-alive').concat(s.filter((x) => x.id === 'without-alive')))
      })
      .catch(() => setLoadError('Could not reach the ALIVE server. Start the backend on port 4000.'))
  }, [])
  useEffect(() => {
    fetchHardwareModel(month ?? undefined)
      .then(setModel)
      .catch(() => setLoadError('Could not load the hardware model from the server.'))
  }, [month])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 4_000)
    return () => clearTimeout(t)
  }, [toast])

  const frame: HardwareFrame | null = link.frame ?? model?.frame ?? null

  const select = useCallback((id: string | null) => {
    setSelected(id)
    if (id && SIGNAL_IDS.includes(id as (typeof SIGNAL_IDS)[number])) {
      setFieldId(id)
      setExplode(true)
    }
    if (id?.startsWith('module:')) setFieldId(id.split(':')[1])
  }, [])
  const focus = useCallback((id: string) => setFly({ id, nonce: Date.now() }), [])

  const run = async (event: string, ...args: unknown[]) => {
    setBusy(true)
    const res = await link.command(event, ...args)
    setBusy(false)
    if (res.error) setToast(REFUSAL[res.error] ?? res.error)
  }

  const st = link.status
  const running = st?.state === 'running'
  const paused = st?.state === 'paused'
  const connected = link.link === 'connected'

  return (
    <div className="hw-root">
      <header className="hw-top">
        <div className="hw-brand">
          <div className="hw-brand-title">ALIVE · 3D Hardware Simulation</div>
          <div className="hw-brand-sub">
            <span className="hw-badge">SIMULATED</span> Engineering view of the demo network. Values are illustrative.
          </div>
        </div>

        <div className="hw-controls">
          {connected ? (
            <>
              <select value={scenario} onChange={(e) => setScenario(e.target.value as ScenarioId)} aria-label="Scenario">
                {(scenarios.length ? scenarios : [{ id: 'with-alive', title: 'With ALIVE' } as DemoScenario]).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
              <button className="hw-btn hw-btn-primary" disabled={busy} onClick={() => run('demo:start', { scenario })}>
                Start
              </button>
              {paused ? (
                <button className="hw-btn" disabled={busy} onClick={() => run('demo:resume')}>
                  Resume
                </button>
              ) : (
                <button className="hw-btn" disabled={busy || !running} onClick={() => run('demo:pause')}>
                  Pause
                </button>
              )}
              <button className="hw-btn" disabled={busy || !st} onClick={() => run('demo:reset')}>
                Reset
              </button>
              <span className="hw-sep" />
              <button className="hw-btn hw-btn-danger" disabled={busy || !st} onClick={() => run('demo:fail')}>
                Fail Signal 03
              </button>
              <button className="hw-btn hw-btn-ok" disabled={busy || !st} onClick={() => run('demo:restore')}>
                Restore Signal 03
              </button>
            </>
          ) : (
            <form
              className="hw-key"
              onSubmit={(e) => {
                e.preventDefault()
                if (draftKey.trim()) link.submitKey(draftKey.trim())
              }}
            >
              <span>{link.link === 'connecting' ? 'Connecting to the server…' : link.error || 'Admin key to drive the demo:'}</span>
              {link.link !== 'connecting' ? (
                <>
                  <input type="password" value={draftKey} onChange={(e) => setDraftKey(e.target.value)} placeholder="ADMIN_KEY" />
                  <button className="hw-btn hw-btn-primary" type="submit">
                    Connect
                  </button>
                </>
              ) : null}
            </form>
          )}
        </div>
      </header>

      <div className="hw-main">
        <div className="hw-viewport">
          <div ref={labels} className="hw-labels" />
          <HardwareScene
            portal={labels}
            frame={frame}
            signalsM={signalsM}
            packets={link.packets}
            clock={link.clock}
            selected={selected}
            onSelect={select}
            show={show}
            fieldId={fieldId}
            explode={explode}
            fly={fly}
            onFocus={focus}
          />
          <div className="hw-view-tools">
            <button className="hw-chip" onClick={() => focus('home')}>
              Reset camera
            </button>
            <button className="hw-chip" disabled={!selected} onClick={() => selected && focus(selected.startsWith('packet:') ? 'lora' : selected)}>
              Focus selected
            </button>
            <button className={`hw-chip ${explode ? 'on' : ''}`} onClick={() => setExplode((x) => !x)}>
              {explode ? 'Collapse' : 'Explode'} {fieldId}
            </button>
            <span className="hw-sep" />
            {GROUPS.map((g) => (
              <button key={g.key} className={`hw-chip ${show[g.key] ? 'on' : ''}`} onClick={() => setShow((s) => ({ ...s, [g.key]: !s[g.key] }))} title={`Show or hide ${g.label} connections`}>
                <i style={{ background: g.color }} />
                {g.label}
              </button>
            ))}
          </div>
          <div className="hw-title">ALIVE Simulated Network</div>
          <div className="hw-help">Drag: rotate · Wheel: zoom · Right-drag: pan · Click: inspect · Double-click: focus</div>
          {loadError ? <div className="hw-toast hw-toast-error">{loadError}</div> : toast ? <div className="hw-toast">{toast}</div> : null}
        </div>

        <aside className="hw-inspector">
          <Inspector selected={selected} frame={frame} model={model} history={link.history} onSelect={select} onFocus={focus} month={month ?? model?.day.month ?? 1} setMonth={setMonth} />
        </aside>
      </div>

      <footer className="hw-bottom">
        <div className="hw-timeline">
          <div className="hw-timeline-row">
            <strong>{frame?.scenario ? scenarios.find((s) => s.id === frame.scenario)?.title ?? frame.scenario : 'No scenario running'}</strong>
            <span>{st ? st.state.toUpperCase() : 'IDLE'}</span>
            <span>
              Story {mmss(frame?.storyS ?? 0)} / {mmss(frame?.durationS ?? 0)}
            </span>
            <span>Clock {frame?.clock.text ?? '--:--'} (simulated)</span>
          </div>
          <div className="hw-progress">
            <div style={{ width: `${frame && frame.durationS ? (100 * frame.storyS) / frame.durationS : 0}%` }} />
          </div>
          <div className="hw-event">{frame?.server.lastEvent ?? 'Start a scenario to see the hardware respond to the demo engine.'}</div>
        </div>
        <div className="hw-legend">
          {(['heartbeat', 'green-request', 'ack', 'neighbour-report', 'ambulance-passed', 'plan-update', 'gps', 'image', 'detection'] as const).map((k) => (
            <span key={k}>
              <i style={{ background: PACKET_COLOR[k], border: k === 'ambulance-passed' ? '1px solid #8892a0' : undefined }} />
              {PACKET_LABEL[k]}
            </span>
          ))}
          <span>
            <i style={{ background: COLOR.lost }} />
            Lost
          </span>
        </div>
      </footer>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Inspector
// ---------------------------------------------------------------------------------------------

type InspectorProps = {
  selected: string | null
  frame: HardwareFrame | null
  model: HardwareModel | null
  history: Packet[]
  onSelect: (id: string | null) => void
  onFocus: (id: string) => void
  month: number
  setMonth: (m: number) => void
}

function Inspector(p: InspectorProps) {
  const sel = p.selected
  if (!sel) return <Overview {...p} />
  if (sel === 'server') return <ServerPanel {...p} />
  if (SIGNAL_IDS.includes(sel as (typeof SIGNAL_IDS)[number])) return <ControllerPanel id={sel} {...p} />
  if (sel === 'lora') return <LoraPanel {...p} />
  if (sel === 'solar') return <SolarPanel {...p} />
  if (sel === 'eye') return <EyePanel {...p} />
  if (sel === 'signal-io') return <SignalPanel {...p} />
  if (sel === 'gps') return <GpsPanel {...p} />
  if (sel === 'field') return <Overview {...p} />
  if (sel.startsWith('module:')) {
    const [, id, key] = sel.split(':')
    return <ModulePanel id={id} k={key as ModuleKey} {...p} />
  }
  if (sel.startsWith('packet:')) return <PacketPanel id={sel.slice(7)} {...p} />
  return <Overview {...p} />
}

function Head({ title, sub, focusId, onFocus }: { title: string; sub?: string; focusId?: string; onFocus?: (id: string) => void }) {
  return (
    <div className="hw-ins-head">
      <div>
        <h2>{title}</h2>
        {sub ? <p>{sub}</p> : null}
      </div>
      {focusId && onFocus ? (
        <button className="hw-chip" onClick={() => onFocus(focusId)}>
          Focus
        </button>
      ) : null}
    </div>
  )
}

function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="hw-rows">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  )
}

function Section({ title, children, tag }: { title: string; children: ReactNode; tag?: string }) {
  return (
    <section className="hw-sec">
      <h3>
        {title}
        {tag ? <span className="hw-tag">{tag}</span> : null}
      </h3>
      {children}
    </section>
  )
}

function PacketList({ packets, onSelect, empty = 'No packets yet.' }: { packets: Packet[]; onSelect: (id: string) => void; empty?: string }) {
  if (!packets.length) return <p className="hw-muted">{empty}</p>
  return (
    <ul className="hw-packets">
      {packets.map((x) => (
        <li key={x.id} onClick={() => onSelect(`packet:${x.id}`)} className={x.lost ? 'lost' : ''}>
          <i style={{ background: x.lost ? COLOR.lost : PACKET_COLOR[x.kind] }} />
          <span className="t">{mmss(x.atS)}</span>
          <span className="k">{PACKET_LABEL[x.kind]}</span>
          <span className="r">
            {x.from} → {x.to}
          </span>
          <span className="v">{x.path === 'lora' ? 'direct' : x.path === 'server' ? 'via server' : x.path}</span>
        </li>
      ))}
    </ul>
  )
}

function Overview({ frame, onSelect }: InspectorProps) {
  const items: [string, string][] = [
    ['gps', 'Ambulance GPS → ALIVE server'],
    ['server', 'Server plans the route, timing and green corridor'],
    ['S01', 'Server → first junction controller'],
    ['lora', 'LoRa relay → neighbour junctions'],
    ['signal-io', 'Signal interface → green output'],
    ['eye', 'After the passage: camera → Dr Darwin Eye → result to server'],
    ['solar', 'Solar → charge controller → battery → controller, radio, camera, signal'],
  ]
  return (
    <div>
      <Head title="ALIVE system overview" sub="Click any block in the 3D view to inspect it. Double-click to focus it." />
      <Section title="How the data flows">
        <ol className="hw-flow">
          {items.map(([id, text]) => (
            <li key={id} onClick={() => onSelect(id)}>
              {text}
            </li>
          ))}
        </ol>
      </Section>
      <Section title="Junctions">
        <ul className="hw-junctions">
          {SIGNAL_IDS.map((id) => {
            const c = frame?.controllers.find((k) => k.id === id)
            return (
              <li key={id} onClick={() => onSelect(id)}>
                <b>{id}</b> {JUNCTION_LABEL[id]}
                <span className={`hw-pill ${!c?.up ? 'fail' : c.health !== 'ok' ? 'warn' : 'ok'}`}>{!c ? '—' : !c.up ? 'DOWN' : c.health}</span>
                <span className="hw-muted">{c?.signalState ?? ''}</span>
              </li>
            )
          })}
        </ul>
      </Section>
      <p className="hw-note">{frame?.note ?? 'SIMULATED. All hardware values are illustrative.'}</p>
    </div>
  )
}

function ServerPanel({ frame, history, onSelect, onFocus }: InspectorProps) {
  const recent = history.filter((x) => x.from === 'server' || x.to === 'server').slice(0, 14)
  return (
    <div>
      <Head title="ALIVE Central Server" sub="Demo engine · GPS processing · route · signal timing · junction coordination · events" focusId="server" onFocus={onFocus} />
      <Section title="Status" tag="SIMULATED">
        <Rows
          rows={[
            ['Scenario', frame?.scenario ?? 'idle'],
            ['Driver app link', frame?.server.online ? 'online (GPS)' : 'offline (estimated position)'],
            ['Green plan', frame?.server.plan.join(' → ') ?? '—'],
          ]}
        />
      </Section>
      <Section title="Relay (who alerts whom)">
        <table className="hw-table">
          <thead>
            <tr>
              <th>From</th>
              <th>To</th>
              <th>Path</th>
              <th>Distance</th>
            </tr>
          </thead>
          <tbody>
            {frame?.server.relay.map((h) => (
              <tr key={`${h.from}-${h.to}`}>
                <td>{h.from}</td>
                <td>{h.to}</td>
                <td>{h.via === 'lora' ? 'direct LoRa' : 'server'}</td>
                <td>{h.distanceM !== null ? `${h.distanceM} m` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
      <Section title="Last engine event">
        <p className="hw-event-text">{frame?.server.lastEvent ?? '—'}</p>
      </Section>
      <Section title="Server traffic">
        <PacketList packets={recent} onSelect={onSelect} />
      </Section>
    </div>
  )
}

function ControllerPanel({ id, frame, history, onSelect, onFocus }: InspectorProps & { id: string }) {
  const c = frame?.controllers.find((k) => k.id === id)
  const links = frame?.links.filter((l) => l.from === id || l.to === id) ?? []
  const packets = history.filter((x) => x.from === id || x.to === id).slice(0, 16)
  if (!c) return <Head title={id} sub="No data yet." />
  return (
    <div>
      <Head title={`${id} · ${JUNCTION_LABEL[id]}`} sub={c.name} focusId={id} onFocus={onFocus} />
      <Section title="Controller" tag="SIMULATED">
        <Rows
          rows={[
            ['Status', <span key="s" className={`hw-pill ${!c.up ? 'fail' : c.health !== 'ok' ? 'warn' : 'ok'}`}>{c.up ? `running · ${c.health}` : 'DOWN · not responding'}</span>],
            ['In green plan', c.inPlan ? 'yes' : 'no'],
            ['Signal state', `${c.signalState}${c.via ? ` (via ${c.via})` : ''}`],
            ['Last heartbeat', c.lastHeartbeatS !== null ? `story ${mmss(c.lastHeartbeatS)}` : '—'],
          ]}
        />
      </Section>
      <Section title="LoRa">
        <Rows rows={[['Radio', c.radio === 'tx' ? 'transmitting' : c.radio === 'rx' ? 'listening' : 'off']]} />
        <table className="hw-table">
          <thead>
            <tr>
              <th>Link</th>
              <th>Dist.</th>
              <th>RSSI</th>
              <th>Margin</th>
              <th>State</th>
            </tr>
          </thead>
          <tbody>
            {links.map((l) => (
              <tr key={l.id}>
                <td>{l.kind === 'server' ? 'server' : l.from === id ? l.to : l.from}</td>
                <td>{l.distanceM !== null ? `${l.distanceM} m` : '—'}</td>
                <td>{l.budget ? `${l.budget.rssiDbm} dBm` : '—'}</td>
                <td>{l.budget ? `${l.budget.marginDb} dB` : '—'}</td>
                <td className={l.active ? 'ok' : 'fail'}>{l.active ? (l.inRelay ? 'in relay' : 'up') : 'inactive'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
      <Section title="Camera, battery, signal">
        <Rows
          rows={[
            ['Camera', c.camera],
            ['Battery', `${c.power.socPct.toFixed(1)}%`],
            ['Solar in', `${c.power.solarW.toFixed(1)} W`],
            ['Load', `${c.power.loadW.toFixed(2)} W (camera ${c.power.cameraW} W, radio ${c.power.radioW} W)`],
            ['Signal output', `${c.output.lamp} · ${c.output.mode}`],
          ]}
        />
      </Section>
      <Section title="Connected devices">
        <ul className="hw-devices">
          {MODULES.map((m) => (
            <li key={m.key} onClick={() => onSelect(`module:${id}:${m.key}`)}>
              <b>{m.title}</b>
              <span>{moduleState(m.key, c)}</span>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Packet history">
        <PacketList packets={packets} onSelect={onSelect} />
      </Section>
    </div>
  )
}

function LoraPanel({ frame, model, history, onSelect, onFocus }: InspectorProps) {
  const lp = model?.lora.params
  const traffic = history.filter((x) => x.path === 'lora' || x.path === 'server').slice(0, 20)
  const lost = history.filter((x) => x.lost).length
  return (
    <div>
      <Head title="LoRa Communication Network" sub={model?.lora.rangeRule} focusId="lora" onFocus={onFocus} />
      {lp ? (
        <Section title="Radio parameters" tag="ILLUSTRATIVE">
          <Rows
            rows={[
              ['Spreading factor', `SF${lp.spreadingFactor}`],
              ['Bandwidth', `${lp.bandwidthHz / 1000} kHz`],
              ['Coding rate', `4/${lp.codingRate + 4}`],
              ['Preamble', `${lp.preambleSymbols} symbols`],
              ['Header / CRC', `${lp.explicitHeader ? 'explicit' : 'implicit'} / ${lp.crc ? 'on' : 'off'}`],
              ['Carrier', `${lp.frequencyMHz} MHz`],
              ['TX power, antenna', `${lp.txPowerDbm} dBm, ${lp.antennaGainDbi} dBi`],
              ['Path loss model', `log-distance, n = ${lp.pathLossExponent}`],
            ]}
          />
          <p className="hw-muted">No regulatory limit is implied by these settings.</p>
        </Section>
      ) : null}
      {model ? (
        <Section title="Time on air (Semtech formula)">
          <table className="hw-table">
            <thead>
              <tr>
                <th>Packet</th>
                <th>B</th>
                {model.timeOnAir[0].bySf.map((x) => (
                  <th key={x.sf}>SF{x.sf}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {model.timeOnAir.map((r) => (
                <tr key={r.kind}>
                  <td>{PACKET_LABEL[r.kind]}</td>
                  <td>{r.bytes}</td>
                  {r.bySf.map((x) => (
                    <td key={x.sf} className={x.sf === lp?.spreadingFactor ? 'hl' : ''}>
                      {x.ms}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="hw-muted">Milliseconds.</p>
        </Section>
      ) : null}
      <Section title="Live links">
        <table className="hw-table">
          <thead>
            <tr>
              <th>Hop</th>
              <th>Dist.</th>
              <th>Loss</th>
              <th>SNR</th>
              <th>Margin</th>
              <th>State</th>
            </tr>
          </thead>
          <tbody>
            {frame?.links
              .filter((l) => l.kind === 'lora')
              .map((l) => (
                <tr key={l.id}>
                  <td>
                    {l.from}–{l.to}
                  </td>
                  <td>{l.distanceM} m</td>
                  <td>{l.budget?.pathLossDb} dB</td>
                  <td>{l.budget?.snrDb} dB</td>
                  <td>{l.budget?.marginDb} dB</td>
                  <td className={l.active ? 'ok' : 'fail'}>{!l.inRange ? 'out of range' : l.active ? (l.inRelay ? 'relay' : 'up') : 'inactive'}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </Section>
      <Section title="Communication history" tag={`${lost} lost`}>
        <PacketList packets={traffic} onSelect={onSelect} />
      </Section>
    </div>
  )
}

/** A small single-series chart of the 24-hour day, with a hover readout. */
function DayChart({ steps, value, unit, color, max, nowHour }: { steps: HardwareModel['day']['steps']; value: (s: HardwareModel['day']['steps'][number]) => number; unit: string; color: string; max: number; nowHour?: number }) {
  const [hover, setHover] = useState<number | null>(null)
  const W = 320
  const H = 92
  const pad = { l: 30, r: 8, t: 8, b: 18 }
  const x = (h: number) => pad.l + (h / 24) * (W - pad.l - pad.r)
  const y = (v: number) => pad.t + (1 - v / max) * (H - pad.t - pad.b)
  const line = steps.map((s, i) => `${i ? 'L' : 'M'}${x(s.hour).toFixed(1)},${y(value(s)).toFixed(1)}`).join('')
  const area = `${line}L${x(24)},${y(0)}L${x(0)},${y(0)}Z`
  const hv = hover !== null ? steps[hover] : null
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="hw-chart"
      onMouseMove={(e) => {
        const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
        const h = (((e.clientX - r.left) / r.width) * W - pad.l) / (W - pad.l - pad.r) * 24
        const i = Math.round(Math.max(0, Math.min(24, h)) / (24 / (steps.length - 1)))
        setHover(Math.max(0, Math.min(steps.length - 1, i)))
      }}
      onMouseLeave={() => setHover(null)}
    >
      {[0, 0.5, 1].map((f) => (
        <g key={f}>
          <line x1={pad.l} x2={W - pad.r} y1={y(max * f)} y2={y(max * f)} stroke="#e6ebf1" />
          <text x={pad.l - 4} y={y(max * f) + 3} textAnchor="end" className="ax">
            {Math.round(max * f)}
          </text>
        </g>
      ))}
      {[0, 6, 12, 18, 24].map((h) => (
        <text key={h} x={x(h)} y={H - 4} textAnchor="middle" className="ax">
          {String(h).padStart(2, '0')}
        </text>
      ))}
      <path d={area} fill={color} opacity={0.12} />
      <path d={line} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" />
      {nowHour !== undefined ? <line x1={x(nowHour)} x2={x(nowHour)} y1={pad.t} y2={H - pad.b} stroke="#26313d" strokeDasharray="3 3" /> : null}
      {hv ? (
        <g>
          <line x1={x(hv.hour)} x2={x(hv.hour)} y1={pad.t} y2={H - pad.b} stroke="#8892a0" />
          <circle cx={x(hv.hour)} cy={y(value(hv))} r={4} fill={color} stroke="#fff" strokeWidth={2} />
          <text x={Math.min(W - 70, x(hv.hour) + 6)} y={pad.t + 10} className="tip">
            {`${String(Math.floor(hv.hour)).padStart(2, '0')}:${String(Math.round((hv.hour % 1) * 60)).padStart(2, '0')} · ${value(hv).toFixed(1)} ${unit}`}
          </text>
        </g>
      ) : null}
    </svg>
  )
}

function SolarPanel({ frame, model, onFocus, month, setMonth }: InspectorProps) {
  if (!model) return <Head title="Solar Power Subsystem" sub="Loading…" />
  const d = model.day
  const pw = model.power
  const maxW = Math.max(10, Math.ceil(Math.max(...d.steps.map((s) => s.solarW)) / 10) * 10)
  return (
    <div>
      <Head title="Solar Power Subsystem" sub="Panel → charge controller → battery → controller, radio, camera, signal" focusId="solar" onFocus={onFocus} />
      <Section title="Now" tag="SIMULATED">
        <Rows
          rows={[
            ['Irradiance (PVGIS avg.)', `${frame?.solar.irradianceWm2 ?? 0} W/m²`],
            ['Panel output', `${frame?.solar.solarW ?? 0} W`],
            ...(frame?.controllers.map((c) => [`${c.id} battery / load`, `${c.power.socPct.toFixed(1)}% · ${c.power.loadW.toFixed(2)} W${c.up ? '' : ' (controller down)'}`] as [string, string]) ?? []),
          ]}
        />
      </Section>
      <Section title="24-hour Bengaluru day" tag="ILLUSTRATIVE LOADS">
        <div className="hw-month">
          {MONTHS.map((m, i) => (
            <button key={m} className={`hw-chip ${month === i + 1 ? 'on' : ''}`} onClick={() => setMonth(i + 1)}>
              {m}
            </button>
          ))}
        </div>
        <div className="hw-chart-title">Panel output (W)</div>
        <DayChart steps={d.steps} value={(s) => s.solarW} unit="W" color="#d99100" max={maxW} nowHour={frame?.clock.hour} />
        <div className="hw-chart-title">Battery charge (%)</div>
        <DayChart steps={d.steps} value={(s) => s.socPct} unit="%" color="#1d73c9" max={100} nowHour={frame?.clock.hour} />
        <Rows
          rows={[
            ['Solar energy', `${d.solarWh} Wh/day`],
            ['Load energy', `${d.loadWh} Wh/day`],
            ['Curtailed (battery full)', `${d.curtailedWh} Wh`],
            ['Battery start → end', `${pw.params.startSocPct}% → ${d.endSocPct}% (min ${d.minSocPct}%)`],
          ]}
        />
      </Section>
      <Section title="Energy budget" tag="ILLUSTRATIVE">
        <Rows
          rows={[
            ['Panel', `${pw.params.panelWp} Wp × PR ${pw.params.performanceRatio}`],
            ['Battery', `${pw.params.batteryWh} Wh, charge eff. ${pw.params.chargeEfficiency}`],
            ['Always-on load', `${pw.baseLoadW} W`],
            ['Radio TX (heartbeats)', `${pw.radioTxAvgW} W avg`],
            ['Camera (passages)', `${pw.cameraAvgW} W avg · ${pw.params.passagesPerDay}/day × ${pw.params.awakePerPassageS} s`],
            ...Object.entries(pw.params.loadsW).map(([k, v]) => [`  ${k}`, `${v} W`] as [string, string]),
          ]}
        />
      </Section>
      <p className="hw-note">
        Irradiance: {model.solar.source}, {model.solar.location.latitude}° N {model.solar.location.longitude}° E, fetched {model.solar.fetchedAt}. {model.solar.quantity}.
      </p>
    </div>
  )
}

function EyePanel({ frame, model, history, onSelect, onFocus }: InspectorProps) {
  const [health, setHealth] = useState<EyeHealth | null>(null)
  const [junction, setJunction] = useState('S03')
  const [file, setFile] = useState<File | null>(null)
  const [cameraKey, setCameraKey] = useState('')
  const [result, setResult] = useState<string>('')
  const [checking, setChecking] = useState(false)
  useEffect(() => {
    fetchEyeHealth()
      .then(setHealth)
      .catch(() => setHealth({ reachable: false, ok: false, status: 'server not reachable' }))
  }, [])
  const flow = history.filter((x) => x.kind === 'image' || x.kind === 'detection').slice(0, 12)
  const cp = model?.camera
  return (
    <div>
      <Head title="Dr Darwin Eye · camera subsystem" sub="Camera → image capture → transmission → AI detection → ambulance confirmation → server" focusId="eye" onFocus={onFocus} />
      <Section title="Cameras" tag="SIMULATED">
        <table className="hw-table">
          <tbody>
            {frame?.controllers.map((c) => (
              <tr key={c.id}>
                <td>{c.id}</td>
                <td className={c.camera === 'unavailable' ? 'fail' : ['capturing', 'uploading', 'detecting', 'confirmed'].includes(c.camera) ? 'ok' : ''}>{c.camera}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <Rows rows={[['Last detection', frame?.eye.lastDetection ? `ambulance at ${frame.eye.lastDetection.signalId}, story ${mmss(frame.eye.lastDetection.atS)} (SIMULATED)` : '—']]} />
      </Section>
      {cp ? (
        <Section title="Timing" tag="ILLUSTRATIVE">
          <Rows
            rows={[
              ['Wake', 'when the green is requested (request lead before arrival)'],
              ['Capture', `${cp.params.captureBeforeS} s before to ${cp.params.captureAfterS} s after the passage`],
              ['Upload', `${cp.params.frames} × ${cp.params.frameKB} KB at ${cp.params.uplinkKbps} kbit/s = ${cp.uploadS} s`],
              ['Eye answer', `${cp.params.eyeLatencyS} s`],
              ['Sleep', `${cp.params.holdS} s after the result (or when the signal is handed back)`],
            ]}
          />
        </Section>
      ) : null}
      <Section title="Detection activity">
        <PacketList packets={flow} onSelect={onSelect} empty="No camera traffic yet." />
      </Section>
      <Section title="Real Dr Darwin Eye">
        <Rows rows={[['Eye service', health ? (health.ok ? 'up, model loaded' : health.reachable ? `reachable, ${health.status}` : `not reachable (${health.status})`) : 'checking…']]} />
        <p className="hw-muted">Sends one image through the existing camera route (POST /api/camera/check) to the real Eye. This is not part of the simulation.</p>
        <form
          className="hw-eye-form"
          onSubmit={async (e) => {
            e.preventDefault()
            if (!file) return
            setChecking(true)
            const r = await runEyeCheck(junction, file, cameraKey).catch((err: Error) => ({ ok: false, error: err.message }))
            setChecking(false)
            setResult(JSON.stringify(r, null, 1))
          }}
        >
          <select value={junction} onChange={(e) => setJunction(e.target.value)}>
            {SIGNAL_IDS.map((id) => (
              <option key={id}>{id}</option>
            ))}
          </select>
          <input type="file" accept="image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <input type="password" placeholder="Camera key (if set)" value={cameraKey} onChange={(e) => setCameraKey(e.target.value)} />
          <button className="hw-btn hw-btn-primary" disabled={!file || checking}>
            {checking ? 'Checking…' : 'Run Eye check'}
          </button>
        </form>
        {result ? <pre className="hw-pre">{result}</pre> : null}
      </Section>
    </div>
  )
}

function SignalPanel({ frame, model, onFocus }: InspectorProps) {
  const cyc = model?.signalCycle
  return (
    <div>
      <Head title="Traffic Signal I/O" sub="Red / yellow / green outputs per junction, and the green corridor" focusId="signal-io" onFocus={onFocus} />
      <Section title="Outputs" tag="SIMULATED">
        <table className="hw-table">
          <thead>
            <tr>
              <th>Channel</th>
              <th>Lamp</th>
              <th>Mode</th>
            </tr>
          </thead>
          <tbody>
            {frame?.controllers.map((c) => (
              <tr key={c.id}>
                <td>
                  {c.id} {JUNCTION_LABEL[c.id]}
                </td>
                <td>
                  <span className={`hw-lamp ${c.output.lamp}`} /> {c.output.lamp}
                </td>
                <td className={c.output.mode === 'failed' ? 'fail' : c.output.mode === 'corridor' ? 'ok' : ''}>{c.output.mode}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
      {cyc ? (
        <Section title="Usual cycle" tag="ILLUSTRATIVE">
          <Rows
            rows={[
              ['Red / green / yellow', `${cyc.redS} / ${cyc.greenS} / ${cyc.yellowS} s`],
              ['Offset per junction', `${cyc.offsetS} s`],
              ['Failed controller', 'no ALIVE control; shown as flashing yellow (cabinet fallback)'],
            ]}
          />
        </Section>
      ) : null}
    </div>
  )
}

function GpsPanel({ frame, history, onSelect, onFocus }: InspectorProps) {
  const a = frame?.ambulance
  return (
    <div>
      <Head title="Ambulance GPS Input" sub="Driver app → GPS fixes → ALIVE server" focusId="gps" onFocus={onFocus} />
      {a ? (
        <Section title="Position" tag="SIMULATED">
          <Rows
            rows={[
              ['Coordinates', `${a.lat.toFixed(5)}, ${a.lng.toFixed(5)}`],
              ['Along the route', `${Math.round(a.distanceAlongM)} / ${a.routeM} m (${Math.round(a.progress * 100)}%)`],
              ['Speed', `${a.speedKmh} km/h`],
              ['Time to hospital', `${mmss(a.remainingS)} (story)`],
              ['Waiting at', a.waitingAt ?? '—'],
              ['Position source', a.online ? 'GPS through the server' : `estimated (confidence ${Math.round(a.confidence * 100)}%)`],
            ]}
          />
        </Section>
      ) : null}
      <Section title="GPS events">
        <PacketList packets={history.filter((x) => x.kind === 'gps').slice(0, 14)} onSelect={onSelect} />
      </Section>
    </div>
  )
}

function ModulePanel({ id, k, frame, model, onSelect, onFocus }: InspectorProps & { id: string; k: ModuleKey }) {
  const c = frame?.controllers.find((x) => x.id === id)
  const m = MODULES.find((x) => x.key === k)
  const toa = model?.timeOnAir.find((x) => x.kind === 'heartbeat')?.bySf.find((x) => x.sf === model.lora.params.spreadingFactor)?.ms
  const extra: [string, string][] =
    k === 'radio' && toa !== undefined
      ? [['Heartbeat time on air', `${toa} ms`]]
      : k === 'antenna'
        ? (frame?.links.filter((l) => l.kind === 'lora' && (l.from === id || l.to === id)).map((l) => [`${l.from}–${l.to}`, `${l.budget?.rssiDbm} dBm, margin ${l.budget?.marginDb} dB, ${l.active ? 'up' : 'inactive'}`] as [string, string]) ?? [])
        : k === 'battery' && model
          ? [['Capacity', `${model.power.params.batteryWh} Wh`]]
          : []
  return (
    <div>
      <Head title={m?.title ?? k} sub={`${id} field controller · ${JUNCTION_LABEL[id]}`} focusId={`module:${id}:${k}`} onFocus={onFocus} />
      <Section title="State" tag="SIMULATED">
        <Rows rows={[['State', moduleState(k, c)], ['Controller', c?.up ? 'up' : 'DOWN'], ...extra]} />
      </Section>
      <button className="hw-btn" onClick={() => onSelect(id)}>
        Back to {id}
      </button>
    </div>
  )
}

function PacketPanel({ id, history, frame, onSelect }: InspectorProps & { id: string }) {
  const p = history.find((x) => x.id === id) ?? frame?.packets.find((x) => x.id === id)
  if (!p) return <Head title="Packet" sub="This packet is no longer in the history." />
  return (
    <div>
      <Head title={PACKET_LABEL[p.kind]} sub={p.text} />
      <Section title="Packet" tag="SIMULATED">
        <Rows
          rows={[
            ['From → to', `${p.from} → ${p.to}`],
            ['Path', p.path === 'lora' ? 'direct LoRa' : p.path === 'server' ? 'through the server' : p.path === 'cellular' ? 'mobile data (driver app)' : 'camera uplink to the Eye'],
            ['Sent (story)', mmss(p.atS)],
            ['Size', p.bytes >= 1024 ? `${Math.round(p.bytes / 1024)} KB` : `${p.bytes} B`],
            ['Time on air', p.airtimeMs !== null ? `${p.airtimeMs} ms` : '—'],
            ['Delivered', p.lost ? 'NO · lost' : 'yes'],
          ]}
        />
      </Section>
      {SIGNAL_IDS.includes(p.from as (typeof SIGNAL_IDS)[number]) ? (
        <button className="hw-btn" onClick={() => onSelect(p.from)}>
          Open {p.from}
        </button>
      ) : null}
    </div>
  )
}

export default HardwareSim
