import { useState } from 'react'
import { useT } from '../i18n'
import { requestOnce } from '../services/location'
import { IconBell, IconGps, IconRoute } from '../components/Icons'
import { Button, Card, Chip } from '../components/ui'

type PermState = 'unknown' | 'granted' | 'denied'

/** First-run setup: explains and requests location and notification access. */
export function Permissions({ onDone }: { onDone: () => void }) {
  const t = useT()
  const [location, setLocation] = useState<PermState>('unknown')
  const [notif, setNotif] = useState<PermState>(
    !('Notification' in window) ? 'denied' : Notification.permission === 'granted' ? 'granted' : Notification.permission === 'denied' ? 'denied' : 'unknown',
  )

  const askLocation = async () => setLocation((await requestOnce()) ? 'granted' : 'denied')
  const askNotif = async () => {
    if (!('Notification' in window)) return setNotif('denied')
    setNotif((await Notification.requestPermission()) === 'granted' ? 'granted' : 'denied')
  }

  const status = (s: PermState) =>
    s === 'granted' ? <Chip tone="ok">{t('allowed')}</Chip> : s === 'denied' ? <Chip tone="danger">{t('blocked')}</Chip> : null

  return (
    <div className="screen">
      <main className="screen-body stack">
        <h1 className="page-title">{t('perm_title')}</h1>
        <p className="muted">{t('perm_intro')}</p>

        <Card className="perm-card">
          <div className="perm-head">
            <IconGps />
            <h2>{t('perm_location')}</h2>
            {status(location)}
          </div>
          <p>{t('perm_location_body')}</p>
          {location !== 'granted' && <Button onClick={askLocation}>{t('allow')}</Button>}
        </Card>

        <Card className="perm-card">
          <div className="perm-head">
            <IconRoute />
            <h2>{t('perm_background')}</h2>
          </div>
          <p>{t('perm_background_body')}</p>
        </Card>

        <Card className="perm-card">
          <div className="perm-head">
            <IconBell />
            <h2>{t('perm_notifications')}</h2>
            {status(notif)}
          </div>
          <p>{t('perm_notifications_body')}</p>
          {notif === 'unknown' && <Button variant="secondary" onClick={askNotif}>{t('allow')}</Button>}
        </Card>
      </main>
      <footer className="screen-footer">
        <Button block onClick={onDone}>
          {t('perm_continue')}
        </Button>
      </footer>
    </div>
  )
}
