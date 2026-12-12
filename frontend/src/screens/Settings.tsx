import { useState } from 'react'
import { config } from '../config'
import { useT } from '../i18n'
import { authService } from '../services/auth'
import { useCoordination } from '../services/coordination'
import { testVoice } from '../services/voice'
import { signOut } from '../state/auth'
import { nav } from '../state/nav'
import { updateSettings, useSettings, type ThemeChoice } from '../state/settings'
import { tripInProgress } from '../state/trip'
import { IconLogout, IconVolume } from '../components/Icons'
import { Button, Card, Chip, Dialog, Field, Screen, Segmented, TextInput, Toggle } from '../components/ui'

export function Settings() {
  const t = useT()
  const s = useSettings()
  const { connection } = useCoordination()
  const [confirmLogout, setConfirmLogout] = useState(false)
  const [logoutBlocked, setLogoutBlocked] = useState(false)
  const [privacyOpen, setPrivacyOpen] = useState(false)
  const [notifBlocked, setNotifBlocked] = useState(false)

  const setNotifications = async (on: boolean) => {
    if (on && 'Notification' in window && Notification.permission !== 'granted') {
      const res = await Notification.requestPermission()
      if (res !== 'granted') {
        setNotifBlocked(true)
        return
      }
    }
    updateSettings({ notifications: on })
  }

  return (
    <Screen title={t('settings_title')}>
      <Card className="settings-group">
        <div className="setting">
          <span>{t('language')}</span>
          <Segmented
            label={t('language')}
            value={s.language}
            onChange={(language) => updateSettings({ language })}
            options={[
              { value: 'en', label: 'English' },
              { value: 'kn', label: 'ಕನ್ನಡ' },
            ]}
          />
        </div>
        <div className="setting">
          <span>{t('appearance')}</span>
          <Segmented<ThemeChoice>
            label={t('appearance')}
            value={s.theme}
            onChange={(theme) => updateSettings({ theme })}
            options={[
              { value: 'light', label: t('theme_light') },
              { value: 'dark', label: t('theme_dark') },
              { value: 'system', label: t('theme_system') },
            ]}
          />
        </div>
      </Card>

      <Card className="settings-group">
        <div className="setting row-between">
          <span>{t('voice_alerts')}</span>
          <Toggle checked={s.voice} onChange={(voice) => updateSettings({ voice })} label={t('voice_alerts')} />
        </div>
        {s.voice && (
          <Button variant="ghost" onClick={() => testVoice(t('voice_test_text'))}>
            <IconVolume size={18} /> {t('test_voice')}
          </Button>
        )}
        <div className="setting row-between">
          <span>{t('notif_setting')}</span>
          <Toggle checked={s.notifications} onChange={setNotifications} label={t('notif_setting')} />
        </div>
        {notifBlocked && <p className="field-msg error">{t('notif_blocked')}</p>}
      </Card>

      <Card className="settings-group">
        <Field label={t('control_number')} hint={t('control_number_hint')}>
          <TextInput type="tel" inputMode="tel" value={s.controlRoomNumber} onChange={(e) => updateSettings({ controlRoomNumber: e.target.value.replace(/[^\d+\- ]/g, '') })} />
        </Field>
      </Card>

      <Card className="settings-group">
        <button className="setting-link" onClick={() => setPrivacyOpen((o) => !o)} aria-expanded={privacyOpen}>
          {t('privacy')}
        </button>
        {privacyOpen && <p className="muted small prewrap">{t('privacy_body')}</p>}
      </Card>

      <Card className="settings-group">
        <h2 className="section-title">{t('app_info')}</h2>
        <dl className="detail-list compact">
          <div>
            <dt>{t('version')}</dt>
            <dd>{config.appVersion}</dd>
          </div>
          <div>
            <dt>{t('svc_backend')}</dt>
            <dd>
              {config.backendUrl}{' '}
              <Chip tone={connection === 'connected' ? 'ok' : 'warn'}>{connection === 'connected' ? t('server_connected') : t('server_disconnected')}</Chip>
            </dd>
          </div>
          <div>
            <dt>{t('svc_auth')}</dt>
            <dd>{authService.mode === 'development' ? t('svc_auth_dev') : t('svc_auth_server')}</dd>
          </div>
          <div>
            <dt>{t('svc_map')}</dt>
            <dd>{t('svc_map_value')}</dd>
          </div>
        </dl>
      </Card>

      <Button variant="danger" block onClick={() => (tripInProgress() ? setLogoutBlocked(true) : setConfirmLogout(true))}>
        <IconLogout size={18} /> {t('logout')}
      </Button>

      <Dialog
        open={confirmLogout}
        title={t('logout_confirm_title')}
        onClose={() => setConfirmLogout(false)}
        actions={
          <>
            <Button variant="ghost" onClick={() => setConfirmLogout(false)}>{t('cancel')}</Button>
            <Button
              variant="danger"
              onClick={async () => {
                setConfirmLogout(false)
                if (await signOut()) nav.reset({ name: 'login' })
              }}
            >
              {t('logout')}
            </Button>
          </>
        }
      >
        {t('logout_confirm_body')}
      </Dialog>
      <Dialog open={logoutBlocked} title={t('logout')} onClose={() => setLogoutBlocked(false)} actions={<Button onClick={() => setLogoutBlocked(false)}>{t('ok')}</Button>}>
        {t('logout_blocked')}
      </Dialog>
    </Screen>
  )
}
