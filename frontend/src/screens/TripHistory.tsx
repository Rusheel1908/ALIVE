import { useEffect, useState } from 'react'
import { useT } from '../i18n'
import { formatDateTime, formatDistance, formatDuration, isSameDay } from '../lib/format'
import { nav } from '../state/nav'
import { syncTripHistory, useTrips } from '../state/trip'
import { IconChevron } from '../components/Icons'
import { Chip, Field, Screen, TextInput } from '../components/ui'

export function TripHistory() {
  const t = useT()
  const { history } = useTrips()
  const [date, setDate] = useState('')

  useEffect(() => {
    void syncTripHistory()
  }, [])

  const filtered = date ? history.filter((trip) => isSameDay(trip.createdAt, new Date(`${date}T00:00`).getTime())) : history

  return (
    <Screen title={t('history_title')}>
      <div className="filter-row">
        <Field label={t('filter_date')}>
          <TextInput type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        {date && (
          <button className="link" onClick={() => setDate('')}>
            {t('clear_filter')}
          </button>
        )}
      </div>

      {filtered.length === 0 ? (
        <p className="muted center-text pad">{t('no_trips')}</p>
      ) : (
        <ul className="history-list">
          {filtered.map((trip) => (
            <li key={trip.id}>
              <button onClick={() => nav.push({ name: 'tripDetail', tripId: trip.id })}>
                <div className="history-head">
                  <span className="mono small">{trip.id}</span>
                  {trip.stats?.outcome === 'cancelled' && <Chip tone="warn">{t('cancelled_tag')}</Chip>}
                  <span className="muted small">{formatDateTime(trip.startedAt ?? trip.createdAt)}</span>
                </div>
                <div className="history-route">
                  <span>
                    <small>{t('from')}</small> {Number.isFinite(trip.start.lat) ? `${trip.start.lat.toFixed(4)}, ${trip.start.lng.toFixed(4)}` : '—'}
                  </span>
                  <span>
                    <small>{t('to')}</small> {trip.hospital?.name ?? '—'}
                  </span>
                </div>
                <div className="history-stats">
                  <span>{formatDuration(trip.stats?.durationS ?? NaN)}</span>
                  <span>{formatDistance(trip.stats?.distanceM ?? NaN)}</span>
                  <span>
                    {trip.stats && trip.stats.calculatedSavedS !== null ? (
                      <>
                        {t('time_saved')}: {formatDuration(trip.stats.calculatedSavedS)} <small>({t('calculated_label')})</small>
                      </>
                    ) : (
                      <>
                        {t('time_saved')}: {formatDuration(trip.stats?.estimatedSavedS ?? 0)} <small>({t('estimated')})</small>
                      </>
                    )}
                  </span>
                </div>
                <IconChevron className="rot-270 history-go" size={18} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Screen>
  )
}
