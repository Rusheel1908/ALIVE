import { useEffect, useState } from 'react'
import { loadHospitals } from './data/hospitals'
import { load, save } from './lib/storage'
import { authStore, restoreSession, useAuth } from './state/auth'
import { nav, useRoute } from './state/nav'
import { useResolvedTheme } from './state/settings'
import { initTripRuntime, tripInProgress } from './state/trip'
import { ChooseHospital } from './screens/ChooseHospital'
import { Dashboard } from './screens/Dashboard'
import { LiveTrip } from './screens/LiveTrip'
import { Notifications } from './screens/Notifications'
import { Permissions } from './screens/Permissions'
import { Profile } from './screens/Profile'
import { RoutePreview } from './screens/RoutePreview'
import { Settings } from './screens/Settings'
import { Splash } from './screens/Splash'
import { TripDetail } from './screens/TripDetail'
import { TripHistory } from './screens/TripHistory'
import { TripSummary } from './screens/TripSummary'
import { ForgotPin } from './screens/auth/ForgotPin'
import { Login } from './screens/auth/Login'
import { Pending } from './screens/auth/Pending'
import { Register } from './screens/auth/Register'

const SPLASH_MIN_MS = 2_000

export default function App() {
  useResolvedTheme()
  const auth = useAuth()
  const route = useRoute()
  const [splash, setSplash] = useState(true)
  const [permSeen, setPermSeen] = useState<Record<string, boolean>>(() => load('permissionsSeen', {}))

  useEffect(() => {
    initTripRuntime()
    void loadHospitals()
    const started = Date.now()
    void restoreSession().then(() => {
      const { status, driver } = authStore.get()
      if (status === 'signed_in' && driver?.approval === 'approved') {
        nav.reset({ name: 'dashboard' })
        if (tripInProgress()) nav.push({ name: 'liveTrip' })
      } else if (status === 'signed_in' && driver) nav.reset({ name: 'pending', driverId: driver.driverId })
      else nav.reset({ name: 'login' })
      setTimeout(() => setSplash(false), Math.max(0, SPLASH_MIN_MS - (Date.now() - started)))
    })
  }, [])

  // Android/browser back button follows the in-app navigation.
  useEffect(() => {
    const onPop = () => {
      if (nav.canGoBack()) {
        nav.back()
        history.pushState(null, '')
      }
    }
    history.pushState(null, '')
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  let screen
  if (splash || auth.status === 'loading') screen = <Splash />
  else if (auth.status === 'signed_out') {
    if (route.name === 'register') screen = <Register />
    else if (route.name === 'forgotPin') screen = <ForgotPin />
    else if (route.name === 'pending') screen = <Pending driverId={route.driverId} />
    else screen = <Login />
  } else if (auth.driver && auth.driver.approval !== 'approved') {
    screen = <Pending driverId={auth.driver.driverId} />
  } else if (auth.driver && !permSeen[auth.driver.driverId]) {
    const id = auth.driver.driverId
    screen = (
      <Permissions
        onDone={() => {
          const next = { ...permSeen, [id]: true }
          save('permissionsSeen', next)
          setPermSeen(next)
        }}
      />
    )
  } else {
    switch (route.name) {
      case 'chooseHospital':
        screen = <ChooseHospital key={route.mode} mode={route.mode} />
        break
      case 'routePreview':
        screen = <RoutePreview />
        break
      case 'liveTrip':
        screen = <LiveTrip />
        break
      case 'summary':
        screen = <TripSummary tripId={route.tripId} />
        break
      case 'history':
        screen = <TripHistory />
        break
      case 'tripDetail':
        screen = <TripDetail tripId={route.tripId} />
        break
      case 'profile':
        screen = <Profile />
        break
      case 'settings':
        screen = <Settings />
        break
      case 'notifications':
        screen = <Notifications />
        break
      default:
        screen = <Dashboard />
    }
  }

  return <div className="app-frame">{screen}</div>
}
