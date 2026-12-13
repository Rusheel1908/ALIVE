/** The main blocks: server rack, junction controllers, road with signal heads and the ambulance, signal I/O, GPS input. */
import { RoundedBox } from '@react-three/drei'
import { useFrame } from '@react-three/fiber'
import { useMemo, useRef } from 'react'
import * as THREE from 'three'
import type { HardwareController, HardwareFrame, Lamp } from '../../services/hardware'
import { storyNow } from '../useHardwareLink'
import {
  ANTENNA_H,
  COLOR,
  CONTROLLER,
  CONTROLLER_SIZE,
  GPS_DEVICE,
  JUNCTION_LABEL,
  LAMP_COLOR,
  RACK,
  RACK_SIZE,
  ROAD,
  SIGNAL_HEAD_Z,
  SIGNAL_IDS,
  SIGNAL_IO,
  roadX,
} from './layout'
import { Label, Led, Platform, useHighlight, useScene, useSelectable } from './parts'

const healthColor = (c: HardwareController | undefined) =>
  !c || !c.up ? COLOR.fail : c.health === 'ok' ? COLOR.ok : c.health === 'checking' ? '#2f8cff' : c.health === 'suspected' ? COLOR.warn : COLOR.fail

// ---------- server rack ----------

const BAYS = ['Demo engine', 'GPS processing', 'Route calculation', 'Signal timing', 'Junction coordination', 'Event management']

export function ServerRack({ frame }: { frame: HardwareFrame | null }) {
  const sel = useSelectable('server')
  const glow = useHighlight('server')
  const ring = useRef<THREE.MeshStandardMaterial>(null)
  const running = !!frame?.scenario
  useFrame(({ clock }) => {
    if (ring.current) ring.current.emissiveIntensity = running ? 1.4 + Math.sin(clock.elapsedTime * 3) * 0.6 : 0.6
  })
  const [x, , z] = RACK
  const [w, h, d] = RACK_SIZE
  const front = z + d / 2 + 0.01
  return (
    <group {...sel}>
      <RoundedBox args={[w, h, d]} radius={0.12} smoothness={3} position={[x, h / 2, z]} castShadow>
        <meshStandardMaterial color="#1a2638" roughness={0.45} metalness={0.4} emissive="#2f6fff" emissiveIntensity={glow} />
      </RoundedBox>
      {/* front panel */}
      <mesh position={[x, h / 2, front]}>
        <planeGeometry args={[w * 0.86, h * 0.94]} />
        <meshStandardMaterial color="#223149" roughness={0.3} metalness={0.5} />
      </mesh>
      {/* status ring, as on the reference rack */}
      <mesh position={[x, h * 0.72, front + 0.02]}>
        <torusGeometry args={[0.55, 0.06, 16, 48]} />
        <meshStandardMaterial ref={ring} color="#7fd6ff" emissive="#3ec7ff" emissiveIntensity={1} />
      </mesh>
      {/* drive bays: one per server function */}
      {BAYS.map((_, i) => (
        <group key={i} position={[x, h * 0.48 - i * 0.42, front + 0.02]}>
          <mesh>
            <boxGeometry args={[w * 0.7, 0.28, 0.04]} />
            <meshStandardMaterial color="#2c3e5a" roughness={0.4} metalness={0.4} />
          </mesh>
          <Led position={[w * 0.28, 0, 0.04]} color={i % 2 ? '#3ec7ff' : '#18d86b'} on={running} blink={running && i === (frame ? Math.floor(frame.storyS) % BAYS.length : 0)} size={0.05} />
        </group>
      ))}
      {/* uplink mast on top */}
      <mesh position={[x + 0.8, h + 0.12, z]}>
        <cylinderGeometry args={[0.07, 0.07, 0.25, 12]} />
        <meshStandardMaterial color="#8a97a8" />
      </mesh>
      <Label position={[x, h + 1.7, z]} title="ALIVE Central Server" sub={running ? 'Demo engine running' : 'Demo engine idle'} size="lg" />
      <Label position={[x - w / 2 - 0.4, h * 0.45, z + d / 2]} title="" sub={BAYS.join('\n')} size="sm" align="right" />
    </group>
  )
}

// ---------- junction controllers ----------

export function JunctionController({ id, c }: { id: string; c: HardwareController | undefined }) {
  const sel = useSelectable(id)
  const glow = useHighlight(id)
  const scene = useScene()
  const pulse = useRef<THREE.Mesh>(null)
  const [x, , z] = CONTROLLER[id]
  const [w, h, d] = CONTROLLER_SIZE
  const up = c?.up ?? true
  const hb = c?.lastHeartbeatS ?? null
  useFrame(() => {
    const m = pulse.current
    if (!m) return
    const k = scene.clock.current
    const age = hb === null || !up ? Infinity : storyNow(k) - hb
    const span = Math.max(1, k.speed * 0.9)
    const f = age / span
    m.visible = f >= 0 && f < 1
    if (m.visible) {
      m.scale.setScalar(1 + f * 3.5)
      ;(m.material as THREE.MeshBasicMaterial).opacity = 0.7 * (1 - f)
    }
  })
  const body = up ? '#2a3442' : '#11151a'
  const lid = up ? '#5d6b7c' : '#1c2229'
  const state = !c ? '' : !up ? 'OFFLINE · no heartbeat' : `${c.health.toUpperCase()} · ${c.signalState}`
  return (
    <group>
      <group {...sel}>
        <RoundedBox args={[w, h, d]} radius={0.08} smoothness={3} position={[x, h / 2, z]} castShadow>
          <meshStandardMaterial color={body} roughness={0.5} metalness={0.3} emissive="#2f6fff" emissiveIntensity={glow} />
        </RoundedBox>
        <mesh position={[x, h + 0.06, z]}>
          <boxGeometry args={[w * 1.04, 0.12, d * 1.04]} />
          <meshStandardMaterial color={lid} roughness={0.4} metalness={0.4} />
        </mesh>
        {/* solar tile */}
        <mesh position={[x - 0.35, h + 0.3, z - 0.1]} rotation={[-0.5, 0, 0]}>
          <boxGeometry args={[0.9, 0.04, 0.7]} />
          <meshStandardMaterial color={up ? '#1c3f8f' : '#141a26'} roughness={0.2} metalness={0.6} />
        </mesh>
        {/* health strip */}
        <mesh position={[x, h * 0.72, z + d / 2 + 0.01]}>
          <planeGeometry args={[w * 0.8, 0.12]} />
          <meshStandardMaterial color={healthColor(c)} emissive={healthColor(c)} emissiveIntensity={up ? 1.2 : 0.15} />
        </mesh>
        {/* radio and camera LEDs */}
        <Led position={[x - 0.55, h * 0.4, z + d / 2 + 0.03]} color="#00e0f0" on={c?.radio === 'tx'} />
        <Led position={[x - 0.25, h * 0.4, z + d / 2 + 0.03]} color="#d81b8a" on={!!c && ['awake', 'capturing', 'uploading', 'detecting', 'confirmed'].includes(c.camera)} blink={c?.camera === 'capturing'} />
        <Led position={[x + 0.05, h * 0.4, z + d / 2 + 0.03]} color={COLOR.power} on={up} />
        {/* camera bracket */}
        <mesh position={[x - 0.7, h + 0.55, z + 0.3]}>
          <boxGeometry args={[0.32, 0.26, 0.42]} />
          <meshStandardMaterial color={up ? '#e9edf2' : '#3a3f45'} />
        </mesh>
        {/* antenna */}
        <mesh position={[x + 0.55, (h + ANTENNA_H) / 2, z - 0.35]}>
          <cylinderGeometry args={[0.035, 0.05, ANTENNA_H - h, 10]} />
          <meshStandardMaterial color={up ? '#c9d2dd' : '#4a525c'} metalness={0.6} roughness={0.3} />
        </mesh>
        <mesh position={[x + 0.55, ANTENNA_H, z - 0.35]}>
          <sphereGeometry args={[0.1, 14, 14]} />
          <meshStandardMaterial color={up ? '#00c3d6' : '#4a525c'} emissive="#00c3d6" emissiveIntensity={up ? (c?.radio === 'tx' ? 2 : 0.5) : 0} />
        </mesh>
      </group>
      {/* heartbeat pulse */}
      <mesh ref={pulse} position={[x + 0.55, ANTENNA_H, z - 0.35]} rotation={[Math.PI / 2, 0, 0]} visible={false}>
        <ringGeometry args={[0.18, 0.24, 32]} />
        <meshBasicMaterial color={COLOR.lora} transparent opacity={0.6} side={THREE.DoubleSide} depthWrite={false} />
      </mesh>
      <Label position={[x, ANTENNA_H + 1.3, z]} title={`${id} · ${JUNCTION_LABEL[id]}`} sub={state} tone={!up ? 'fail' : c?.health === 'suspected' ? 'warn' : 'dark'} />
    </group>
  )
}

// ---------- road, signal heads and the ambulance ----------

function SignalHead({ x, lamp, mode }: { x: number; lamp: Lamp; mode: string }) {
  const mats = useRef<(THREE.MeshStandardMaterial | null)[]>([])
  useFrame(({ clock }) => {
    const flash = Math.sin(clock.elapsedTime * 6) > 0
    const on = { red: lamp === 'red', yellow: lamp === 'yellow' || (lamp === 'flash-yellow' && flash), green: lamp === 'green' }
    ;(['red', 'yellow', 'green'] as const).forEach((k, i) => {
      const m = mats.current[i]
      if (!m) return
      m.emissiveIntensity = on[k] ? 2.2 : 0
      m.color.set(on[k] ? LAMP_COLOR[k] : LAMP_COLOR.off)
    })
  })
  return (
    <group position={[x, 0, SIGNAL_HEAD_Z]}>
      <mesh position={[0, 0.9, 0]}>
        <cylinderGeometry args={[0.05, 0.06, 1.8, 8]} />
        <meshStandardMaterial color="#59626e" />
      </mesh>
      <mesh position={[0, 2.05, 0]}>
        <boxGeometry args={[0.34, 0.9, 0.26]} />
        <meshStandardMaterial color="#1b1f25" />
      </mesh>
      {(['red', 'yellow', 'green'] as const).map((k, i) => (
        <mesh key={k} position={[0, 2.33 - i * 0.28, 0.14]}>
          <circleGeometry args={[0.1, 20]} />
          <meshStandardMaterial ref={(m) => void (mats.current[i] = m)} color={LAMP_COLOR.off} emissive={LAMP_COLOR[k]} emissiveIntensity={0} />
        </mesh>
      ))}
      {mode === 'corridor' ? (
        <mesh position={[0, 0.02, ROAD.z - SIGNAL_HEAD_Z]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[1.6, ROAD.width]} />
          <meshBasicMaterial color={LAMP_COLOR.green} transparent opacity={0.45} />
        </mesh>
      ) : null}
    </group>
  )
}

export function Road({ frame, signalsM }: { frame: HardwareFrame | null; signalsM: number[] }) {
  const amb = useRef<THREE.Group>(null)
  const bar = useRef<THREE.MeshStandardMaterial>(null)
  const sel = useSelectable('gps')
  const targetX = frame && signalsM.length === 5 ? roadX(frame.ambulance.distanceAlongM, signalsM, frame.ambulance.routeM) : ROAD.fromX + 0.6
  useFrame(({ clock }, dt) => {
    if (amb.current) amb.current.position.x += (targetX - amb.current.position.x) * Math.min(1, dt * 6)
    if (bar.current) bar.current.emissive.set(Math.sin(clock.elapsedTime * 12) > 0 ? '#ff1a1a' : '#1a5cff')
  })
  const len = ROAD.toX - ROAD.fromX
  return (
    <group>
      <mesh position={[(ROAD.fromX + ROAD.toX) / 2, 0.015, ROAD.z]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[len, ROAD.width]} />
        <meshStandardMaterial color="#2d3642" roughness={0.9} />
      </mesh>
      {Array.from({ length: Math.floor(len / 1.2) }, (_, i) => (
        <mesh key={i} position={[ROAD.fromX + 0.6 + i * 1.2, 0.02, ROAD.z]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[0.55, 0.06]} />
          <meshBasicMaterial color="#e8edf3" />
        </mesh>
      ))}
      {SIGNAL_IDS.map((id) => {
        const c = frame?.controllers.find((x) => x.id === id)
        return <SignalHead key={id} x={CONTROLLER[id][0]} lamp={c?.output.lamp ?? 'red'} mode={c?.output.mode ?? 'cycle'} />
      })}
      <group ref={amb} position={[ROAD.fromX + 0.6, 0, ROAD.z]} {...sel}>
        <RoundedBox args={[1.1, 0.55, 0.6]} radius={0.08} position={[0, 0.38, 0]} castShadow>
          <meshStandardMaterial color="#f8f9fb" roughness={0.4} />
        </RoundedBox>
        <mesh position={[0, 0.38, 0.305]}>
          <planeGeometry args={[1.0, 0.1]} />
          <meshBasicMaterial color="#e53935" />
        </mesh>
        <mesh position={[-0.1, 0.7, 0]}>
          <boxGeometry args={[0.4, 0.08, 0.3]} />
          <meshStandardMaterial ref={bar} color="#ffffff" emissive="#ff1a1a" emissiveIntensity={2} />
        </mesh>
      </group>
      <Label position={[ROAD.fromX + 3.2, 0.3, ROAD.z + 1.5]} title="Demo route" sub="Koramangala → Sagar Hospitals · 5 demo signals" size="sm" />
    </group>
  )
}

// ---------- traffic signal I/O ----------

export function SignalIO({ frame }: { frame: HardwareFrame | null }) {
  const sel = useSelectable('signal-io')
  const glow = useHighlight('signal-io')
  const [x, y, z] = SIGNAL_IO
  const corridor = frame?.controllers.filter((c) => c.output.mode === 'corridor').map((c) => c.id) ?? []
  return (
    <group>
      <Platform center={[x, y - 0.45, z]} size={[6.2, 0.4, 6.4]} kind="pad" />
      <group {...sel}>
        <RoundedBox args={[3.6, 3.2, 1.4]} radius={0.1} position={[x, y + 1.35, z]} castShadow>
          <meshStandardMaterial color="#2b3440" roughness={0.5} metalness={0.3} emissive="#2f6fff" emissiveIntensity={glow} />
        </RoundedBox>
        {SIGNAL_IDS.map((id, i) => {
          const c = frame?.controllers.find((k) => k.id === id)
          const lamp = c?.output.lamp ?? 'red'
          const row = y + 2.5 - i * 0.5
          return (
            <group key={id}>
              <mesh position={[x - 0.6, row, z + 0.71]}>
                <planeGeometry args={[1.5, 0.36]} />
                <meshStandardMaterial color={c?.output.mode === 'failed' ? '#5a1d1d' : c?.output.mode === 'corridor' ? '#0f4d2c' : '#1d2530'} />
              </mesh>
              <Led position={[x + 0.5, row, z + 0.74]} color={LAMP_COLOR.red} on={lamp === 'red'} size={0.08} />
              <Led position={[x + 0.8, row, z + 0.74]} color={LAMP_COLOR.yellow} on={lamp === 'yellow' || lamp === 'flash-yellow'} blink={lamp === 'flash-yellow'} size={0.08} />
              <Led position={[x + 1.1, row, z + 0.74]} color={LAMP_COLOR.green} on={lamp === 'green'} size={0.08} />
            </group>
          )
        })}
      </group>
      <Label position={[x, y + 4.1, z]} title="Traffic Signal I/O" sub={corridor.length ? `Green corridor: ${corridor.join(', ')}` : 'R / Y / G outputs · 5 channels'} tone={corridor.length ? 'ok' : 'dark'} size="lg" />
    </group>
  )
}

// ---------- ambulance GPS input ----------

export function GpsDevice({ frame }: { frame: HardwareFrame | null }) {
  const sel = useSelectable('gps')
  const glow = useHighlight('gps')
  const [x, y, z] = GPS_DEVICE
  const a = frame?.ambulance
  const progress = a ? a.progress : 0
  const screen = useMemo(() => new THREE.Color(a && !a.online ? '#5a3a10' : '#0f2a44'), [a])
  return (
    <group>
      <Platform center={[x, y - 0.45, z]} size={[5.4, 0.4, 4.6]} kind="pad" />
      <group {...sel}>
        {/* stand */}
        <mesh position={[x, y + 0.35, z]}>
          <boxGeometry args={[0.5, 0.7, 0.5]} />
          <meshStandardMaterial color="#9aa5b1" />
        </mesh>
        {/* tablet */}
        <group position={[x, y + 1.55, z]} rotation={[-0.35, 0.5, 0]}>
          <RoundedBox args={[2.6, 1.7, 0.12]} radius={0.06}>
            <meshStandardMaterial color="#20262e" emissive="#2f6fff" emissiveIntensity={glow} />
          </RoundedBox>
          <mesh position={[0, 0, 0.065]}>
            <planeGeometry args={[2.35, 1.45]} />
            <meshStandardMaterial color={screen} emissive={screen} emissiveIntensity={0.6} />
          </mesh>
          {/* route strip and progress */}
          <mesh position={[0, -0.35, 0.07]}>
            <planeGeometry args={[2, 0.08]} />
            <meshBasicMaterial color="#3d5a78" />
          </mesh>
          <mesh position={[-1 + progress, -0.35, 0.075]}>
            <planeGeometry args={[Math.max(0.001, 2 * progress), 0.08]} />
            <meshBasicMaterial color="#18d86b" />
          </mesh>
          <mesh position={[-1 + 2 * progress, -0.35, 0.08]}>
            <circleGeometry args={[0.09, 16]} />
            <meshBasicMaterial color="#ff3b3b" />
          </mesh>
        </group>
      </group>
      <Label
        position={[x, y + 3.3, z]}
        title="Ambulance GPS Input"
        sub={a ? `${a.lat.toFixed(5)}, ${a.lng.toFixed(5)} · ${a.speedKmh} km/h · ${Math.round(a.progress * 100)}% · ${a.online ? 'GPS' : 'offline, estimated'}` : 'Driver app · GPS fixes to the server'}
        tone={a && !a.online ? 'warn' : 'dark'}
        size="lg"
      />
    </group>
  )
}

