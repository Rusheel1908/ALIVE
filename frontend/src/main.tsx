import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import App from './App.tsx'
import { ControlRoom } from './screens/ControlRoom'

// ?control opens the demo control room instead of the driver app.
const control = new URLSearchParams(location.search).has('control')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {control ? <ControlRoom /> : <App />}
  </StrictMode>,
)
