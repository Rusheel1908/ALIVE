import { useEffect, useState } from 'react'
import { hospitalName } from '../data/hospitals'
import { useT } from '../i18n'
import { formatAgo, formatDuration, isSameDay } from '../lib/format'
import { useBattery } from '../services/device'
import { useLocation } from '../services/location'
import { useNotifications } from '../services/notifications'
import { useAuth } from '../state/auth'
import { setDuty, useDuty } from '../state/duty'
import { nav } from '../state/nav'
import { beginTrip, useTrips } from '../state/trip'
import { AliveMark, IconAlert, IconBattery, IconBell, IconChevron, IconHistory, IconSettings, IconUser } from '../components/Icons'
import { GpsChip, NetworkChip, ServerChip } from '../components/status'
import { Banner, Button, Card, Dialog, IconButton, Stat, Toggle } from '../components/ui'

export function Dashboard() {
  const t = useT()
  const { driver } = useAuth()
  const onDuty = useDuty()
  const { status, fix, lastFixAt } = useLocation()
  const { active, history } = useTrips()
  const notifications = useNotifications()
  const battery = useBattery()
  const [askDuty, setAskDuty] = useState(false)
  const [dutyBlocked, setDutyBlocked] = useState(false)
  const [, tick] = useState(0)

  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(id)
  }, [])

  if (!driver) return null
  const now = Date.now()
  const today = history.filter((trip) => trip.stats?.outcome === 'completed' && isSameDay(trip.stats.completedAt, now))
  const savedToday = today.reduce((s, trip) => s + (trip.stats?.estimatedSavedS ?? 0), 0)
  const unread = notifications.filter((n) => !n.read).length
  const inProgress = active?.state === 'going_to_hospital'
  const draft = active && !inProgress

  const start = () => {
    if (inProgress) return nav.push({ name: 'liveTrip' })
    if (!onDuty) return setAskDuty(true)
    const p = fix ?? null
    beginTrip(driver.driverId, p ? { lat: p.lat, lng: p.lng } : { lat: NaN, lng: NaN })
    nav.push({ name: 'chooseHospital', mode: 'new' })
  }

  const toggleDuty = (on: boolean) => {
    if (!setDuty(on)) setDutyBlocked(true)
  }

  return (
    <div className="screen dashboard">
      <header className="dash-header">
        <div className="brand">
          <AliveMark size={30} />
          <span className="wordmark small">ALIVE</span>
        </div>
        <div className="dash-actions">
          <IconButton label={t('notifications')} badge={unread} onClick={() => nav.push({ name: 'notifications' })}>
            <IconBell />
          </IconButton>
          <IconButton label={t('profile')} onClick={() => nav.push({ name: 'profile' })}>
            <IconUser />
          </IconButton>
        </div>
      </header>

      <main className="screen-body stack dash-body">
        <div className="greeting">
          <h1>{t('hello', { name: driver.fullName.split(' ')[0] })}</h1>
          <p className="muted">{hospitalName(driver.hospitalId)}</p>
        </div>

        {battery && !battery.charging && battery.level <= 0.15 && (
          <Banner tone="danger" icon={<IconBattery size={18} />}>{t('battery_low', { pct: Math.round(battery.level * 100) })}</Banner>
        )}

        <Card className={`duty-card ${onDuty ? 'on' : ''}`}>
          <div className="duty-row">
            <div>
              <span className="eyebrow">{t('duty_title')}</span>
              <h2>{onDuty ? t('on_duty') : t('off_duty')}</h2>
            </div>
            <Toggle checked={onDuty} onChange={toggleDuty} label={t('duty_title')} />
          </div>
          <p className="duty-sub">{onDuty ? t('duty_on_body') : t('duty_off_body')}</p>
        </Card>

        {onDuty && (
          <Card className="status-card">
            <div className="status-grid">
              <div>
                <span className="eyebrow">{t('current_location')}</span>
                {fix ? (
                  <p className="mono">
                    {fix.lat.toFixed(5)}, {fix.lng.toFixed(5)}
                  </p>
                ) : (
                  <p className="muted">{status === 'denied' ? t('gps_denied_help') : t('gps_waiting')}</p>
                )}
                {lastFixAt && <small className="muted">{t('location_updated', { ago: formatAgo(lastFixAt, now) })}</small>}
              </div>
            </div>
            <div className="chip-row">
              <GpsChip />
              <NetworkChip />
              <ServerChip />
            </div>
          </Card>
        )}

        {inProgress && (
          <button className="card resume-card" onClick={() => nav.push({ name: 'liveTrip' })}>
            <IconAlert />
            <span>
              <strong>{t('active_trip')}</strong>
              <small>
                {active.id} · {active.hospital?.name}
              </small>
            </span>
            <span className="resume-cta">{t('resume_trip')}</span>
          </button>
        )}
        {draft && (
          <button className="card resume-card subtle" onClick={() => nav.push(active.state === 'route_preview' ? { name: 'routePreview' } : { name: 'chooseHospital', mode: 'new' })}>
            <IconAlert />
            <span>
              <strong>{t('draft_trip')}</strong>
              <small>{active.hospital?.name ?? t('choose_hospital_title')}</small>
            </span>
            <span className="resume-cta">{t('continue')}</span>
          </button>
        )}

        <Card className="stats-card">
          <Stat label={t('today_trips')} value={today.length} />
          <Stat label={t('today_saved')} value={formatDuration(savedToday)} sub={t('estimated')} />
        </Card>

        <nav className="quick-links">
          <button onClick={() => nav.push({ name: 'history' })}>
            <IconHistory /> <span>{t('menu_history')}</span> <IconChevron className="rot-270" />
          </button>
          <button onClick={() => nav.push({ name: 'settings' })}>
            <IconSettings /> <span>{t('menu_settings')}</span> <IconChevron className="rot-270" />
          </button>
        </nav>
      </main>

      <div className="emergency-dock">
        <Button variant="emergency" block onClick={start}>
          {inProgress ? t('resume_trip') : t('start_emergency')}
        </Button>
      </div>

      <Dialog
        open={askDuty}
        title={t('start_need_duty_title')}
        onClose={() => setAskDuty(false)}
        actions={
          <>
            <Button variant="ghost" onClick={() => setAskDuty(false)}>{t('cancel')}</Button>
            <Button
              onClick={() => {
                setAskDuty(false)
                setDuty(true)
                beginTrip(driver.driverId, fix ? { lat: fix.lat, lng: fix.lng } : { lat: NaN, lng: NaN })
                nav.push({ name: 'chooseHospital', mode: 'new' })
              }}
            >
              {t('go_on_duty_start')}
            </Button>
          </>
        }
      >
        {t('start_need_duty_body')}
      </Dialog>
      <Dialog open={dutyBlocked} title={t('duty_title')} onClose={() => setDutyBlocked(false)} actions={<Button onClick={() => setDutyBlocked(false)}>{t('ok')}</Button>}>
        {t('duty_locked_trip')}
      </Dialog>
    </div>
  )
}
