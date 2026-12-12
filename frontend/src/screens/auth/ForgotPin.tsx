import { useState, type FormEvent } from 'react'
import { errorKey, useT } from '../../i18n'
import { AuthError, authService, isValidMobile, isValidPin } from '../../services/auth'
import { nav } from '../../state/nav'
import { IconCheck } from '../../components/Icons'
import { Button, Field, PinInput, Screen, TextInput } from '../../components/ui'
import { OtpStep } from './OtpStep'

export function ForgotPin() {
  const t = useT()
  const [step, setStep] = useState<'details' | 'otp' | 'pin' | 'done'>('details')
  const [employeeId, setEmployeeId] = useState('')
  const [mobile, setMobile] = useState('')
  const [requestId, setRequestId] = useState('')
  const [pin, setPin] = useState('')
  const [pin2, setPin2] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const next = (e: FormEvent) => {
    e.preventDefault()
    if (!employeeId.trim()) return setError(t('err_missing_fields'))
    if (!isValidMobile(mobile)) return setError(t('err_invalid_mobile'))
    setError(null)
    setStep('otp')
  }

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!isValidPin(pin)) return setError(t('err_invalid_pin'))
    if (pin !== pin2) return setError(t('err_pin_mismatch'))
    setBusy(true)
    try {
      await authService.resetPin(employeeId, mobile, requestId, pin)
      setStep('done')
    } catch (err) {
      setError(t(errorKey(err)))
      if (err instanceof AuthError && err.code === 'not_found') setStep('details')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Screen title={t('forgot_title')} onBack={step === 'otp' ? () => setStep('details') : undefined}>
      {step === 'details' && (
        <form className="stack" onSubmit={next} noValidate>
          <p className="muted">{t('forgot_body')}</p>
          <Field label={t('employee_id')}>
            <TextInput value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} autoCapitalize="characters" />
          </Field>
          <Field label={t('mobile')} error={error}>
            <div className="input-prefix">
              <span>+91</span>
              <TextInput inputMode="numeric" maxLength={10} value={mobile} onChange={(e) => setMobile(e.target.value.replace(/\D/g, ''))} />
            </div>
          </Field>
          <Button type="submit" block>{t('continue')}</Button>
        </form>
      )}
      {step === 'otp' && (
        <OtpStep
          mobile={mobile}
          purpose="reset_pin"
          onVerified={(id) => {
            setRequestId(id)
            setError(null)
            setStep('pin')
          }}
        />
      )}
      {step === 'pin' && (
        <form className="stack" onSubmit={save} noValidate>
          <Field label={t('new_pin')} hint={t('pin_hint')}>
            <PinInput value={pin} onChange={setPin} autoComplete="new-password" autoFocus />
          </Field>
          <Field label={t('confirm_pin')} error={error}>
            <PinInput value={pin2} onChange={setPin2} autoComplete="new-password" />
          </Field>
          <Button type="submit" block loading={busy}>{t('save_pin')}</Button>
        </form>
      )}
      {step === 'done' && (
        <div className="stack center-text">
          <div className="status-orb ok"><IconCheck size={34} /></div>
          <h2>{t('pin_reset_done')}</h2>
          <Button block onClick={() => nav.reset({ name: 'login' })}>{t('go_login')}</Button>
        </div>
      )}
    </Screen>
  )
}
