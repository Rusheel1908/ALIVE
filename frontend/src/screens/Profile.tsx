import { useState } from 'react'
import { hospitalName } from '../data/hospitals'
import { errorKey, useT, type Key } from '../i18n'
import { authService, isValidMobile } from '../services/auth'
import { setDriver, useAuth } from '../state/auth'
import { Button, Card, Chip, Field, Screen, TextInput } from '../components/ui'
import { OtpStep } from './auth/OtpStep'

export function Profile() {
  const t = useT()
  const { driver } = useAuth()
  const [editName, setEditName] = useState(false)
  const [name, setName] = useState(driver?.fullName ?? '')
  const [mobileStep, setMobileStep] = useState<'idle' | 'enter' | 'otp'>('idle')
  const [newMobile, setNewMobile] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  if (!driver) return null

  const saveName = async () => {
    try {
      setDriver(await authService.updateName(driver.driverId, name))
      setEditName(false)
      setSaved(t('saved'))
    } catch (e) {
      setError(t(errorKey(e)))
    }
  }

  const approvalTone = driver.approval === 'approved' ? 'ok' : driver.approval === 'pending' ? 'warn' : 'danger'

  return (
    <Screen title={t('profile_title')}>
      <Card className="profile-head">
        <div className="avatar">{driver.fullName.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase()}</div>
        <div>
          <h2>{driver.fullName}</h2>
          <Chip tone={approvalTone}>{t(`approval_${driver.approval}` as Key)}</Chip>
        </div>
      </Card>

      {saved && <p className="field-msg ok">{saved}</p>}

      <Card>
        <dl className="detail-list">
          <div>
            <dt>{t('full_name')}</dt>
            <dd>
              {editName ? (
                <span className="inline-edit">
                  <TextInput value={name} onChange={(e) => setName(e.target.value)} autoFocus />
                  <Button onClick={saveName}>{t('save')}</Button>
                </span>
              ) : (
                <>
                  {driver.fullName}{' '}
                  <button className="link" onClick={() => { setName(driver.fullName); setEditName(true) }}>{t('edit')}</button>
                </>
              )}
            </dd>
          </div>
          <div>
            <dt>{t('employee_id')}</dt>
            <dd className="mono">{driver.employeeId}</dd>
          </div>
          <div>
            <dt>{t('mobile')}</dt>
            <dd>
              +91 {driver.mobile}{' '}
              {mobileStep === 'idle' && (
                <button className="link" onClick={() => { setError(null); setMobileStep('enter') }}>{t('change')}</button>
              )}
            </dd>
          </div>
          <div>
            <dt>{t('hospital')}</dt>
            <dd>
              {hospitalName(driver.hospitalId)}
              <small className="muted block">{t('hospital_locked')}</small>
            </dd>
          </div>
          <div>
            <dt>{t('approval_status')}</dt>
            <dd>{t(`approval_${driver.approval}` as Key)}</dd>
          </div>
        </dl>
      </Card>

      {mobileStep === 'enter' && (
        <Card className="stack">
          <h2>{t('change_mobile')}</h2>
          <Field label={t('new_mobile')} error={error}>
            <div className="input-prefix">
              <span>+91</span>
              <TextInput inputMode="numeric" maxLength={10} value={newMobile} onChange={(e) => setNewMobile(e.target.value.replace(/\D/g, ''))} />
            </div>
          </Field>
          <div className="row">
            <Button variant="ghost" onClick={() => setMobileStep('idle')}>{t('cancel')}</Button>
            <Button onClick={() => (isValidMobile(newMobile) ? setMobileStep('otp') : setError(t('err_invalid_mobile')))}>{t('continue')}</Button>
          </div>
        </Card>
      )}
      {mobileStep === 'otp' && (
        <Card className="stack">
          <h2>{t('change_mobile')}</h2>
          <OtpStep
            mobile={newMobile}
            purpose="change_mobile"
            onVerified={async (requestId) => {
              setDriver(await authService.changeMobile(driver.driverId, newMobile, requestId))
              setMobileStep('idle')
              setNewMobile('')
              setSaved(t('saved'))
            }}
          />
        </Card>
      )}
    </Screen>
  )
}
