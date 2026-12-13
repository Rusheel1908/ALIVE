/** Connections: LoRa arcs, server links, the GPS input and signal output sweeps, and the packets that fly along them. */
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import { useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import * as THREE from 'three'
import { FLIGHT_REAL_S, type HardwareFrame, type Packet, type PacketPath } from '../../services/hardware'
import { storyNow } from '../useHardwareLink'
import { COLOR, CONTROLLER, CONTROLLER_SIZE, GPS_DEVICE, LAMP_COLOR, MAIN, PACKET_COLOR, RACK, RACK_SIZE, SIGNAL_IDS, SIGNAL_IO, anchor, packetCurve, type Vec3 } from './layout'
import { FlowLine, Label, Ribbon, arc, useScene, useSelectable, type ConnectionGroup } from './parts'

// ---------- LoRa network ----------

export function LoraNetwork({ frame }: { frame: HardwareFrame | null }) {
  const sel = useSelectable('lora')
  const { show, selected } = useScene()
  if (!show.lora) return null
  const links = frame?.links.filter((l) => l.kind === 'lora') ?? SIGNAL_IDS.slice(1).map((id, i) => ({ id: `lora:${SIGNAL_IDS[i]}-${id}`, from: SIGNAL_IDS[i], to: id, active: true, inRelay: true, distanceM: null as number | null, inRange: true }))
  return (
    <group {...sel}>
      {links.map((l) => {
        const curve = packetCurve(l.from, l.to, 'lora')
        const mid = curve.getPoint(0.5)
        const bridge = !(SIGNAL_IDS.indexOf(l.from as (typeof SIGNAL_IDS)[number]) + 1 === SIGNAL_IDS.indexOf(l.to as (typeof SIGNAL_IDS)[number]))
        return (
          <group key={l.id}>
            <FlowLine curve={curve} color={COLOR.lora} radius={l.inRelay ? 0.06 : 0.035} active={l.active} dots={0} arrow={false} dashed opacity={selected === 'lora' ? 1 : 0.75} />
            <Label position={[mid.x, mid.y + 0.35, mid.z]} title={`${l.distanceM ?? '?'} m${bridge ? ' bridge' : ''}${l.active ? '' : ' · inactive'}`} tone={l.active ? 'light' : 'fail'} size="sm" />
          </group>
        )
      })}
      <Label position={[6.5, 8.2, -4.6]} title="LoRa Communication Network" sub="Heartbeats · green requests · acks · neighbour reports · ambulance passed" size="lg" />
    </group>
  )
}

// ---------- server links (server-relayed path) ----------

export function ServerLinks({ frame }: { frame: HardwareFrame | null }) {
  const { show } = useScene()
  if (!show.server) return null
  return (
    <group>
      {SIGNAL_IDS.map((id) => {
        const l = frame?.links.find((k) => k.id === `server:${id}`)
        return <FlowLine key={id} curve={packetCurve('server', id, 'server')} color={COLOR.server} radius={l?.inRelay ? 0.045 : 0.025} active={l?.active ?? true} dots={0} opacity={0.45} />
      })}
    </group>
  )
}

// ---------- the input and output sweeps ----------

export function InputOutputSweeps({ frame }: { frame: HardwareFrame | null }) {
  const { show } = useScene()
  const running = !!frame?.scenario
  const gpsPoints = useMemo<Vec3[]>(() => [[GPS_DEVICE[0] + 1.8, GPS_DEVICE[1] + 0.05, GPS_DEVICE[2] - 1.6], [-17.5, 0.12, 3.5], [-14.5, 0.12, 1.2], [RACK[0], 0.12, RACK[2] + RACK_SIZE[2] / 2 + 0.6]], [])
  const outPoints = useMemo<Vec3[]>(() => [[MAIN.size[0] / 2 - 2.2, 0.08, 1.2], [MAIN.size[0] / 2 + 1, 0.0, 1.6], [SIGNAL_IO[0] - 3.4, SIGNAL_IO[1] - 0.2, 1.9], [SIGNAL_IO[0] - 2.0, SIGNAL_IO[1] - 0.2, SIGNAL_IO[2] + 1.2]], [])
  const corridor = frame?.controllers.some((c) => c.output.mode === 'corridor') ?? false
  return (
    <group>
      {show.gps ? <Ribbon points={gpsPoints} width={1.6} color="#8792a0" label="GPS INPUTS" active={running && (frame?.ambulance.online ?? false)} labelAt={0.42} /> : null}
      {show.signal ? <Ribbon points={outPoints} width={1.6} color="#1e88e5" label="SIGNAL OUTPUTS" active={running && corridor} labelAt={0.5} /> : null}
    </group>
  )
}

/** One output channel per junction, from the controller to its row on the signal I/O block. */
export function SignalChannels({ frame }: { frame: HardwareFrame | null }) {
  const { show } = useScene()
  const curves = useMemo(
    () =>
      SIGNAL_IDS.map((id, i) => {
        const c = CONTROLLER[id]
        const a: Vec3 = [c[0] + CONTROLLER_SIZE[0] / 2, 0.5, c[2]]
        const b: Vec3 = [SIGNAL_IO[0] - 1.8, SIGNAL_IO[1] + 2.5 - i * 0.5, SIGNAL_IO[2]]
        return arc(a, b, 1.2 + i * 0.25)
      }),
    [],
  )
  if (!show.signal) return null
  return (
    <group>
      {SIGNAL_IDS.map((id, i) => {
        const c = frame?.controllers.find((k) => k.id === id)
        const mode = c?.output.mode ?? 'cycle'
        const color = mode === 'failed' ? COLOR.fail : mode === 'corridor' ? LAMP_COLOR.green : mode === 'corridor-requested' ? LAMP_COLOR.yellow : COLOR.signal
        return <FlowLine key={id} curve={curves[i]} color={color} radius={mode === 'corridor' ? 0.05 : 0.022} active={mode !== 'failed'} dots={mode === 'corridor' || mode === 'corridor-requested' ? 4 : 0} speed={0.6} opacity={0.55} />
      })}
    </group>
  )
}

// ---------- packets ----------

const MAX = 260
const groupOf = (p: PacketPath): ConnectionGroup => (p === 'lora' ? 'lora' : p === 'server' ? 'server' : p === 'cellular' ? 'gps' : 'camera')

/** Every packet in flight, drawn as one instanced mesh and moved every animation frame along its path. */
export function Packets({ packets }: { packets: RefObject<Map<string, Packet>> }) {
  const scene = useScene()
  const mesh = useRef<THREE.InstancedMesh>(null)
  // Per-instance colours from the start, so the material is compiled with them.
  useLayoutEffect(() => {
    const im = mesh.current
    if (!im) return
    im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3).fill(1), 3)
    im.count = 0
    ;(im.material as THREE.Material).needsUpdate = true
  }, [])
  const ids = useRef<string[]>([])
  const tmp = useMemo(() => ({ m: new THREE.Matrix4(), c: new THREE.Color(), q: new THREE.Quaternion(), s: new THREE.Vector3(), p: new THREE.Vector3() }), [])
  useFrame(() => {
    const im = mesh.current
    if (!im) return
    const clock = scene.clock.current
    const t = storyNow(clock)
    const speed = Math.max(0.2, clock.speed)
    let n = 0
    ids.current.length = 0
    for (const pk of packets.current.values()) {
      if (n >= MAX) break
      if (!scene.show[groupOf(pk.path)]) continue
      const flight = FLIGHT_REAL_S[pk.kind] * speed
      let u = (t - pk.atS) / flight
      if (u < 0 || u > 1) continue
      let size = pk.kind === 'heartbeat' ? 0.11 : pk.kind === 'image' ? 0.26 : 0.18
      let color = PACKET_COLOR[pk.kind]
      if (pk.lost) {
        // A lost packet stops short of the dead node, turns red and fades.
        color = COLOR.lost
        if (u > 0.6) {
          size *= Math.max(0.05, 1 - (u - 0.6) / 0.4) * 1.6
          u = 0.6
        }
      }
      packetCurve(pk.from, pk.to, pk.path).getPoint(u, tmp.p)
      tmp.s.setScalar(size * (scene.selected === `packet:${pk.id}` ? 1.8 : 1))
      tmp.m.compose(tmp.p, tmp.q, tmp.s)
      im.setMatrixAt(n, tmp.m)
      im.setColorAt(n, tmp.c.set(color))
      ids.current[n] = pk.id
      n++
    }
    im.count = n
    im.instanceMatrix.needsUpdate = true
    if (im.instanceColor) im.instanceColor.needsUpdate = true
  })
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation()
    const id = e.instanceId !== undefined ? ids.current[e.instanceId] : undefined
    if (id) scene.select(`packet:${id}`)
  }
  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, MAX]} onClick={onClick} frustumCulled={false}>
      <sphereGeometry args={[1, 14, 14]} />
      <meshBasicMaterial toneMapped={false} />
    </instancedMesh>
  )
}

/** Small markers where each kind of node sends and receives (helps read the packet paths). */
export function Ports() {
  return (
    <group>
      {(['server'] as const).map((id) => {
        const p = anchor(id, 'server')
        return (
          <mesh key={id} position={p}>
            <sphereGeometry args={[0.12, 12, 12]} />
            <meshStandardMaterial color={COLOR.server} emissive={COLOR.server} emissiveIntensity={0.8} />
          </mesh>
        )
      })}
    </group>
  )
}
