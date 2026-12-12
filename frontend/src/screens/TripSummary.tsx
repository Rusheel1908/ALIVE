import { config } from '../config'
import { useT } from '../i18n'
import { formatClock, formatDistance, formatDuration } from '../lib/format'
import { nav } from '../state/nav'
import { useTrips } from '../state/trip'
import type { Trip } from '../types'
import { AliveMark } from '../components/Icons'
import { Button, Stat } from '../components/ui'

export function TripStatsGrid({ trip }: { trip: Trip }) {
  const t = useT()
  const s = trip.stats
  if (!s) return null
  return (
    <div className="summary-grid">
      <Stat label={t('trip_id')} value={<span className="mono small">{trip.id}</span>} />
      <Stat label={t('duration')} value={formatDuration(s.durationS)} />
      <Stat label={t('distance_travelled')} value={formatDistance(s.distanceM)} />
      <Stat label={t('signals_coordinated')} value={s.signalsCoordinated} />
      <Stat label={t('signals_confirmed')} value={s.signalsConfirmed} />
      <Stat label={t('completed_at')} value={formatClock(s.completedAt)} />
    </div>
  )
}

export function TripSummary({ tripId }: { tripId: string }) {
  const t = useT()
  const { history } = useTrips()
  const trip = history.find((x) => x.id === tripId)
  if (!trip?.stats) return null
  const s = trip.stats

  return (
    <div className="screen summary-screen">
      <main className="screen-body summary-body">
        <div className="summary-hero">
          <div className="summary-mark">
            <AliveMark size={64} />
          </div>
          <svg className="summary-ecg" viewBox="0 0 400 60" aria-hidden="true">
            <path d="M0 30h120l10-14 10 14h12l8 18 14-44 12 52 8-26h18l8-8 8 8h152" />
          </svg>
          <p className="tagline">EVERY SECOND COUNTS.</p>
          <h1>{t('congrats')}</h1>
          <p className="muted">{t('trip_complete_sub', { hospital: trip.hospital?.name ?? '' })}</p>
        </div>

        {s.calculatedSavedS !== null ? (
          <div className="saved-hero">
            <span className="eyebrow">{t('time_saved')}</span>
            <strong>{formatDuration(s.calculatedSavedS)}</strong>
            <span className="estimate-tag">{t('calculated_label')}</span>
            <small className="muted">{t('calc_basis', { n: s.calculatedFrom ?? 0 })}</small>
            <small className="muted">
              {t('estimated_label')}: {formatDuration(s.estimatedSavedS)} · {t('est_basis', { n: s.signalsCoordinated, s: config.assumedSignalDelayS })}
            </small>
          </div>
        ) : (
          <div className="saved-hero">
            <span className="eyebrow">{t('time_saved')}</span>
            <strong>{formatDuration(s.estimatedSavedS)}</strong>
            <span className="estimate-tag">{t('estimated_label')}</span>
            <small className="muted">{t('est_basis', { n: s.signalsCoordinated, s: config.assumedSignalDelayS })}</small>
            <small className="muted">
              {t('calculated_saved')}: {t('calculated_na')}
            </small>
          </div>
        )}

        <TripStatsGrid trip={trip} />
      </main>
      <footer className="screen-footer">
        <Button block onClick={() => nav.reset({ name: 'dashboard' })}>
          {t('back_dashboard')}
        </Button>
      </footer>
    </div>
  )
}
