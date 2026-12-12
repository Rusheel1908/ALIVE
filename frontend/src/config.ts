// Central configuration. Every external service can be replaced through a VITE_* variable,
// so the free development services below can be swapped for production providers later.
const env = import.meta.env

function list(value: string | undefined, fallback: string[]): string[] {
  return value ? value.split(',').map((s) => s.trim()).filter(Boolean) : fallback
}

export const config = {
  appVersion: '0.1.0',

  // ALIVE back end (Rusheel's server). Signal coordination events go here over Socket.IO.
  backendUrl: (env.VITE_BACKEND_URL as string | undefined) ?? 'http://localhost:4000',

  // Driver accounts: 'server' uses the back end's login API; 'local' keeps accounts on this device (offline development).
  authMode: ((env.VITE_AUTH_MODE as string | undefined) === 'local' ? 'local' : 'server') as 'local' | 'server',

  // Map tiles (OpenFreeMap, OpenStreetMap data). Day and night styles.
  mapStyleLight: (env.VITE_MAP_STYLE_LIGHT as string | undefined) ?? 'https://tiles.openfreemap.org/styles/liberty',
  mapStyleDark: (env.VITE_MAP_STYLE_DARK as string | undefined) ?? 'https://tiles.openfreemap.org/styles/dark',

  // Routing (OSRM), place search (Nominatim) and map data queries (Overpass).
  osrmUrl: (env.VITE_OSRM_URL as string | undefined) ?? 'https://router.project-osrm.org',
  nominatimUrl: (env.VITE_NOMINATIM_URL as string | undefined) ?? 'https://nominatim.openstreetmap.org',
  overpassUrls: list(env.VITE_OVERPASS_URLS as string | undefined, [
    'https://overpass-api.de/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
  ]),

  // Optional default control-room number. The driver can also set it in Settings.
  controlRoomNumber: (env.VITE_CONTROL_ROOM_NUMBER as string | undefined) ?? '',

  // Map centre used only until the first GPS fix arrives (Bengaluru city centre).
  defaultCenter: { lat: 12.9716, lng: 77.5946 },

  // Assumption used for the *estimated* time saved: average red-signal wait per coordinated signal.
  assumedSignalDelayS: 30,

  sessionHours: 12,
  gpsStaleMs: 15_000,
  lowAccuracyM: 50,
  nearbyHospitalRadiusM: 6_000,
  signalRouteToleranceM: 30,
  junctionClusterM: 70,
  passMarginM: 25,
  approachAlertM: 300,
  arrivalRadiusM: 300,
  offRouteM: 80,
  gpsSendIntervalMs: 2_500,
}
