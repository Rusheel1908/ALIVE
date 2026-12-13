/**
 * Comparison screen (in the control room, ?control only; never in the driver app): the demo trip
 * without ALIVE next to the same trip with ALIVE, for the presenter to show the audience full
 * screen, usually after the two scenarios have run. Patient to hospital only, as in the demo.
 *
 * Every number comes from the demo route's timings (see compareJourneys in services/demo.ts), so
 * it stays right if the timings change. They are ILLUSTRATIVE demo timings, not measured, and the
 * whole screen says SIMULATED.
 */
import { useEffect, useMemo, useRef } from 'react'
import { Button, Chip } from '../components/ui'
import { clock, compareJourneys, minutesText, type DemoRoute, type JourneyPart } from '../services/demo'

type Props = { route: DemoRoute; onClose: () => void }

/** Signed m:ss, for a saving that can be negative (with ALIVE the demo drives a little slower). */
const signed = (s: number) => (s < 0 ? `−${clock(-s)}` : clock(s))

const FOCUSABLE = 'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'

/** One journey as a bar on a shared time axis, so the two bars can be compared by length. */
function JourneyBar({ parts, scaleS, ticks }: { parts: JourneyPart[]; scaleS: number; ticks?: { id: string; atS: number }[] }) {
  const pct = (s: number) => `${(s / scaleS) * 100}%`
  return (
    <div className="compare-bar">
      {parts.map((p, i) => (
        <span
          key={i}
          className={`compare-seg compare-seg-${p.kind}`}
          style={{ left: pct(p.startS), width: pct(p.endS - p.startS) }}
          title={p.kind === 'wait' ? `${p.signalId}: red, waits ${clock(p.endS - p.startS)}` : `Driving ${clock(p.endS - p.startS)}`}
        >
          {p.kind === 'wait' && <span className="compare-seg-label">{p.signalId}</span>}
        </span>
      ))}
      {ticks?.map((t) => (
        <span key={t.id} className="compare-tick" style={{ left: pct(t.atS) }} title={`${t.id}: green held, no wait`}>
          <span className="compare-tick-label">{t.id}</span>
        </span>
      ))}
    </div>
  )
}

export function ComparisonOverlay({ route, onClose }: Props) {
  const c = useMemo(() => compareJourneys(route), [route])
  const dialog = useRef<HTMLDivElement>(null)
  // The control room re-renders on every demo frame; keeping onClose in a ref means the effect
  // below runs once per opening and does not pull focus back to the close button each frame.
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  }, [onClose])

  // A modal dialog: focus goes in on open and back to the button that opened it on close; Esc
  // closes it; Tab stays inside; the page behind does not scroll.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    dialog.current?.querySelector<HTMLElement>('.compare-close')?.focus()
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close.current()
        return
      }
      if (e.key !== 'Tab' || !dialog.current) return
      const items = [...dialog.current.querySelectorAll<HTMLElement>(FOCUSABLE)]
      if (!items.length) return
      const first = items[0]
      const last = items[items.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = overflow
      opener?.focus()
    }
  }, [])

  const scaleS = Math.max(c.withoutAlive.totalS, c.withAlive.totalS, 1)
  // An axis tick every 5 minutes (every minute on a very short route).
  const step = scaleS > 600 ? 300 : 60
  const axis = Array.from({ length: Math.floor(scaleS / step) + 1 }, (_, i) => i * step)
  const savedPct = c.withoutAlive.totalS > 0 ? Math.round((c.savedS / c.withoutAlive.totalS) * 100) : 0
  const reds = c.signals.filter((s) => s.withoutS > 0).length

  return (
    <div className="compare-backdrop">
      <div ref={dialog} className="compare" role="dialog" aria-modal="true" aria-labelledby="compare-title" aria-describedby="compare-note">
        <div className="simulated-banner">SIMULATED · demo route, demo signals, illustrative timings</div>

        <header className="compare-header">
          <div>
            <h2 id="compare-title">Without ALIVE vs With ALIVE</h2>
            <p className="muted">
              {route.start.name} → {route.destination.name} · {(route.route.distanceM / 1000).toFixed(1)} km · {c.signals.length} signals
            </p>
          </div>
          <Button className="compare-close" variant="secondary" onClick={onClose} aria-label="Close the comparison">
            Close
          </Button>
        </header>

        <div className="compare-totals">
          <div className="compare-total compare-total-without">
            <span className="compare-total-label">Without ALIVE</span>
            <strong className="compare-total-value">{minutesText(c.withoutAlive.totalS)}</strong>
            <span className="muted">
              {clock(c.withoutAlive.totalS)} · driving {clock(c.withoutAlive.driveS)} + waiting at {reds} reds {clock(c.withoutAlive.waitS)}
            </span>
          </div>
          <div className="compare-total compare-total-with">
            <span className="compare-total-label">With ALIVE</span>
            <strong className="compare-total-value">{minutesText(c.withAlive.totalS)}</strong>
            <span className="muted">{clock(c.withAlive.totalS)} · green held at every signal, no red waits</span>
          </div>
          <div className="compare-total compare-total-saved">
            <span className="compare-total-label">Time saved</span>
            <strong className="compare-total-value">{minutesText(c.savedS)}</strong>
            <span className="muted">
              {clock(c.savedS)} · about {savedPct}% less time on the road
            </span>
          </div>
        </div>

        <section className="compare-card" aria-labelledby="compare-timeline-title">
          <div className="control-row">
            <h3 id="compare-timeline-title">The two journeys</h3>
            <div className="compare-legend">
              <span>
                <i className="compare-key compare-seg-drive" aria-hidden="true" /> Driving
              </span>
              <span>
                <i className="compare-key compare-seg-wait" aria-hidden="true" /> Waiting at a red
              </span>
            </div>
          </div>
          <div
            className="compare-timeline"
            role="img"
            aria-label={`Without ALIVE: ${clock(c.withoutAlive.totalS)}, of which ${clock(c.withoutAlive.waitS)} waiting at red signals. With ALIVE: ${clock(c.withAlive.totalS)}, no waiting.`}
          >
            <span className="compare-row-label">Without ALIVE</span>
            <JourneyBar parts={c.withoutAlive.parts} scaleS={scaleS} />
            <span className="compare-row-time">{clock(c.withoutAlive.totalS)}</span>

            <span className="compare-row-label">With ALIVE</span>
            <JourneyBar parts={c.withAlive.parts} scaleS={scaleS} ticks={c.withAlive.signalAtS} />
            <span className="compare-row-time">{clock(c.withAlive.totalS)}</span>

            <span />
            <div className="compare-axis" aria-hidden="true">
              {axis.map((s) => (
                <span key={s} style={{ left: `${(s / scaleS) * 100}%` }}>
                  {Math.round(s / 60)} min
                </span>
              ))}
            </div>
            <span />
          </div>
        </section>

        <section className="compare-card" aria-labelledby="compare-signals-title">
          <h3 id="compare-signals-title">Wait at each signal</h3>
          <div className="dash-table-wrap">
            <table className="dash-table compare-table">
              <thead>
                <tr>
                  <th>Signal</th>
                  <th>Without ALIVE</th>
                  <th>With ALIVE</th>
                  <th>Saved</th>
                </tr>
              </thead>
              <tbody>
                {c.signals.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <strong>{s.id}</strong> <span className="muted dash-sub">{s.name}</span>
                    </td>
                    <td className="dash-num">
                      <Chip tone={s.withoutS > 0 ? 'danger' : 'neutral'}>{s.withoutS > 0 ? `Red · ${clock(s.withoutS)}` : 'No wait'}</Chip>
                    </td>
                    <td className="dash-num">
                      <Chip tone="ok">Green · {clock(s.withS)}</Chip>
                    </td>
                    <td className="dash-num">{signed(s.withoutS - s.withS)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">Driving</th>
                  <td className="dash-num">{clock(c.withoutAlive.driveS)}</td>
                  <td className="dash-num">{clock(c.withAlive.totalS)}</td>
                  <td className="dash-num">{signed(c.withoutAlive.driveS - c.withAlive.totalS)}</td>
                </tr>
                <tr>
                  <th scope="row">Total</th>
                  <td className="dash-num">
                    <strong>{clock(c.withoutAlive.totalS)}</strong>
                  </td>
                  <td className="dash-num">
                    <strong>{clock(c.withAlive.totalS)}</strong>
                  </td>
                  <td className="dash-num">
                    <strong>{signed(c.savedS)}</strong>
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>

        <p id="compare-note" className="muted compare-note">
          Illustrative demo timings, not measured. Demo route and demo signals placed on real junctions; ALIVE is not connected to these signals.
        </p>
      </div>
    </div>
  )
}
