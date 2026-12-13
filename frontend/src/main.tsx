import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import App from './App.tsx'
import { ControlRoom } from './screens/ControlRoom'

// ?control opens the demo control room instead of the driver app.
// ?hardware opens the 3D hardware simulation (loaded on demand, so the other screens do not carry three.js).
const params = new URLSearchParams(location.search)
const control = params.has('control')
const hardware = params.has('hardware')
const HardwareSim = lazy(() => import('./hardware/HardwareSim'))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {hardware ? (
      <Suspense fallback={null}>
        <HardwareSim />
      </Suspense>
    ) : control ? (
      <ControlRoom />
    ) : (
      <App />
    )}
  </StrictMode>,
)
