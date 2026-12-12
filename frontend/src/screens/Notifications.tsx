import { useEffect } from 'react'
import { useT } from '../i18n'
import { formatDateTime } from '../lib/format'
import { clearNotifications, markAllRead, useNotifications } from '../services/notifications'
import { Screen } from '../components/ui'

export function Notifications() {
  const t = useT()
  const items = useNotifications()

  // Opening the list marks everything as read.
  useEffect(() => {
    if (items.some((n) => !n.read)) markAllRead()
  }, [items])

  return (
    <Screen
      title={t('notifications_title')}
      right={
        items.length > 0 ? (
          <button className="link" onClick={clearNotifications}>
            {t('clear_all')}
          </button>
        ) : undefined
      }
    >
      {items.length === 0 ? (
        <p className="muted center-text pad">{t('no_notifications')}</p>
      ) : (
        <ul className="notif-list">
          {items.map((n) => (
            <li key={n.id}>
              <strong>{n.title}</strong>
              <span>{n.body}</span>
              <small className="muted">{formatDateTime(n.at)}</small>
            </li>
          ))}
        </ul>
      )}
    </Screen>
  )
}
