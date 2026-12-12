import { useEffect, type ButtonHTMLAttributes, type HTMLAttributes, type InputHTMLAttributes, type ReactNode, type Ref } from 'react'
import { useT } from '../i18n'
import { nav } from '../state/nav'
import { IconBack } from './Icons'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'emergency'

export function Button({
  variant = 'primary',
  block,
  loading,
  className = '',
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; block?: boolean; loading?: boolean }) {
  return (
    <button
      className={`btn btn-${variant} ${block ? 'btn-block' : ''} ${className}`}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <span className="spinner" aria-hidden="true" /> : null}
      <span className="btn-label">{children}</span>
    </button>
  )
}

export function IconButton({ label, children, badge, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; badge?: number }) {
  return (
    <button className={`icon-btn ${className}`} aria-label={label} title={label} {...rest}>
      {children}
      {badge ? <span className="badge">{badge > 9 ? '9+' : badge}</span> : null}
    </button>
  )
}

export function Screen({
  title,
  back = true,
  onBack,
  right,
  children,
  footer,
  className = '',
}: {
  title?: ReactNode
  back?: boolean
  onBack?: () => void
  right?: ReactNode
  children: ReactNode
  footer?: ReactNode
  className?: string
}) {
  const t = useT()
  return (
    <div className={`screen ${className}`}>
      {title !== undefined && (
        <header className="screen-header">
          {back ? (
            <IconButton label={t('back')} onClick={onBack ?? nav.back}>
              <IconBack />
            </IconButton>
          ) : (
            <span className="icon-btn-spacer" />
          )}
          <h1>{title}</h1>
          <div className="screen-header-right">{right ?? <span className="icon-btn-spacer" />}</div>
        </header>
      )}
      <main className="screen-body">{children}</main>
      {footer && <footer className="screen-footer">{footer}</footer>}
    </div>
  )
}

export function Card({ children, className = '', ...rest }: { children: ReactNode; className?: string } & HTMLAttributes<HTMLElement>) {
  return (
    <section className={`card ${className}`} {...rest}>
      {children}
    </section>
  )
}

export function Field({ label, error, hint, children }: { label: string; error?: string | null; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className={`field ${error ? 'field-error' : ''}`}>
      <span className="field-label">{label}</span>
      {children}
      {error ? <span className="field-msg error" role="alert">{error}</span> : hint ? <span className="field-msg">{hint}</span> : null}
    </label>
  )
}

export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input className="input" {...props} />
}

export function PinInput({ value, onChange, ref, ...rest }: { value: string; onChange: (v: string) => void; ref?: Ref<HTMLInputElement> } & Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'>) {
  return (
    <input
      ref={ref}
      className="input input-pin"
      type="password"
      inputMode="numeric"
      autoComplete="off"
      maxLength={4}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 4))}
      {...rest}
    />
  )
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} className={`toggle ${checked ? 'on' : ''}`} disabled={disabled} onClick={() => onChange(!checked)}>
      <span className="toggle-knob" />
    </button>
  )
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className={value === o.value ? 'active' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export type Tone = 'neutral' | 'ok' | 'warn' | 'danger' | 'info' | 'verified'

export function Chip({ tone = 'neutral', icon, children, title }: { tone?: Tone; icon?: ReactNode; children: ReactNode; title?: string }) {
  return (
    <span className={`chip chip-${tone}`} title={title}>
      {icon}
      <span>{children}</span>
    </span>
  )
}

export function Banner({ tone = 'warn', icon, children, action }: { tone?: Tone; icon?: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <div className={`banner banner-${tone}`} role="status">
      {icon && <span className="banner-icon">{icon}</span>}
      <div className="banner-text">{children}</div>
      {action}
    </div>
  )
}

/** Marks anything that is a development stand-in rather than a production service. */
export function DevNote({ children }: { children: ReactNode }) {
  const t = useT()
  return (
    <div className="dev-note" role="note">
      <strong>{t('dev_label')}</strong> {children}
    </div>
  )
}

export function Dialog({
  open,
  title,
  children,
  actions,
  onClose,
}: {
  open: boolean
  title: string
  children?: ReactNode
  actions: ReactNode
  onClose: () => void
}) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])
  if (!open) return null
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        {children && <div className="dialog-body">{children}</div>}
        <div className="dialog-actions">{actions}</div>
      </div>
    </div>
  )
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="spinner-row" role="status">
      <span className="spinner" aria-hidden="true" />
      {label && <span>{label}</span>}
    </div>
  )
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="stat">
      <span className="stat-value">{value}</span>
      <span className="stat-label">{label}</span>
      {sub && <span className="stat-sub">{sub}</span>}
    </div>
  )
}
