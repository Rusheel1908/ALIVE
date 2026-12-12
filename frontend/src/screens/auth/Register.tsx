import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { loadHospitals, useHospitals } from '../../data/hospitals'
import { errorKey, useT } from '../../i18n'
import { AuthError, authService, isValidMobile, isValidPin } from '../../services/auth'
import { nav } from '../../state/nav'
import { IconCheck, IconSearch } from '../../components/Icons'
import { Button, Field, PinInput, Screen, TextInput } from '../../components/ui'
import { OtpStep } from './OtpStep'

type Errors = Partial<Record<'fullName' | 'mobile' | 'hospital' | 'employeeId' | 'pin' | 'pin2' | 'form', string>>

export function Register() {
  const t = useT()
  const [form, setForm] = useState({ fullName: '', mobile: '', hospitalId: '', employeeId: '', pin: '', pin2: '' })
  const [query, setQuery] = useState('')
  const [errors, setErrors] = useState<Errors>({})
  const [step, setStep] = useState<'form' | 'otp'>('form')

  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }))
  const allHospitals = useHospitals()
  // Try again here in case the server could not be reached when the app opened.
  useEffect(() => void loadHospitals(), [])
  const hospitals = useMemo(() => {
    const q = query.trim().toLowerCase()
    return allHospitals.filter((h) => !q || h.name.toLowerCase().includes(q) || h.area.toLowerCase().includes(q))
  }, [query, allHospitals])

  const validate = (): boolean => {
    const e: Errors = {}
    if (!form.fullName.trim()) e.fullName = t('err_required')
    if (!isValidMobile(form.mobile)) e.mobile = t('err_invalid_mobile')
    if (!form.hospitalId) e.hospital = t('err_required')
    if (!form.employeeId.trim()) e.employeeId = t('err_required')
    if (!isValidPin(form.pin)) e.pin = t('err_invalid_pin')
    if (form.pin2 !== form.pin) e.pin2 = t('err_pin_mismatch')
    setErrors(e)
    return Object.keys(e).length === 0
  }

  const next = (ev: FormEvent) => {
    ev.preventDefault()
    if (validate()) setStep('otp')
  }

  const finish = async (requestId: string) => {
    try {
      const driver = await authService.register(
        { fullName: form.fullName, mobile: form.mobile, hospitalId: form.hospitalId, employeeId: form.employeeId, pin: form.pin },
        requestId,
      )
      nav.reset({ name: 'login' })
      nav.push({ name: 'pending', driverId: driver.driverId })
    } catch (e) {
      const code = e instanceof AuthError ? e.code : null
      setStep('form')
      if (code === 'duplicate_employee') setErrors({ employeeId: t('err_duplicate_employee') })
      else if (code === 'duplicate_mobile') setErrors({ mobile: t('err_duplicate_mobile') })
      else setErrors({ form: t(errorKey(e)) })
    }
  }

  if (step === 'otp') {
    return (
      <Screen title={t('otp_title')} onBack={() => setStep('form')}>
        <OtpStep mobile={form.mobile} purpose="register" onVerified={finish} />
      </Screen>
    )
  }

  return (
    <Screen title={t('register_title')}>
      <form className="stack" onSubmit={next} noValidate>
        {errors.form && <p className="field-msg error" role="alert">{errors.form}</p>}
        <Field label={t('full_name')} error={errors.fullName}>
          <TextInput value={form.fullName} onChange={(e) => set('fullName')(e.target.value)} autoComplete="name" />
        </Field>
        <Field label={t('mobile')} error={errors.mobile} hint={t('mobile_hint')}>
          <div className="input-prefix">
            <span>+91</span>
            <TextInput inputMode="numeric" autoComplete="tel-national" maxLength={10} value={form.mobile} onChange={(e) => set('mobile')(e.target.value.replace(/\D/g, ''))} />
          </div>
        </Field>
        <Field label={t('hospital')} error={errors.hospital}>
          <div className="search-input">
            <IconSearch size={18} />
            <TextInput placeholder={t('hospital_search')} value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
        </Field>
        <ul className="pick-list" role="listbox" aria-label={t('hospital')}>
          {hospitals.map((h) => (
            <li key={h.id}>
              <button type="button" role="option" aria-selected={form.hospitalId === h.id} className={form.hospitalId === h.id ? 'selected' : ''} onClick={() => set('hospitalId')(h.id)}>
                <span>
                  <strong>{h.name}</strong>
                  <small>{h.area}</small>
                </span>
                {form.hospitalId === h.id && <IconCheck size={18} />}
              </button>
            </li>
          ))}
          {hospitals.length === 0 && <li className="muted pad">{t('no_results')}</li>}
        </ul>
        <Field label={t('employee_id')} error={errors.employeeId}>
          <TextInput value={form.employeeId} onChange={(e) => set('employeeId')(e.target.value)} autoCapitalize="characters" />
        </Field>
        <Field label={t('create_pin')} error={errors.pin} hint={t('pin_hint')}>
          <PinInput value={form.pin} onChange={set('pin')} autoComplete="new-password" />
        </Field>
        <Field label={t('confirm_pin')} error={errors.pin2}>
          <PinInput value={form.pin2} onChange={set('pin2')} autoComplete="new-password" />
        </Field>
        <Button type="submit" block>
          {t('continue')}
        </Button>
        <button type="button" className="link center" onClick={() => nav.reset({ name: 'login' })}>
          {t('have_account')}
        </button>
      </form>
    </Screen>
  )
}
