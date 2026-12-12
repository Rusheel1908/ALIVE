import { useRef, useState, type FormEvent } from 'react'
import { errorKey, useT } from '../../i18n'
import { isValidPin } from '../../services/auth'
import { signIn } from '../../state/auth'
import { nav } from '../../state/nav'
import { AliveMark } from '../../components/Icons'
import { Button, Field, PinInput, TextInput } from '../../components/ui'

export function Login() {
  const t = useT()
  const [employeeId, setEmployeeId] = useState('')
  const [pin, setPin] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const pinRef = useRef<HTMLInputElement>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!employeeId.trim() || !isValidPin(pin)) return setError(t('err_missing_fields'))
    setBusy(true)
    setError(null)
    try {
      const driver = await signIn(employeeId, pin)
      nav.reset(driver.approval === 'approved' ? { name: 'dashboard' } : { name: 'pending', driverId: driver.driverId })
    } catch (err) {
      // Same message for an unknown ID and a wrong PIN; keep the ID so only the PIN needs retyping.
      setError(t(errorKey(err)))
      setPin('')
      pinRef.current?.focus()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="screen auth-screen">
      <div className="auth-hero">
        <AliveMark size={56} />
        <h1 className="wordmark">ALIVE</h1>
        <p className="tagline">EVERY SECOND COUNTS.</p>
      </div>
      <form className="auth-card card" onSubmit={submit} noValidate>
        <h2>{t('login_title')}</h2>
        <p className="muted">{t('login_subtitle')}</p>
        <Field label={t('employee_id')}>
          <TextInput value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} autoComplete="username" autoCapitalize="characters" />
        </Field>
        <Field label={t('pin')} error={error}>
          <PinInput ref={pinRef} value={pin} onChange={setPin} autoComplete="current-password" />
        </Field>
        <Button type="submit" block loading={busy}>
          {t('login_button')}
        </Button>
        <div className="auth-links">
          <button type="button" className="link" onClick={() => nav.push({ name: 'forgotPin' })}>
            {t('forgot_pin')}
          </button>
          <button type="button" className="link" onClick={() => nav.push({ name: 'register' })}>
            {t('register_link')}
          </button>
        </div>
      </form>
    </div>
  )
}
