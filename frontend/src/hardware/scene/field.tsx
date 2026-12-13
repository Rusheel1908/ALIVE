/**
 * The field hardware under test (the grey platform): the solar panel, one junction controller
 * shown exploded into its eight modules, its camera, and Dr Darwin Eye. The power chain runs
 * panel → charge controller → battery → power management → controller, radio, camera and signal.
 */
import { RoundedBox } from '@react-three/drei'
import { useFrame } from '@react-three/fiber'
import { useMemo, useRef } from 'react'
import * as THREE from 'three'
import type { HardwareController, HardwareFrame } from '../../services/hardware'
import { COLOR, DUT, EYE, FIELD_CAMERA, FIELD_UNIT, JUNCTION_LABEL, LAMP_COLOR, SOLAR_PANEL, packetCurve, type Vec3 } from './layout'
import { FlowLine, Label, Led, Platform, arc, polyline, useHighlight, useScene, useSelectable } from './parts'

export type ModuleKey = 'battery' | 'charge' | 'power' | 'signal' | 'mcu' | 'camera' | 'radio' | 'antenna'

/** The eight modules, bottom to top. */
export const MODULES: { key: ModuleKey; title: string }[] = [
  { key: 'battery', title: 'Battery' },
  { key: 'charge', title: 'Solar charge controller' },
  { key: 'power', title: 'Power-management module' },
  { key: 'signal', title: 'Traffic signal interface' },
  { key: 'mcu', title: 'Junction microcontroller' },
  { key: 'camera', title: 'Camera interface' },
  { key: 'radio', title: 'LoRa radio module' },
  { key: 'antenna', title: 'LoRa antenna' },
]

export function moduleState(key: ModuleKey, c: HardwareController | undefined): string {
  if (!c) return 'idle'
  const p = c.power
  switch (key) {
    case 'battery':
      return `${p.socPct.toFixed(1)}% charge`
    case 'charge':
      return p.solarW > 0.05 ? `charging · ${p.solarW.toFixed(1)} W in` : 'no sun · standby'
    case 'power':
      return `${p.loadW.toFixed(2)} W load`
    case 'signal':
      return !c.up ? 'no control · cabinet fallback' : `${c.output.lamp} · ${c.output.mode}`
    case 'mcu':
      return c.up ? `running · ${c.health}` : 'OFF · not responding'
    case 'camera':
      return c.camera
    case 'radio':
      return c.radio === 'off' ? 'off' : c.radio === 'tx' ? `transmitting · ${p.radioW.toFixed(3)} W` : 'listening'
    case 'antenna':
      return c.up ? 'LoRa link' : 'silent'
  }
}

const BASE_Y = DUT.top + 0.25
const COLLAPSED_GAP = 0.17
const EXPLODED_GAP = 0.92

/** The exploded controller. explode is 0 (closed) to 1 (open); it animates towards the target. */
function ExplodedUnit({ id, c, open }: { id: string; c: HardwareController | undefined; open: boolean }) {
  const scene = useScene()
  const k = useRef(open ? 1 : 0)
  const layers = useRef<(THREE.Group | null)[]>([])
  const lid = useRef<THREE.Group>(null)
  const shell = useRef<THREE.Mesh>(null)
  const busGroup = useRef<THREE.Group>(null)
  const [x, , z] = FIELD_UNIT
  const up = c?.up ?? true

  // Bus traces between the layers: power (amber), LoRa (cyan), camera (magenta), signal (blue).
  const busDefs = useMemo(
    () => [
      { from: 1, to: 0, dx: -0.95, color: COLOR.power },
      { from: 0, to: 2, dx: -1.05, color: COLOR.power },
      { from: 2, to: 4, dx: -0.95, color: COLOR.power },
      { from: 2, to: 6, dx: -1.15, color: COLOR.power },
      { from: 4, to: 6, dx: 0.95, color: COLOR.lora },
      { from: 6, to: 7, dx: 0.95, color: COLOR.lora },
      { from: 4, to: 5, dx: 1.1, color: COLOR.camera },
      { from: 4, to: 3, dx: 1.05, color: COLOR.signal },
    ],
    [],
  )
  const busObjects = useMemo(
    () =>
      busDefs.map((b) => {
        const g = new THREE.BufferGeometry()
        g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0], 3))
        const line = new THREE.Line(g, new THREE.LineBasicMaterial({ color: b.color, linewidth: 2 }))
        return { line, ...b }
      }),
    [busDefs],
  )

  useFrame((_, dt) => {
    k.current += ((open ? 1 : 0) - k.current) * Math.min(1, dt * 4)
    const e = k.current
    const gap = COLLAPSED_GAP + (EXPLODED_GAP - COLLAPSED_GAP) * e
    layers.current.forEach((g, i) => {
      if (!g) return
      g.position.set(x + Math.sin(i * 1.7) * 0.35 * e, BASE_Y + 0.15 + i * gap, z)
      g.rotation.y = e * 0.08 * (i % 2 ? 1 : -1)
    })
    if (lid.current) {
      lid.current.position.set(x, BASE_Y + 0.15 + 8 * gap + 0.25 + e * 0.6, z)
      lid.current.rotation.z = e * 0.25
    }
    if (shell.current) {
      const m = shell.current.material as THREE.MeshStandardMaterial
      m.opacity = 0.55 * (1 - e) + 0.06
      shell.current.scale.y = 1 - e * 0.85
      shell.current.position.y = BASE_Y + 0.75 * (1 - e * 0.85)
    }
    for (const b of busObjects) {
      const a = layers.current[b.from]
      const d = layers.current[b.to]
      if (!a || !d) continue
      const attr = b.line.geometry.getAttribute('position') as THREE.BufferAttribute
      attr.setXYZ(0, a.position.x + b.dx, a.position.y + 0.06, a.position.z)
      attr.setXYZ(1, d.position.x + b.dx, d.position.y + 0.06, d.position.z)
      attr.needsUpdate = true
      b.line.visible = e > 0.3
    }
  })

  return (
    <group>
      {/* the enclosure tray and its translucent shell */}
      <mesh position={[x, BASE_Y, z]}>
        <boxGeometry args={[2.7, 0.14, 1.9]} />
        <meshStandardMaterial color="#3a4553" roughness={0.5} />
      </mesh>
      <mesh ref={shell} position={[x, BASE_Y + 0.75, z]}>
        <boxGeometry args={[2.6, 1.5, 1.8]} />
        <meshStandardMaterial color="#4f5d6d" transparent opacity={0.5} depthWrite={false} />
      </mesh>
      <group ref={lid}>
        <mesh>
          <boxGeometry args={[2.75, 0.1, 1.95]} />
          <meshStandardMaterial color="#6b7a8c" metalness={0.4} roughness={0.4} />
        </mesh>
      </group>
      <group ref={busGroup}>
        {busObjects.map((b, i) => (
          <primitive key={i} object={b.line} />
        ))}
      </group>
      {MODULES.map((m, i) => (
        <group key={m.key} ref={(g) => void (layers.current[i] = g)}>
          <Module k={m.key} id={id} c={c} up={up} />
          {open ? <Label position={[i % 2 ? 1.25 : -1.25, 0.05, i % 2 ? 0.9 : -0.9]} align={i % 2 ? 'left' : 'right'} title={m.title} sub={moduleState(m.key, c)} size="sm" tone={!up && m.key !== 'battery' && m.key !== 'charge' ? 'fail' : scene.selected === `module:${id}:${m.key}` ? 'ok' : 'dark'} /> : null}
        </group>
      ))}
    </group>
  )
}

/** One module: a board with the part that identifies it. */
function Module({ k, id, c, up }: { k: ModuleKey; id: string; c: HardwareController | undefined; up: boolean }) {
  const sid = `module:${id}:${k}`
  const sel = useSelectable(sid)
  const glow = useHighlight(sid)
  const board = (
    <mesh castShadow>
      <boxGeometry args={[2.1, 0.07, 1.45]} />
      <meshStandardMaterial color={up ? '#1f6b46' : '#20302a'} roughness={0.6} emissive="#3cff9a" emissiveIntensity={glow * 0.5} />
    </mesh>
  )
  const soc = c?.power.socPct ?? 70
  const part = (() => {
    switch (k) {
      case 'battery':
        return (
          <group position={[0, 0.25, 0]}>
            <mesh>
              <boxGeometry args={[1.7, 0.42, 1.1]} />
              <meshStandardMaterial color="#1e4fa8" transparent opacity={0.55} />
            </mesh>
            <mesh position={[-0.85 + (1.7 * soc) / 200, 0, 0]}>
              <boxGeometry args={[(1.7 * soc) / 100, 0.36, 1.0]} />
              <meshStandardMaterial color={soc > 40 ? '#18d86b' : soc > 20 ? '#ffc400' : '#e53935'} emissive={soc > 40 ? '#18d86b' : '#ffc400'} emissiveIntensity={0.4} />
            </mesh>
          </group>
        )
      case 'charge':
        return (
          <group position={[0, 0.16, 0]}>
            {Array.from({ length: 7 }, (_, i) => (
              <mesh key={i} position={[-0.6 + i * 0.2, 0.1, 0]}>
                <boxGeometry args={[0.05, 0.28, 0.9]} />
                <meshStandardMaterial color="#b8c2cc" metalness={0.7} roughness={0.3} />
              </mesh>
            ))}
            <Led position={[0.75, 0.05, 0.45]} color={COLOR.power} on={(c?.power.solarW ?? 0) > 0.05} />
          </group>
        )
      case 'power':
        return (
          <group position={[0, 0.12, 0]}>
            {[-0.5, 0, 0.5].map((dx) => (
              <mesh key={dx} position={[dx, 0.08, 0]}>
                <cylinderGeometry args={[0.17, 0.17, 0.2, 16]} />
                <meshStandardMaterial color="#30353b" />
              </mesh>
            ))}
            <Led position={[0.8, 0.02, 0.5]} color={COLOR.power} on={up} />
          </group>
        )
      case 'signal': {
        const lamp = c?.output.lamp ?? 'red'
        return (
          <group position={[0, 0.14, 0]}>
            {(['red', 'yellow', 'green'] as const).map((l, i) => (
              <group key={l} position={[-0.55 + i * 0.55, 0, 0]}>
                <mesh>
                  <boxGeometry args={[0.4, 0.24, 0.5]} />
                  <meshStandardMaterial color="#dfe4ea" />
                </mesh>
                <Led position={[0, 0.17, 0.15]} color={LAMP_COLOR[l]} on={up && (lamp === l || (l === 'yellow' && lamp === 'flash-yellow'))} blink={l === 'yellow' && lamp === 'flash-yellow'} />
              </group>
            ))}
          </group>
        )
      }
      case 'mcu':
        return (
          <group position={[0, 0.08, 0]}>
            <mesh>
              <boxGeometry args={[0.6, 0.08, 0.6]} />
              <meshStandardMaterial color="#15181c" />
            </mesh>
            <Led position={[0.7, 0.02, 0.45]} color="#18d86b" on={up} blink={up} />
          </group>
        )
      case 'camera':
        return (
          <group position={[0, 0.1, 0]}>
            <mesh>
              <boxGeometry args={[0.9, 0.1, 0.25]} />
              <meshStandardMaterial color="#e7d9b0" />
            </mesh>
            <mesh position={[0, 0.02, 0.4]}>
              <boxGeometry args={[0.8, 0.02, 0.5]} />
              <meshStandardMaterial color="#d8a24a" />
            </mesh>
            <Led position={[0.7, 0.03, -0.45]} color={COLOR.camera} on={!!c && ['awake', 'capturing', 'uploading', 'detecting', 'confirmed'].includes(c.camera)} blink={c?.camera === 'capturing'} />
          </group>
        )
      case 'radio':
        return (
          <group position={[0, 0.12, 0]}>
            <mesh>
              <boxGeometry args={[0.8, 0.16, 0.7]} />
              <meshStandardMaterial color="#c3cad3" metalness={0.8} roughness={0.25} />
            </mesh>
            <Led position={[0.7, 0.0, 0.45]} color="#00e0f0" on={c?.radio === 'tx'} />
          </group>
        )
      case 'antenna':
        return (
          <group position={[0.6, 0.05, 0]}>
            <mesh position={[0, 0.55, 0]}>
              <cylinderGeometry args={[0.035, 0.05, 1.1, 10]} />
              <meshStandardMaterial color="#c9d2dd" metalness={0.6} />
            </mesh>
            <mesh position={[0, 1.12, 0]}>
              <sphereGeometry args={[0.09, 12, 12]} />
              <meshStandardMaterial color="#00c3d6" emissive="#00c3d6" emissiveIntensity={up ? 1.2 : 0} />
            </mesh>
          </group>
        )
    }
  })()
  return (
    <group {...sel}>
      {board}
      {part}
    </group>
  )
}

export function FieldPlatform({ frame, fieldId, open }: { frame: HardwareFrame | null; fieldId: string; open: boolean }) {
  const scene = useScene()
  const c = frame?.controllers.find((k) => k.id === fieldId)
  const solarSel = useSelectable('solar')
  const solarGlow = useHighlight('solar')
  const eyeSel = useSelectable('eye')
  const camSel = useSelectable('eye')
  const eyeGlow = useHighlight('eye')
  const eyeCore = useRef<THREE.MeshStandardMaterial>(null)
  const busy = !!frame?.eye.activeJunction
  useFrame(({ clock }) => {
    if (eyeCore.current) eyeCore.current.emissiveIntensity = busy ? 1.2 + Math.sin(clock.elapsedTime * 8) * 0.8 : 0.4
  })
  const sun = (c?.power.solarW ?? frame?.solar.solarW ?? 0) > 0.05
  const up = c?.up ?? true
  const camOn = !!c && ['awake', 'capturing', 'uploading', 'detecting', 'confirmed'].includes(c.camera)
  const uploading = c?.camera === 'uploading' || c?.camera === 'capturing'

  const panelToUnit = useMemo(() => polyline([[SOLAR_PANEL[0] + 1.6, DUT.top + 0.35, SOLAR_PANEL[2] + 0.6], [FIELD_UNIT[0] - 3.0, DUT.top + 0.3, FIELD_UNIT[2] + 0.4], [FIELD_UNIT[0] - 1.4, BASE_Y + 0.6, FIELD_UNIT[2]]]), [])
  const unitToCamera = useMemo(() => arc([FIELD_UNIT[0] + 1.3, BASE_Y + 0.8, FIELD_UNIT[2] - 0.5], [FIELD_CAMERA[0], DUT.top + 2.6, FIELD_CAMERA[2]], 1.0), [])
  const cameraToEye = useMemo(() => arc([FIELD_CAMERA[0] + 0.3, DUT.top + 2.8, FIELD_CAMERA[2]], [EYE[0] - 1.1, DUT.top + 1.3, EYE[2]], 1.4), [])
  const eyeToServer = useMemo(() => packetCurve('eye', 'server', 'server'), [])
  const lastDet = frame?.eye.lastDetection
  const detRecent = !!lastDet && !!frame && frame.storyS - lastDet.atS < 15

  const panelTexture = useMemo(() => {
    const cv = document.createElement('canvas')
    cv.width = 256
    cv.height = 160
    const g = cv.getContext('2d')!
    g.fillStyle = '#163a7a'
    g.fillRect(0, 0, 256, 160)
    g.strokeStyle = '#8fb3ff'
    g.lineWidth = 2
    for (let x = 0; x <= 256; x += 32) {
      g.beginPath()
      g.moveTo(x, 0)
      g.lineTo(x, 160)
      g.stroke()
    }
    for (let y = 0; y <= 160; y += 40) {
      g.beginPath()
      g.moveTo(0, y)
      g.lineTo(256, y)
      g.stroke()
    }
    const t = new THREE.CanvasTexture(cv)
    t.colorSpace = THREE.SRGBColorSpace
    return t
  }, [])

  const title: Vec3 = [DUT.center[0] + DUT.size[0] / 2 - 6, DUT.top - 0.2, DUT.center[2] + DUT.size[2] / 2 + 1.8]
  return (
    <group>
      <Platform center={DUT.center} size={DUT.size} kind="dut" onClick={() => scene.select('field')} />
      {/* solar panel */}
      <group {...solarSel}>
        {[-1, 1].map((dx) => (
          <mesh key={dx} position={[SOLAR_PANEL[0] + dx * 1.2, DUT.top + 0.6, SOLAR_PANEL[2]]}>
            <cylinderGeometry args={[0.06, 0.06, 1.2, 8]} />
            <meshStandardMaterial color="#9aa5b1" />
          </mesh>
        ))}
        <mesh position={[SOLAR_PANEL[0], DUT.top + 1.35, SOLAR_PANEL[2]]} rotation={[-0.75, 0, 0]} castShadow>
          <boxGeometry args={[3.2, 2.0, 0.08]} />
          <meshStandardMaterial map={panelTexture} roughness={0.15} metalness={0.5} emissive="#f2a900" emissiveIntensity={solarGlow + (sun ? 0.08 : 0)} />
        </mesh>
      </group>
      <Label position={[SOLAR_PANEL[0], DUT.top + 3.4, SOLAR_PANEL[2]]} title="Solar Power Subsystem" sub={c ? `Panel ${c.power.solarW.toFixed(1)} W · battery ${c.power.socPct.toFixed(0)}% · load ${c.power.loadW.toFixed(2)} W` : 'Panel → charge controller → battery → controller'} size="lg" />
      {scene.show.power ? <FlowLine curve={panelToUnit} color={COLOR.power} radius={0.06} active={sun} dots={5} speed={0.45} /> : null}

      {/* the exploded controller */}
      <ExplodedUnit id={fieldId} c={c} open={open} />
      <Label position={[FIELD_UNIT[0], BASE_Y + (open ? 9.4 : 2.6), FIELD_UNIT[2]]} title={`${fieldId} field controller · ${JUNCTION_LABEL[fieldId]}`} sub={open ? 'Exploded view · click a module' : 'Click "Explode" or a junction to open it'} tone={up ? 'dark' : 'fail'} size="lg" />

      {/* camera on its mast */}
      <group {...camSel}>
        <mesh position={[FIELD_CAMERA[0], DUT.top + 1.3, FIELD_CAMERA[2]]}>
          <cylinderGeometry args={[0.07, 0.09, 2.6, 10]} />
          <meshStandardMaterial color="#8a96a4" />
        </mesh>
        <group position={[FIELD_CAMERA[0], DUT.top + 2.75, FIELD_CAMERA[2]]} rotation={[0, -0.6, 0]}>
          <RoundedBox args={[0.9, 0.5, 0.5]} radius={0.06}>
            <meshStandardMaterial color={up ? '#eef1f5' : '#3a3f45'} />
          </RoundedBox>
          <mesh position={[0, 0, 0.27]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.15, 0.15, 0.08, 20]} />
            <meshStandardMaterial color="#111" emissive={COLOR.camera} emissiveIntensity={camOn ? 0.9 : 0} />
          </mesh>
        </group>
      </group>
      {scene.show.camera ? (
        <>
          <FlowLine curve={unitToCamera} color={COLOR.camera} radius={0.035} active={up} dots={camOn ? 2 : 0} speed={0.5} opacity={0.6} />
          <FlowLine curve={cameraToEye} color={COLOR.camera} radius={0.06} active={uploading} dots={uploading ? 5 : 0} speed={0.8} />
          <FlowLine curve={eyeToServer} color="#ad1457" radius={0.035} active={detRecent} dots={detRecent ? 3 : 0} speed={0.25} opacity={0.5} />
        </>
      ) : null}
      <Label position={[FIELD_CAMERA[0] + 0.6, DUT.top + 4.4, FIELD_CAMERA[2]]} title="Junction camera" sub={c ? (c.camera === 'unavailable' ? 'UNAVAILABLE · controller down' : c.camera) : 'sleep'} tone={c?.camera === 'unavailable' ? 'fail' : 'dark'} size="sm" />

      {/* Dr Darwin Eye */}
      <group {...eyeSel}>
        <RoundedBox args={[2.2, 1.6, 2.0]} radius={0.12} position={[EYE[0], DUT.top + 0.8, EYE[2]]} castShadow>
          <meshStandardMaterial color="#2a1d33" roughness={0.4} metalness={0.4} emissive="#d81b8a" emissiveIntensity={eyeGlow * 0.6} />
        </RoundedBox>
        <mesh position={[EYE[0], DUT.top + 1.0, EYE[2] + 1.01]}>
          <circleGeometry args={[0.45, 32]} />
          <meshStandardMaterial ref={eyeCore} color="#ffd1ec" emissive="#ff2fa8" emissiveIntensity={0.4} />
        </mesh>
        <mesh position={[EYE[0], DUT.top + 1.0, EYE[2] + 1.02]}>
          <circleGeometry args={[0.18, 24]} />
          <meshBasicMaterial color="#1a0f1f" />
        </mesh>
      </group>
      <Label
        position={[EYE[0], DUT.top + 2.6, EYE[2]]}
        title="Dr Darwin Eye"
        sub={busy ? `Detecting at ${frame?.eye.activeJunction} (SIMULATED)` : lastDet ? `Last: ambulance confirmed at ${lastDet.signalId} (SIMULATED)` : 'Image capture → AI detection → result to server'}
        tone={busy ? 'ok' : 'dark'}
        size="lg"
      />
      <Label position={title} title="Field Hardware Under Test" size="xl" />
    </group>
  )
}
