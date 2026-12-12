import { config } from '../config'
import { useT, type Key } from '../i18n'
import { formatDateTime, formatDuration } from '../lib/format'
import { useResolvedTheme } from '../state/settings'
import { useTrips } from '../state/trip'
import { MapView } from '../components/MapView'
import { Chip, Screen } from '../components/ui'
import { TripStatsGrid } from './TripSummary'

export function TripDetail({ tripId }: { tripId: string }) {
  const t = useT()
  const theme = useResolvedTheme()
  const { history } = useTrips()
  const trip = history.find((x) => x.id === tripId)
  if (!trip) return <Screen title={t('trip_detail_title')}><p className="muted">{t('no_trips')}</p></Screen>
  const s = trip.stats

  return (
    <Screen title={t('trip_detail_title')}>
      <div className="detail-map">
        <MapView theme={theme} center={trip.hospital?.location ?? config.defaultCenter} route={trip.route} hospital={trip.hospital} signals={trip.signals} fitToRoute />
      </div>
      <h2 className="sheet-title">{trip.hospital?.name}</h2>
      <p className="muted small">{formatDateTime(trip.startedAt ?? trip.createdAt)}</p>
      {s && (
        <div className="saved-inline">
          {s.calculatedSavedS !== null ? (
            <>
              {t('time_saved')}: <strong>{formatDuration(s.calculatedSavedS)}</strong> <Chip tone="ok">{t('calculated_label')}</Chip>
              <small className="muted">{t('calc_basis', { n: s.calculatedFrom ?? 0 })}</small>
              <small className="muted">
                {t('estimated_label')}: {formatDuration(s.estimatedSavedS)}
              </small>
            </>
          ) : (
            <>
              {t('time_saved')}: <strong>{formatDuration(s.estimatedSavedS)}</strong> <Chip tone="info">{t('estimated_label')}</Chip>
              <small className="muted">
                {t('calculated_saved')}: {t('calculated_na')}
              </small>
            </>
          )}
        </div>
      )}
      <TripStatsGrid trip={trip} />

      <h2 className="section-title">{t('timeline')}</h2>
      <ol className="timeline">
        {trip.events.map((e) => (
          <li key={e.id}>
            <time>{new Date(e.at).toLocaleTimeString()}</time>
            <span>{t(`ev_${e.type}` as Key)}</span>
            {e.localOnly ? (
              <Chip>{t('local_record')}</Chip>
            ) : e.synced ? (
              <Chip tone="ok">{t('synced_server')}</Chip>
            ) : (
              <Chip tone="warn">{t('saved_local')}</Chip>
            )}
          </li>
        ))}
      </ol>
    </Screen>
  )
}
