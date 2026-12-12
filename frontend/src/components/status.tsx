import { useT } from '../i18n'
import { useCoordination } from '../services/coordination'
import { useLocation } from '../services/location'
import { useNetwork } from '../services/network'
import type { Signal } from '../types'
import { IconCell, IconCheck, IconGps, IconOffline, IconServer, IconWifi } from './Icons'
import { Chip, type Tone } from './ui'

export function NetworkChip() {
  const t = useT()
  const { online, link } = useNetwork()
  if (!online) return <Chip tone="danger" icon={<IconOffline size={16} />} title={t('sms_unavailable')}>{t('net_offline')}</Chip>
  if (link === 'wifi') return <Chip tone="ok" icon={<IconWifi size={16} />}>{t('net_wifi')}</Chip>
  if (link === 'cellular') return <Chip tone="ok" icon={<IconCell size={16} />}>{t('net_mobile')}</Chip>
  return <Chip tone="ok" icon={<IconCell size={16} />}>{t('net_online')}</Chip>
}

export function ServerChip() {
  const t = useT()
  const { connection, pending } = useCoordination()
  const label = connection === 'connected' ? t('server_connected') : connection === 'connecting' ? t('server_connecting') : t('server_disconnected')
  const tone: Tone = connection === 'connected' ? 'ok' : 'warn'
  return (
    <Chip tone={tone} icon={<IconServer size={16} />}>
      {label}
      {pending > 0 ? ` · ${t('pending_sync', { n: pending })}` : ''}
    </Chip>
  )
}

export function GpsChip() {
  const t = useT()
  const { status, fix } = useLocation()
  const map: Record<typeof status, [string, Tone]> = {
    ok: [t('gps_ok', { acc: Math.round(fix?.accuracy ?? 0) }), 'ok'],
    waiting: [t('gps_waiting'), 'info'],
    lost: [t('gps_lost'), 'danger'],
    denied: [t('gps_denied'), 'danger'],
    off: [t('gps_off'), 'neutral'],
    unsupported: [t('gps_unsupported'), 'danger'],
  }
  const [label, tone] = map[status]
  return <Chip tone={tone} icon={<IconGps size={16} />}>{label}</Chip>
}

/** The coordination state of one signal. Green is used only for a verified green signal. */
export function SignalBadge({ signal }: { signal: Signal }) {
  const t = useT()
  const { state, verified, source } = signal
  if (state === 'green_confirmed')
    return verified ? (
      <Chip tone="verified" icon={<IconCheck size={14} />}>{t('sig_green_confirmed')}</Chip>
    ) : (
      <Chip tone="warn">{t('sig_green_unverified')}</Chip>
    )
  if (state === 'passed') return <Chip tone="neutral">{verified ? t('sig_passed_verified') : source === 'gps' ? t('sig_passed_gps') : t('sig_passed')}</Chip>
  if (state === 'turning_green') return <Chip tone="warn">{t('sig_turning')}</Chip>
  if (state === 'priority_requested') return <Chip tone="warn">{t('sig_requested')}</Chip>
  return <Chip tone="neutral">{t('sig_waiting')}</Chip>
}
