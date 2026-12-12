import { useEffect, useMemo, useState } from 'react'
import { config } from '../config'
import { useT } from '../i18n'
import { formatClock, formatDistance, formatDuration } from '../lib/format'
import { useCoordination } from '../services/coordination'
import { useBattery, useWakeLock } from '../services/device'
import { useLocation } from '../services/location'
import { useNetwork } from '../services/network'
import { planRoute } from '../services/plan'
import { nav } from '../state/nav'
import { useResolvedTheme, useSettings } from '../state/settings'
import { cancelTrip, changeRoute, reachHospital, useTrips } from '../state/trip'
import { MapView } from '../components/MapView'
import { IconAlert, IconBattery, IconChevron, IconGps, IconHospital, IconOffline, IconPhone, IconRecenter, IconServer, IconSignal } from '../components/Icons'
import { NetworkChip, SignalBadge } from '../components/status'
import { Banner, Button, Dialog, IconButton } from '../components/ui'

export function LiveTrip() {
  const t = useT()
  const theme = useResolvedTheme()
  const settings = useSettings()
  const { active: trip } = useTrips()
  const { fix, status: gpsStatus, lastFixAt } = useLocation()
  const { online } = useNetwork()
  const { connection, pending } = useCoordination()
  const battery = useBattery()
  const [follow, setFollow] = useState(true)
  const [listOpen, setListOpen] = useState(false)
  const [confirmEnd, setConfirmEnd] = useState(false)
  const [arrivalCheck, setArrivalCheck] = useState<{ distanceM: number | null } | null>(null)
  const [noControl, setNoControl] = useState(false)
  const [rerouting, setRerouting] = useState(false)
  const [rerouteFailed, setRerouteFailed] = useState(false)
  const [, tick] = useState(0)

  useWakeLock(trip?.state === 'going_to_hospital')
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(id)
  }, [])

  const last = trip?.path.length ? trip.path[trip.path.length - 1] : null
  const posLat = fix?.lat ?? last?.lat ?? trip?.start.lat ?? NaN
  const posLng = fix?.lng ?? last?.lng ?? trip?.start.lng ?? NaN
  const headingNow = fix?.course ?? null
  const ambulance = useMemo(
    () => (Number.isFinite(posLat) && Number.isFinite(posLng) ? { position: { lat: posLat, lng: posLng }, heading: headingNow } : null),
    [posLat, posLng, headingNow],
  )

  if (!trip || trip.state !== 'going_to_hospital' || !trip.route || !trip.hospital) {
    return (
      <div className="screen center-text pad">
        <p className="muted">{t('no_active_trip')}</p>
        <Button onClick={() => nav.reset({ name: 'dashboard' })}>{t('back_dashboard')}</Button>
      </div>
    )
  }

  const route = trip.route
  const position = ambulance?.position ?? trip.hospital.location
  const avgSpeed = route.distanceM / Math.max(1, route.durationS)
  const speed = fix?.speed && fix.speed > 2 ? fix.speed : avgSpeed
  const remainingM = Math.max(0, route.distanceM - trip.progressAlongM)
  const etaS = route.durationS * (remainingM / Math.max(1, route.distanceM))
  const upcoming = trip.signals.filter((s) => s.state !== 'passed')
  const next = upcoming[0]
  const toNext = next ? Math.max(0, next.distanceAlongM - trip.progressAlongM) : 0
  const coordinated = trip.signals.filter((s) => s.everRequested).length
  const estSaved = coordinated * config.assumedSignalDelayS
  const now = Date.now()
  const lowAccuracy = fix && gpsStatus === 'ok' && fix.accuracy > config.lowAccuracyM
  const offRoute = gpsStatus === 'ok' && !lowAccuracy && trip.offRouteM > config.offRouteM

  const reroute = async () => {
    if (!fix || !trip.hospital) return
    setRerouting(true)
    setRerouteFailed(false)
    try {
      const plan = await planRoute({ lat: fix.lat, lng: fix.lng }, trip.hospital)
      changeRoute(trip.hospital, plan.route, plan.signals, plan.signalsAvailable, 'reroute')
    } catch {
      setRerouteFailed(true)
    } finally {
      setRerouting(false)
    }
  }

  const arrive = (confirmed: boolean) => {
    const result = reachHospital(confirmed)
    if (result.ok) {
      const done = trip.id
      setArrivalCheck(null)
      nav.reset({ name: 'dashboard' })
      nav.push({ name: 'summary', tripId: done })
    } else setArrivalCheck({ distanceM: result.distanceM })
  }

  const callControl = () => {
    if (!settings.controlRoomNumber) return setNoControl(true)
    window.location.href = `tel:${settings.controlRoomNumber.replace(/[^\d+]/g, '')}`
  }

  return (
    <div className="screen live-screen">
      <MapView
        className="live-map"
        theme={theme}
        center={position}
        zoom={16}
        route={route}
        progressAlongM={trip.progressAlongM}
        hospital={trip.hospital}
        signals={trip.signals}
        ambulance={ambulance}
        follow={follow}
        onUserMove={() => setFollow(false)}
        bottomPadding={260}
      />

      <header className="live-top">
        <div className="live-top-row">
          <span className="trip-id">{trip.id}</span>
          <span className="stage-pill">{t('trip_going')}</span>
          <NetworkChip />
        </div>
        <div className="live-dest">
          <IconHospital size={18} />
          <strong>{trip.hospital.name}</strong>
        </div>
        <div className="live-eta">
          <span className="eta-big">{formatDuration(etaS)}</span>
          <span>
            {formatDistance(remainingM)} · {t('arrive_at', { time: formatClock(now + etaS * 1000) })}
          </span>
        </div>
      </header>

      <div className="live-banners">
        {(gpsStatus === 'lost' || gpsStatus === 'denied') && (
          <Banner tone="danger" icon={<IconGps size={18} />}>
            {t('gps_lost_banner', { time: lastFixAt ? formatClock(lastFixAt) : '—' })}
          </Banner>
        )}
        {lowAccuracy && <Banner tone="warn" icon={<IconGps size={18} />}>{t('low_accuracy_banner', { acc: Math.round(fix!.accuracy) })}</Banner>}
        {!online && <Banner tone="danger" icon={<IconOffline size={18} />}>{t('offline_banner', { n: pending })}</Banner>}
        {online && connection !== 'connected' && <Banner tone="warn" icon={<IconServer size={18} />}>{t('server_down_banner', { n: pending })}</Banner>}
        {offRoute && (
          <Banner tone="warn" icon={<IconAlert size={18} />} action={<Button variant="ghost" onClick={reroute} loading={rerouting}>{t('reroute')}</Button>}>
            {rerouteFailed ? t('route_failed') : t('off_route_banner')}
          </Banner>
        )}
        {battery && !battery.charging && battery.level <= 0.15 && (
          <Banner tone="danger" icon={<IconBattery size={18} />}>{t('battery_low', { pct: Math.round(battery.level * 100) })}</Banner>
        )}
      </div>

      {!follow && (
        <IconButton label={t('recenter')} className="recenter on-map" onClick={() => setFollow(true)}>
          <IconRecenter />
        </IconButton>
      )}

      <section className="live-sheet">
        {next ? (
          <div className="next-signal">
            <div className="next-signal-head">
              <span className="eyebrow">{t('next_signal')}</span>
              <SignalBadge signal={next} />
            </div>
            <h2>
              <IconSignal size={20} /> {next.name}
            </h2>
            <div className="next-signal-meta">
              <span>
                <small>{t('distance_to_signal')}</small>
                <strong>{formatDistance(toNext)}</strong>
              </span>
              <span>
                <small>{t('eta_signal')}</small>
                <strong>{formatDuration(toNext / speed)}</strong>
              </span>
            </div>
          </div>
        ) : (
          <div className="next-signal empty">
            <span className="eyebrow">{t('next_signal')}</span>
            <p>{trip.signalsAvailable === false ? t('signals_failed') : t('no_more_signals')}</p>
          </div>
        )}

        {trip.signals.length > 0 && (
          <>
            <button className="list-toggle" onClick={() => setListOpen((o) => !o)} aria-expanded={listOpen}>
              {t('all_signals')} ({trip.signals.length - upcoming.length}/{trip.signals.length})
              <IconChevron className={listOpen ? 'rot-180' : ''} size={18} />
            </button>
            {listOpen && (
              <ol className="signal-list">
                {trip.signals.map((s) => {
                  const d = s.distanceAlongM - trip.progressAlongM
                  return (
                    <li key={s.id} className={s.state === 'passed' ? 'passed' : ''}>
                      <span className="sig-name">{s.name}</span>
                      <span className="sig-meta">{s.state === 'passed' ? '—' : `${formatDistance(Math.max(0, d))} · ${formatDuration(Math.max(0, d) / speed)}`}</span>
                      <SignalBadge signal={s} />
                    </li>
                  )
                })}
              </ol>
            )}
          </>
        )}

        <p className="saved-line">
          {t('time_saved_est')}: <strong>{formatDuration(estSaved)}</strong> <small className="muted">({t('estimated')})</small>
        </p>

        <div className="live-controls">
          <Button variant="secondary" onClick={() => nav.push({ name: 'chooseHospital', mode: 'change' })}>
            <IconHospital size={18} /> {t('change_hospital')}
          </Button>
          <Button variant="secondary" onClick={callControl}>
            <IconPhone size={18} /> {t('call_control')}
          </Button>
        </div>
        <Button variant="primary" block onClick={() => arrive(false)}>
          {t('reached_hospital')}
        </Button>
        <button className="link danger end-trip" onClick={() => setConfirmEnd(true)}>
          {t('end_trip')}
        </button>
      </section>

      <Dialog
        open={confirmEnd}
        title={t('end_trip_title')}
        onClose={() => setConfirmEnd(false)}
        actions={
          <>
            <Button variant="ghost" onClick={() => setConfirmEnd(false)}>{t('keep_going')}</Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirmEnd(false)
                cancelTrip()
                nav.reset({ name: 'dashboard' })
              }}
            >
              {t('end_trip_confirm')}
            </Button>
          </>
        }
      >
        {t('end_trip_body')}
      </Dialog>

      <Dialog
        open={arrivalCheck !== null}
        title={t('arrival_far_title')}
        onClose={() => setArrivalCheck(null)}
        actions={
          <>
            <Button variant="ghost" onClick={() => setArrivalCheck(null)}>{t('keep_going')}</Button>
            <Button onClick={() => arrive(true)}>{t('confirm_arrival')}</Button>
          </>
        }
      >
        {arrivalCheck?.distanceM != null ? t('arrival_far_body', { d: formatDistance(arrivalCheck.distanceM) }) : t('arrival_unknown_body')}
      </Dialog>

      <Dialog
        open={noControl}
        title={t('control_not_set')}
        onClose={() => setNoControl(false)}
        actions={
          <>
            <Button variant="ghost" onClick={() => setNoControl(false)}>{t('cancel')}</Button>
            <Button
              onClick={() => {
                setNoControl(false)
                nav.push({ name: 'settings' })
              }}
            >
              {t('go_settings')}
            </Button>
          </>
        }
      >
        {t('control_not_set_body')}
      </Dialog>
    </div>
  )
}
