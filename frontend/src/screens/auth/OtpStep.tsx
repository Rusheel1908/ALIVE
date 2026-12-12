import { useEffect, useState } from 'react'
import { errorKey, useT } from '../../i18n'
import { authService, type OtpPurpose, type OtpRequest } from '../../services/auth'
import { Button, DevNote, Field, TextInput } from '../../components/ui'

/** Sends a one-time code to a mobile number and verifies it. */
export function OtpStep({ mobile, purpose, onVerified }: { mobile: string; purpose: OtpPurpose; onVerified: (requestId: string) => Promise<void> | void }) {
  const t = useT()
  const [req, setReq] = useState<OtpRequest | null>(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(Date.now())

  const send = async () => {
    setError(null)
    try {
      setReq(await authService.requestOtp(mobile, purpose))
      setCode('')
    } catch (e) {
      setError(t(errorKey(e)))
    }
  }

  useEffect(() => {
    void send()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mobile, purpose])

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  const verify = async () => {
    if (!req) return
    setBusy(true)
    setError(null)
    try {
      await authService.verifyOtp(req.requestId, code)
      await onVerified(req.requestId)
    } catch (e) {
      setError(t(errorKey(e)))
    } finally {
      setBusy(false)
    }
  }

  const resendIn = req ? Math.max(0, Math.ceil((req.expiresAt - 4 * 60_000 - now) / 1000)) : 0

  return (
    <div className="stack">
      <p className="muted">{t('otp_sent', { mobile: `+91 ${mobile.slice(0, 5)} ${mobile.slice(5)}` })}</p>
      {req?.devCode && <DevNote>{t('otp_dev', { code: req.devCode })}</DevNote>}
      <Field label={t('otp_code')} error={error}>
        <TextInput
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
          className="input input-otp"
          autoFocus
        />
      </Field>
      <Button block onClick={verify} disabled={code.length !== 6} loading={busy}>
        {t('verify')}
      </Button>
      <Button block variant="ghost" onClick={send} disabled={resendIn > 0}>
        {resendIn > 0 ? t('resend_in', { s: resendIn }) : t('resend')}
      </Button>
    </div>
  )
}
