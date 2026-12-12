import type { SVGProps } from 'react'

type P = SVGProps<SVGSVGElement> & { size?: number }

function base({ size = 22, ...rest }: P) {
  return {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    ...rest,
  }
}

export const IconBack = (p: P) => <svg {...base(p)}><path d="M15 18l-6-6 6-6" /></svg>
export const IconBell = (p: P) => <svg {...base(p)}><path d="M6 8a6 6 0 1112 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 003.4 0" /></svg>
export const IconUser = (p: P) => <svg {...base(p)}><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0116 0" /></svg>
export const IconHistory = (p: P) => <svg {...base(p)}><path d="M3 12a9 9 0 103-6.7L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l3 2" /></svg>
export const IconSettings = (p: P) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z" />
  </svg>
)
export const IconWifi = (p: P) => <svg {...base(p)}><path d="M5 12.5a10 10 0 0114 0" /><path d="M8.5 16a5 5 0 017 0" /><path d="M2 9a15 15 0 0120 0" /><circle cx="12" cy="19.5" r=".8" fill="currentColor" /></svg>
export const IconCell = (p: P) => <svg {...base(p)}><path d="M4 20v-3M9 20v-7M14 20v-11M19 20V4" /></svg>
export const IconOffline = (p: P) => <svg {...base(p)}><path d="M2 2l20 20" /><path d="M8.5 16a5 5 0 017 0" /><path d="M5 12.5a10 10 0 015.2-2.8M19 12.5a10 10 0 00-2.3-1.7" /><circle cx="12" cy="19.5" r=".8" fill="currentColor" /></svg>
export const IconGps = (p: P) => <svg {...base(p)}><circle cx="12" cy="12" r="3" /><circle cx="12" cy="12" r="8" /><path d="M12 1v3M12 20v3M1 12h3M20 12h3" /></svg>
export const IconServer = (p: P) => <svg {...base(p)}><rect x="3" y="4" width="18" height="7" rx="2" /><rect x="3" y="13" width="18" height="7" rx="2" /><path d="M7 7.5h.01M7 16.5h.01" /></svg>
export const IconPhone = (p: P) => <svg {...base(p)}><path d="M22 16.9v3a2 2 0 01-2.2 2 19.8 19.8 0 01-8.6-3.1 19.5 19.5 0 01-6-6A19.8 19.8 0 012.1 4.2 2 2 0 014.1 2h3a2 2 0 012 1.7c.1.9.4 1.8.7 2.7a2 2 0 01-.5 2.1L8 9.8a16 16 0 006 6l1.3-1.3a2 2 0 012.1-.4c.9.3 1.8.6 2.7.7a2 2 0 011.7 2z" /></svg>
export const IconHospital = (p: P) => <svg {...base(p)}><rect x="3" y="3" width="18" height="18" rx="4" /><path d="M12 8v8M8 12h8" /></svg>
export const IconSearch = (p: P) => <svg {...base(p)}><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></svg>
export const IconClose = (p: P) => <svg {...base(p)}><path d="M18 6L6 18M6 6l12 12" /></svg>
export const IconCheck = (p: P) => <svg {...base(p)}><path d="M20 6L9 17l-5-5" /></svg>
export const IconRecenter = (p: P) => <svg {...base(p)}><path d="M12 2l7 19-7-4-7 4 7-19z" fill="currentColor" stroke="none" /></svg>
export const IconChevron = (p: P) => <svg {...base(p)}><path d="M6 9l6 6 6-6" /></svg>
export const IconPin = (p: P) => <svg {...base(p)}><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0116 0z" /><circle cx="12" cy="10" r="3" /></svg>
export const IconClock = (p: P) => <svg {...base(p)}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
export const IconRoute = (p: P) => <svg {...base(p)}><circle cx="6" cy="19" r="3" /><circle cx="18" cy="5" r="3" /><path d="M9 19h8.5a3.5 3.5 0 000-7h-11a3.5 3.5 0 010-7H15" /></svg>
export const IconBattery = (p: P) => <svg {...base(p)}><rect x="2" y="7" width="17" height="10" rx="2" /><path d="M22 11v2M6 10v4" /></svg>
export const IconLogout = (p: P) => <svg {...base(p)}><path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4" /><path d="M16 17l5-5-5-5M21 12H9" /></svg>
export const IconVolume = (p: P) => <svg {...base(p)}><path d="M11 5L6 9H2v6h4l5 4V5z" /><path d="M15.5 8.5a5 5 0 010 7M19 5a10 10 0 010 14" /></svg>
export const IconAlert = (p: P) => <svg {...base(p)}><path d="M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z" /><path d="M12 9v4M12 17h.01" /></svg>
export const IconSync = (p: P) => <svg {...base(p)}><path d="M21 12a9 9 0 01-15.5 6.2L3 16M3 12a9 9 0 0115.5-6.2L21 8" /><path d="M21 3v5h-5M3 21v-5h5" /></svg>

/** Traffic light, used for signal markers and lists. */
export const IconSignal = (p: P) => (
  <svg {...base(p)}>
    <rect x="7" y="2" width="10" height="20" rx="3" />
    <circle cx="12" cy="7" r="1.6" />
    <circle cx="12" cy="12" r="1.6" />
    <circle cx="12" cy="17" r="1.6" />
  </svg>
)

/** ALIVE mark: a heart with a heartbeat line through it. */
export function AliveMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <radialGradient id="am-g" cx="35%" cy="30%" r="80%">
          <stop offset="0" stopColor="#E04A63" />
          <stop offset=".55" stopColor="#B3203E" />
          <stop offset="1" stopColor="#641B32" />
        </radialGradient>
      </defs>
      <path d="M16 28C6 21 2 15.5 2 10.5 2 6.4 5.2 3.5 9 3.5c2.8 0 5 1.5 7 4 2-2.5 4.2-4 7-4 3.8 0 7 2.9 7 7 0 5-4 10.5-14 17.5z" fill="url(#am-g)" />
      <path d="M4 15h6l2-4 3 8 2.5-6 1.5 2h9" fill="none" stroke="#FFF9F0" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
