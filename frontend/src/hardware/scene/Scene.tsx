/** The 3D engineering workspace: a white canvas, the platforms and blocks, connections and packets, and the camera rig. */
import { ContactShadows, Grid, OrbitControls } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import * as THREE from 'three'
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib'
import type { HardwareFrame, Packet } from '../../services/hardware'
import type { StoryClock } from '../useHardwareLink'
import { GpsDevice, JunctionController, Road, ServerRack, SignalIO } from './blocks'
import { FieldPlatform } from './field'
import { DEFAULT_CAMERA, MAIN, SIGNAL_IDS, focusPoint } from './layout'
import { InputOutputSweeps, LoraNetwork, Packets, ServerLinks, SignalChannels } from './network'
import { Platform, SceneContext, type ConnectionGroup, type SceneApi } from './parts'

export type FlyRequest = { id: string; nonce: number } | null

function CameraRig({ fly }: { fly: FlyRequest }) {
  const controls = useThree((s) => s.controls) as unknown as OrbitControlsImpl | null
  const camera = useThree((s) => s.camera)
  const goal = useRef<{ pos: THREE.Vector3; target: THREE.Vector3 } | null>(null)
  useEffect(() => {
    if (!fly || !controls) return
    if (fly.id === 'home') {
      goal.current = { pos: new THREE.Vector3(...DEFAULT_CAMERA.position), target: new THREE.Vector3(...DEFAULT_CAMERA.target) }
      return
    }
    const f = focusPoint(fly.id)
    const target = new THREE.Vector3(...f.target)
    const dir = camera.position.clone().sub(controls.target).normalize()
    goal.current = { pos: target.clone().addScaledVector(dir, f.distance), target }
  }, [fly, controls, camera])
  useEffect(() => {
    if (!controls) return
    // Any drag or zoom by hand stops a fly-to.
    const stop = () => (goal.current = null)
    controls.addEventListener('start', stop)
    return () => controls.removeEventListener('start', stop)
  }, [controls])
  useFrame((_, dt) => {
    const g = goal.current
    if (!g || !controls) return
    const k = Math.min(1, dt * 3.2)
    camera.position.lerp(g.pos, k)
    controls.target.lerp(g.target, k)
    controls.update()
    if (camera.position.distanceTo(g.pos) < 0.05 && controls.target.distanceTo(g.target) < 0.05) goal.current = null
  })
  return null
}

export type SceneProps = {
  frame: HardwareFrame | null
  signalsM: number[]
  packets: RefObject<Map<string, Packet>>
  clock: RefObject<StoryClock>
  selected: string | null
  onSelect: (id: string | null) => void
  show: Record<ConnectionGroup, boolean>
  fieldId: string
  explode: boolean
  fly: FlyRequest
  onFocus: (id: string) => void
  portal: RefObject<HTMLElement | null>
}

export function HardwareScene(p: SceneProps) {
  const [hovered, setHovered] = useState<string | null>(null)
  const api = useMemo<SceneApi>(
    () => ({ selected: p.selected, select: p.onSelect, focus: p.onFocus, hovered, setHovered, clock: p.clock, show: p.show, portal: p.portal }),
    [p.selected, p.onSelect, p.onFocus, hovered, p.clock, p.show, p.portal],
  )
  const byId = (id: string) => p.frame?.controllers.find((c) => c.id === id)
  return (
    <Canvas
      shadows
      dpr={[1, 2]}
      camera={{ position: DEFAULT_CAMERA.position, fov: DEFAULT_CAMERA.fov, near: 0.5, far: 400 }}
      gl={{ antialias: true, preserveDrawingBuffer: true }}
      onPointerMissed={() => p.onSelect(null)}
      onCreated={({ gl }) => gl.setClearColor('#ffffff')}
    >
      <SceneContext.Provider value={api}>
        <hemisphereLight args={['#ffffff', '#c9d6e6', 1.1]} />
        <directionalLight position={[-14, 30, 18]} intensity={1.6} castShadow shadow-mapSize={[2048, 2048]} shadow-camera-left={-40} shadow-camera-right={40} shadow-camera-top={30} shadow-camera-bottom={-30} />
        <directionalLight position={[25, 12, -20]} intensity={0.45} />
        <Grid position={[0, -2.52, 6]} args={[140, 140]} cellSize={1} cellThickness={0.5} cellColor="#e7ecf2" sectionSize={5} sectionThickness={0.9} sectionColor="#d3dbe5" fadeDistance={110} fadeStrength={1.4} infiniteGrid />
        <ContactShadows position={[0, -2.5, 6]} scale={80} far={8} blur={2.4} opacity={0.35} resolution={1024} />

        <Platform center={MAIN.center} size={MAIN.size} kind="main" onClick={() => p.onSelect(null)} />
        <ServerRack frame={p.frame} />
        {SIGNAL_IDS.map((id) => (
          <JunctionController key={id} id={id} c={byId(id)} />
        ))}
        <Road frame={p.frame} signalsM={p.signalsM} />
        <LoraNetwork frame={p.frame} />
        <ServerLinks frame={p.frame} />
        <SignalChannels frame={p.frame} />
        <InputOutputSweeps frame={p.frame} />
        <SignalIO frame={p.frame} />
        <GpsDevice frame={p.frame} />
        <FieldPlatform frame={p.frame} fieldId={p.fieldId} open={p.explode} />
        <Packets packets={p.packets} />

        <OrbitControls
          makeDefault
          target={DEFAULT_CAMERA.target}
          enableDamping
          dampingFactor={0.08}
          minDistance={6}
          maxDistance={140}
          maxPolarAngle={Math.PI / 2.05}
          mouseButtons={{ LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN }}
        />
        <CameraRig fly={p.fly} />
      </SceneContext.Provider>
    </Canvas>
  )
}
