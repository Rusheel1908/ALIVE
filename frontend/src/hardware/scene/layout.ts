/**
 * Where everything sits in the 3D scene (world units, y up), and the paths between the blocks.
 *
 * The composition follows the RTDS "Simulated Network" reference: the server rack at the left
 * edge of a long blue platform that runs away diagonally, the five junction controllers along
 * a circuit on it, inputs sweeping in from the lower left (GPS), outputs sweeping out to the
 * upper right (signal I/O), and a grey "field hardware under test" platform at the lower right.
 */
import * as THREE from 'three'
import type { PacketKind, PacketPath } from '../../services/hardware'

export type Vec3 = [number, number, number]

export const SIGNAL_IDS = ['S01', 'S02', 'S03', 'S04', 'S05'] as const

/** Short labels for the five junctions. */
export const JUNCTION_LABEL: Record<string, string> = {
  S01: 'Koramangala',
  S02: 'Sony World',
  S03: 'Hosur Road',
  S04: 'BTM Layout',
  S05: 'Sagar Hospitals',
}

export const MAIN = { center: [0, -0.4, 0] as Vec3, size: [31, 0.8, 13.5] as Vec3, top: 0 }
export const DUT = { center: [6, -2.25, 15.5] as Vec3, size: [27, 0.5, 9.5] as Vec3, top: -2 }

export const RACK: Vec3 = [-11.6, 0, -2.4]
export const RACK_SIZE: Vec3 = [2.6, 6.2, 2.6]

export const CONTROLLER: Record<string, Vec3> = {
  S01: [-5.6, 0, -3.3],
  S02: [-1.6, 0, -0.9],
  S03: [2.4, 0, -3.3],
  S04: [6.4, 0, -0.9],
  S05: [10.4, 0, -3.3],
}
export const CONTROLLER_SIZE: Vec3 = [2, 1.5, 1.6]
export const ANTENNA_H = 3.6

/** The road the ambulance drives along, in front of the controllers. */
export const ROAD = { z: 3.9, fromX: -13.2, toX: 13.8, width: 1.5 }
export const SIGNAL_HEAD_Z = 2.65

export const GPS_DEVICE: Vec3 = [-20.5, -0.9, 8.5]
export const SIGNAL_IO: Vec3 = [21.5, -0.6, -0.5]

/** The field hardware under test: solar panel, the exploded junction controller, its camera, and Dr Darwin Eye. */
export const SOLAR_PANEL: Vec3 = [-3.6, DUT.top, 15.6]
export const FIELD_UNIT: Vec3 = [4.6, DUT.top, 15.6]
export const FIELD_CAMERA: Vec3 = [10.6, DUT.top, 13.4]
export const EYE: Vec3 = [15.8, DUT.top, 15.4]

export const DEFAULT_CAMERA = { position: [-23, 40, 56] as Vec3, target: [2.5, -2.5, 8] as Vec3, fov: 32 }

const v = (p: Vec3) => new THREE.Vector3(...p)

/** Where a packet leaves or enters a node, for a path type. */
export function anchor(id: string, path: PacketPath): THREE.Vector3 {
  if (id === 'server') {
    if (path === 'cellular') return v([RACK[0] + 0.4, 1.6, RACK[2] + RACK_SIZE[2] / 2 + 0.05])
    if (path === 'camera' || path === 'server') return v([RACK[0] + 0.8, RACK_SIZE[1] + 0.25, RACK[2]])
  }
  if (id === 'ambulance') return v([GPS_DEVICE[0], GPS_DEVICE[1] + 2.4, GPS_DEVICE[2]])
  if (id === 'eye') return v([EYE[0], EYE[1] + 2.4, EYE[2]])
  const c = CONTROLLER[id]
  if (!c) return v([0, 0, 0])
  if (path === 'lora') return v([c[0] + 0.55, ANTENNA_H + 0.1, c[2] - 0.35])
  if (path === 'camera') return v([c[0] - 0.7, CONTROLLER_SIZE[1] + 0.9, c[2] + 0.3])
  return v([c[0], CONTROLLER_SIZE[1] + 0.05, c[2]])
}

const curves = new Map<string, THREE.Curve<THREE.Vector3>>()

/** The 3D path a packet takes: arcs for radio, a long sweep for camera frames and GPS. */
export function packetCurve(from: string, to: string, path: PacketPath): THREE.Curve<THREE.Vector3> {
  const key = `${from}>${to}:${path}`
  const hit = curves.get(key)
  if (hit) return hit
  const a = anchor(from, path)
  const b = anchor(to, path)
  const d = a.distanceTo(b)
  let curve: THREE.Curve<THREE.Vector3>
  if (path === 'lora') {
    const mid = a.clone().lerp(b, 0.5).add(new THREE.Vector3(0, 0.9 + d * 0.22, 0))
    curve = new THREE.QuadraticBezierCurve3(a, mid, b)
  } else if (path === 'server') {
    // Server-relayed: up and over, well above the LoRa arcs.
    const mid = a.clone().lerp(b, 0.5).add(new THREE.Vector3(0, 3 + d * 0.18, 0))
    curve = new THREE.QuadraticBezierCurve3(a, mid, b)
  } else {
    const mid = a.clone().lerp(b, 0.5).add(new THREE.Vector3(0, 2.2 + d * 0.12, 0))
    curve = new THREE.QuadraticBezierCurve3(a, mid, b)
  }
  curves.set(key, curve)
  return curve
}

/** Connection colours: one per kind of traffic. */
export const COLOR = {
  gps: '#6b7785',
  server: '#7c4dff',
  lora: '#00a5b5',
  lost: '#e53935',
  power: '#f2a900',
  camera: '#d81b8a',
  signal: '#1565c0',
  command: '#1e63d6',
  platform: '#1d73c9',
  ok: '#18b46b',
  warn: '#f39c12',
  fail: '#e53935',
  dark: '#26313d',
}

export const PACKET_COLOR: Record<PacketKind, string> = {
  heartbeat: '#00a5b5',
  'green-request': '#18b46b',
  ack: '#2ecc71',
  'neighbour-report': '#f39c12',
  'ambulance-passed': '#ffffff',
  'plan-update': '#7c4dff',
  gps: '#6b7785',
  image: '#d81b8a',
  detection: '#ad1457',
}

export const LAMP_COLOR = { red: '#ff2d2d', yellow: '#ffc400', green: '#18d86b', off: '#2b2f36' }

/** The x position on the road for a distance along the route: piecewise between the junctions. */
export function roadX(alongM: number, signalsM: number[], routeM: number): number {
  const xs = [ROAD.fromX + 0.6, ...SIGNAL_IDS.map((id) => CONTROLLER[id][0]), ROAD.toX - 0.6]
  const ms = [0, ...signalsM, routeM]
  for (let i = 1; i < ms.length; i++) {
    if (alongM <= ms[i] || i === ms.length - 1) {
      const f = ms[i] > ms[i - 1] ? Math.max(0, Math.min(1, (alongM - ms[i - 1]) / (ms[i] - ms[i - 1]))) : 1
      return xs[i - 1] + f * (xs[i] - xs[i - 1])
    }
  }
  return xs[xs.length - 1]
}

/** Focus points for double-click and the inspector's "focus" button. */
export function focusPoint(id: string): { target: Vec3; distance: number } {
  if (id === 'server') return { target: [RACK[0], 3, RACK[2]], distance: 16 }
  if (CONTROLLER[id]) return { target: [CONTROLLER[id][0], 1.5, CONTROLLER[id][2]], distance: 12 }
  if (id === 'lora') return { target: [2.4, 3.5, -2], distance: 26 }
  if (id === 'gps') return { target: [GPS_DEVICE[0], 1, GPS_DEVICE[2]], distance: 12 }
  if (id === 'signal-io') return { target: [SIGNAL_IO[0], 1, SIGNAL_IO[2]], distance: 13 }
  if (id === 'solar') return { target: [SOLAR_PANEL[0] + 3, 0, SOLAR_PANEL[2]], distance: 15 }
  if (id === 'eye') return { target: [EYE[0] - 1.8, 0, EYE[2] - 1], distance: 13 }
  if (id === 'field' || id.startsWith('module:')) return { target: [FIELD_UNIT[0], 1.8, FIELD_UNIT[2]], distance: 14 }
  return { target: DEFAULT_CAMERA.target, distance: 50 }
}
