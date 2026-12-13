/**
 * The 3D hardware simulation view's data: types that mirror backend/src/demoHardware.ts, and its
 * read-only endpoints. Everything here is SIMULATED, derived on the server from the demo engine.
 */
import { config } from '../config'
import type { DemoHealth, DemoRelayHop, DemoSignalState, ScenarioId } from './demo'

export type PacketKind = 'heartbeat' | 'green-request' | 'ack' | 'neighbour-report' | 'ambulance-passed' | 'plan-update' | 'gps' | 'image' | 'detection'
export type PacketPath = 'lora' | 'server' | 'cellular' | 'camera'
export type Packet = { id: string; kind: PacketKind; from: string; to: string; atS: number; path: PacketPath; lost: boolean; bytes: number; airtimeMs: number | null; text: string }

export type CameraState = 'off' | 'sleep' | 'awake' | 'capturing' | 'uploading' | 'detecting' | 'confirmed' | 'unavailable'
export type Lamp = 'red' | 'yellow' | 'green' | 'flash-yellow'
export type OutputMode = 'cycle' | 'corridor-requested' | 'corridor' | 'held-red' | 'failed'

export type LinkBudget = { distanceM: number; pathLossDb: number; rssiDbm: number; noiseFloorDbm: number; snrDb: number; sensitivityDbm: number; marginDb: number }
export type HardwareLink = { id: string; from: string; to: string; kind: 'lora' | 'server'; distanceM: number | null; inRange: boolean; active: boolean; inRelay: boolean; budget: LinkBudget | null }

export type HardwareController = {
  id: string
  name: string
  up: boolean
  health: DemoHealth
  inPlan: boolean
  signalState: DemoSignalState
  via: 'server' | 'lora' | null
  lastHeartbeatS: number | null
  radio: 'tx' | 'rx' | 'off'
  camera: CameraState
  output: { lamp: Lamp; mode: OutputMode }
  power: { solarW: number; loadW: number; socPct: number; cameraW: number; radioW: number }
}

export type HardwareFrame = {
  simulated: true
  note: string
  scenario: ScenarioId | null
  aliveActive: boolean
  storyS: number
  durationS: number
  clock: { month: number; hour: number; text: string }
  ambulance: { lat: number; lng: number; distanceAlongM: number; routeM: number; progress: number; speedKmh: number; remainingS: number; online: boolean; position: 'gps' | 'estimated'; confidence: number; waitingAt: string | null }
  server: { plan: string[]; relay: DemoRelayHop[]; lastEvent: string | null; online: boolean }
  controllers: HardwareController[]
  links: HardwareLink[]
  packets: Packet[]
  eye: { activeJunction: string | null; lastDetection: { signalId: string; atS: number; ambulance: true; simulated: true } | null }
  solar: { irradianceWm2: number; solarW: number }
}

export type DayStep = { hour: number; irradianceWm2: number; solarW: number; loadW: number; socPct: number; curtailedW: number }

export type HardwareModel = {
  simulated: true
  lora: {
    params: {
      spreadingFactor: number
      bandwidthHz: number
      codingRate: number
      preambleSymbols: number
      explicitHeader: boolean
      crc: boolean
      frequencyMHz: number
      txPowerDbm: number
      antennaGainDbi: number
      cableLossDb: number
      noiseFigureDb: number
      pathLossExponent: number
    }
    label: string
    rangeRuleM: number
    rangeRule: string
  }
  timeOnAir: { kind: PacketKind; bytes: number; bySf: { sf: number; ms: number }[] }[]
  hops: ({ from: string; to: string; inRange: boolean } & LinkBudget)[]
  camera: { params: { frames: number; frameKB: number; uplinkKbps: number; captureBeforeS: number; captureAfterS: number; eyeLatencyS: number; holdS: number }; uploadS: number; label: string }
  power: {
    params: { panelWp: number; performanceRatio: number; batteryWh: number; chargeEfficiency: number; startSocPct: number; loadsW: Record<string, number>; passagesPerDay: number; awakePerPassageS: number; demoMonth: number; demoStartHour: number }
    label: string
    baseLoadW: number
    radioTxAvgW: number
    cameraAvgW: number
  }
  solar: { source: string; url: string; fetchedAt: string; location: { latitude: number; longitude: number; elevation: number }; quantity: string }
  day: { month: number; stepMin: number; steps: DayStep[]; solarWh: number; loadWh: number; curtailedWh: number; endSocPct: number; minSocPct: number }
  signalCycle: { redS: number; greenS: number; yellowS: number; offsetS: number }
  assumptions: string[]
  frame: HardwareFrame | null
}

export async function fetchHardwareModel(month?: number): Promise<HardwareModel> {
  const res = await fetch(`${config.backendUrl}/api/hardware/model${month ? `?month=${month}` : ''}`)
  if (!res.ok) throw new Error(`hardware model: ${res.status}`)
  return (await res.json()) as HardwareModel
}

export type EyeHealth = { reachable: boolean; ok: boolean; status: string }
export async function fetchEyeHealth(): Promise<EyeHealth> {
  const res = await fetch(`${config.backendUrl}/api/hardware/eye-health`)
  return (await res.json()) as EyeHealth
}

/** A real check through the existing camera route (POST /api/camera/check), which passes the image to Dr Darwin Eye. */
export async function runEyeCheck(junction: string, image: File, cameraKey: string): Promise<unknown> {
  const body = new FormData()
  body.append('junction', junction)
  body.append('image', image)
  const res = await fetch(`${config.backendUrl}/api/camera/check`, { method: 'POST', body, headers: cameraKey ? { 'x-camera-key': cameraKey } : undefined })
  return res.json().catch(() => ({ ok: false, error: `http ${res.status}` }))
}

/** Story seconds a packet is drawn in flight, in presentation seconds (scaled by the demo speed). */
export const FLIGHT_REAL_S: Record<PacketKind, number> = {
  heartbeat: 0.8,
  'green-request': 1.4,
  ack: 1.2,
  'neighbour-report': 1.4,
  'ambulance-passed': 1.3,
  'plan-update': 1.4,
  gps: 1.0,
  image: 1.6,
  detection: 1.4,
}

export const PACKET_LABEL: Record<PacketKind, string> = {
  heartbeat: 'Heartbeat',
  'green-request': 'Green request',
  ack: 'Acknowledgement',
  'neighbour-report': 'Neighbour report',
  'ambulance-passed': 'Ambulance passed',
  'plan-update': 'Plan update',
  gps: 'GPS fix',
  image: 'Camera frames',
  detection: 'Eye detection',
}
