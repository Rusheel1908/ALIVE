import { useT } from '../i18n'

// One ECG beat is 200 units wide; the heart pulses once per beat (1.1 s), so the
// spike crosses the centre of the screen as the heart expands.
const BEAT = 'h46 l8 -10 l6 10 h10 l6 18 l10 -96 l10 104 l7 -26 h12 l9 -14 l9 14 h57'
const ECG_PATH = `M0 120 ${Array.from({ length: 3 }, () => BEAT).join(' ')}`

export function Splash() {
  const t = useT()
  return (
    <div className="splash" role="img" aria-label="ALIVE">
      <div className="splash-glow" />
      <div className="splash-stage">
        <svg className="splash-heart" viewBox="0 0 200 180" aria-hidden="true">
          <defs>
            <radialGradient id="h-body" cx="38%" cy="32%" r="78%">
              <stop offset="0" stopColor="#FF6B81" />
              <stop offset=".35" stopColor="#E3243F" />
              <stop offset=".75" stopColor="#9E1530" />
              <stop offset="1" stopColor="#5A0F22" />
            </radialGradient>
            <radialGradient id="h-shine" cx="50%" cy="50%" r="50%">
              <stop offset="0" stopColor="#FFFFFF" stopOpacity=".9" />
              <stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="h-rim" x1="0" y1="1" x2="0" y2="0">
              <stop offset="0" stopColor="#FFB3A8" stopOpacity=".55" />
              <stop offset=".35" stopColor="#FFB3A8" stopOpacity="0" />
            </linearGradient>
            <filter id="h-shadow" x="-30%" y="-30%" width="160%" height="170%">
              <feDropShadow dx="0" dy="14" stdDeviation="12" floodColor="#1A0008" floodOpacity=".55" />
            </filter>
          </defs>
          <g filter="url(#h-shadow)">
            <path d="M100 168C38 124 8 90 8 56 8 28 30 8 56 8c19 0 33 10 44 26C111 18 125 8 144 8c26 0 48 20 48 48 0 34-30 68-92 112z" fill="url(#h-body)" />
            <path d="M100 168C38 124 8 90 8 56 8 28 30 8 56 8c19 0 33 10 44 26C111 18 125 8 144 8c26 0 48 20 48 48 0 34-30 68-92 112z" fill="url(#h-rim)" />
            <ellipse cx="58" cy="44" rx="30" ry="18" fill="url(#h-shine)" transform="rotate(-28 58 44)" />
            <ellipse cx="150" cy="40" rx="9" ry="6" fill="url(#h-shine)" opacity=".6" />
          </g>
        </svg>

        <svg className="splash-ecg" viewBox="0 0 600 240" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="ecg-g" x1="0" x2="1">
              <stop offset="0" stopColor="#FFF9F0" stopOpacity="0" />
              <stop offset=".25" stopColor="#D8B98A" />
              <stop offset=".6" stopColor="#FFF9F0" />
              <stop offset="1" stopColor="#FFF9F0" />
            </linearGradient>
            <filter id="ecg-glow" x="-10%" y="-50%" width="120%" height="200%">
              <feGaussianBlur stdDeviation="4" result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          <path className="ecg-depth" d={ECG_PATH} pathLength={1000} />
          <path className="ecg-trace" d={ECG_PATH} pathLength={1000} stroke="url(#ecg-g)" filter="url(#ecg-glow)" />
        </svg>

        <h1 className="splash-title">ALIVE</h1>
      </div>
      <p className="splash-tagline">EVERY SECOND COUNTS.</p>
      <p className="splash-status">{t('splash_initializing')}</p>
    </div>
  )
}
