import { useEffect, useState } from 'react'
import { hospitalName } from '../../data/hospitals'
import { useT } from '../../i18n'
import { authService } from '../../services/auth'
import { authStore, setDriver, signOut } from '../../state/auth'
import { nav } from '../../state/nav'
import type { Driver } from '../../types'
import { AliveMark, IconCheck, IconClock } from '../../components/Icons'
import { Button, Card, DevNote, Spinner } from '../../components/ui'

/** Shown after registration, and to a signed-in driver who is not approved yet. */
export function Pending({ driverId }: { driverId: string }) {
  const t = useT()
  const [driver, setLocal] = useState<Driver | null>(null)

  useEffect(() => {
    let alive = true
    const check = async () => {
      const d = await authService.checkApproval(driverId).catch(() => null)
      if (!alive || !d) return
      setLocal(d)
      if (authStore.get().driver?.driverId === driverId) setDriver(d)
    }
    void check()
    const id = setInterval(check, 2_000)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [driverId])

  const signedIn = authStore.get().driver?.driverId === driverId
  const approved = driver?.approval === 'approved'
  const rejected = driver?.approval === 'rejected'

  return (
    <div className="screen auth-screen">
      <div className="auth-hero small">
        <AliveMark size={44} />
        <h1 className="wordmark">ALIVE</h1>
      </div>
      <Card className="auth-card center-text">
        <div className={`status-orb ${approved ? 'ok' : rejected ? 'bad' : ''}`}>{approved ? <IconCheck size={34} /> : <IconClock size={34} />}</div>
        <h2>{approved ? t('approved_title') : rejected ? t('rejected_title') : t('pending_title')}</h2>
        <p className="muted">
          {approved ? t('approved_body') : rejected ? t('rejected_body') : t('pending_body', { hospital: driver ? hospitalName(driver.hospitalId) : '…' })}
        </p>
        {!approved && !rejected && <Spinner label={t('pending_checking')} />}
        {!approved && authService.mode === 'development' && <DevNote>{t('pending_dev')}</DevNote>}
        {approved && (
          <Button block onClick={() => nav.reset(signedIn ? { name: 'dashboard' } : { name: 'login' })}>
            {signedIn ? t('continue') : t('go_login')}
          </Button>
        )}
        {!approved && signedIn && (
          <Button block variant="ghost" onClick={() => void signOut().then(() => nav.reset({ name: 'login' }))}>
            {t('logout')}
          </Button>
        )}
        {!approved && !signedIn && (
          <Button block variant="ghost" onClick={() => nav.reset({ name: 'login' })}>
            {t('go_login')}
          </Button>
        )}
      </Card>
    </div>
  )
}
