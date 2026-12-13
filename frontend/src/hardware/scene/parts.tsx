/** Shared pieces of the scene: selection, labels, platforms, ribbon arrows and flow lines. */
import { Html } from '@react-three/drei'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react'
import * as THREE from 'three'
import type { StoryClock } from '../useHardwareLink'
import type { Vec3 } from './layout'

// ---------- selection ----------

export type SceneApi = {
  selected: string | null
  select: (id: string | null) => void
  focus: (id: string) => void
  hovered: string | null
  setHovered: (id: string | null) => void
  clock: RefObject<StoryClock>
  show: Record<ConnectionGroup, boolean>
  /** The element the in-scene labels are drawn into (stable from the first render). */
  portal: RefObject<HTMLElement | null>
}
export type ConnectionGroup = 'gps' | 'server' | 'lora' | 'camera' | 'power' | 'signal'

export const SceneContext = createContext<SceneApi | null>(null)
export function useScene(): SceneApi {
  const c = useContext(SceneContext)
  if (!c) throw new Error('useScene outside the scene')
  return c
}

/** Click selects, double-click focuses, hover shows a pointer. */
export function useSelectable(id: string) {
  const s = useScene()
  return {
    onClick: (e: ThreeEvent<MouseEvent>) => {
      e.stopPropagation()
      s.select(id)
    },
    onDoubleClick: (e: ThreeEvent<MouseEvent>) => {
      e.stopPropagation()
      s.select(id)
      s.focus(id)
    },
    onPointerOver: (e: ThreeEvent<PointerEvent>) => {
      e.stopPropagation()
      s.setHovered(id)
      document.body.style.cursor = 'pointer'
    },
    onPointerOut: () => {
      s.setHovered(null)
      document.body.style.cursor = ''
    },
  }
}

/** How strongly a block glows: selected, hovered or neither. */
export function useHighlight(id: string): number {
  const s = useScene()
  return s.selected === id ? 0.55 : s.hovered === id ? 0.3 : 0
}

// ---------- labels ----------

/**
 * An HTML label pinned to a point in the scene. It scales with distance like a 3D object, but
 * only between a floor and a ceiling, so it stays readable in the overview and in close-ups.
 */
function PinnedHtml({ position, children, zIndex = 10 }: { position: Vec3; children: ReactNode; zIndex?: number }) {
  const { portal } = useScene()
  const box = useRef<HTMLDivElement>(null)
  const at = useMemo(() => new THREE.Vector3(...position), [position])
  useFrame(({ camera }) => {
    const el = box.current
    if (!el) return
    const s = Math.max(0.5, Math.min(1.1, 56 / camera.position.distanceTo(at)))
    el.style.transform = `scale(${s.toFixed(3)})`
  })
  return (
    <Html portal={portal as RefObject<HTMLElement>} position={position} center zIndexRange={[zIndex, 0]} style={{ pointerEvents: 'none' }}>
      <div ref={box} style={{ transformOrigin: 'center center' }}>
        {children}
      </div>
    </Html>
  )
}

export function Label({ position, title, sub, tone = 'dark', size = 'md', leader = 0, align = 'center' }: { position: Vec3; title: string; sub?: string; tone?: 'dark' | 'light' | 'warn' | 'fail' | 'ok'; size?: 'sm' | 'md' | 'lg' | 'xl'; leader?: number; align?: 'center' | 'left' | 'right' }) {
  return (
    <PinnedHtml position={position}>
      <div className={`hw-label hw-label-${tone} hw-label-${size} hw-label-align-${align}`}>
        {title ? <div className="hw-label-title">{title}</div> : null}
        {sub ? <div className="hw-label-sub">{sub}</div> : null}
        {leader ? <div className="hw-label-leader" style={{ height: leader }} /> : null}
      </div>
    </PinnedHtml>
  )
}

// ---------- platforms ----------

function platformTexture(from: string, to: string, lines: string, traces: boolean): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = 1024
  c.height = 512
  const g = c.getContext('2d')!
  const grad = g.createLinearGradient(0, 512, 1024, 0)
  grad.addColorStop(0, from)
  grad.addColorStop(1, to)
  g.fillStyle = grad
  g.fillRect(0, 0, 1024, 512)
  g.strokeStyle = lines
  g.lineWidth = 1
  for (let x = 0; x <= 1024; x += 32) {
    g.beginPath()
    g.moveTo(x, 0)
    g.lineTo(x, 512)
    g.stroke()
  }
  for (let y = 0; y <= 512; y += 32) {
    g.beginPath()
    g.moveTo(0, y)
    g.lineTo(1024, y)
    g.stroke()
  }
  if (traces) {
    // Faint circuit traces, as on the reference platform.
    g.strokeStyle = 'rgba(255,255,255,0.22)'
    g.lineWidth = 3
    let seed = 7
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    for (let i = 0; i < 26; i++) {
      let x = rnd() * 1024
      let y = rnd() * 512
      g.beginPath()
      g.moveTo(x, y)
      for (let k = 0; k < 4; k++) {
        if (k % 2) x += (rnd() - 0.5) * 260
        else y += (rnd() - 0.5) * 160
        g.lineTo(x, y)
      }
      g.stroke()
      g.fillStyle = 'rgba(255,255,255,0.35)'
      g.beginPath()
      g.arc(x, y, 5, 0, Math.PI * 2)
      g.fill()
    }
  }
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  return t
}

export function Platform({ center, size, kind, onClick }: { center: Vec3; size: Vec3; kind: 'main' | 'dut' | 'pad'; onClick?: () => void }) {
  const materials = useMemo(() => {
    const top =
      kind === 'main'
        ? platformTexture('#0b4f9e', '#3cb0ec', 'rgba(255,255,255,0.07)', true)
        : platformTexture('#e6ebf1', '#f6f8fb', 'rgba(30,60,100,0.06)', false)
    const side = new THREE.MeshStandardMaterial({ color: kind === 'main' ? '#0a3f80' : '#c9d2dd', roughness: 0.6 })
    const face = new THREE.MeshStandardMaterial({ map: top, roughness: kind === 'main' ? 0.35 : 0.8, metalness: kind === 'main' ? 0.1 : 0 })
    return [side, side, face, side, side, side]
  }, [kind])
  return (
    <mesh position={center} material={materials} receiveShadow onClick={onClick}>
      <boxGeometry args={size} />
    </mesh>
  )
}

// ---------- ribbon arrows (the reference's wide "inputs" / "outputs" sweeps) ----------

function stripeTexture(color: string): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = 128
  c.height = 64
  const g = c.getContext('2d')!
  g.fillStyle = color
  g.fillRect(0, 0, 128, 64)
  g.strokeStyle = 'rgba(255,255,255,0.45)'
  g.lineWidth = 10
  g.beginPath()
  g.moveTo(30, 6)
  g.lineTo(70, 32)
  g.lineTo(30, 58)
  g.stroke()
  const t = new THREE.CanvasTexture(c)
  t.wrapS = THREE.RepeatWrapping
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

/** A wide flat arrow along points, with chevrons flowing towards the head while active. */
export function Ribbon({ points, width, color, label, active, labelAt = 0.5 }: { points: Vec3[]; width: number; color: string; label: string; active: boolean; labelAt?: number }) {
  const texture = useMemo(() => stripeTexture(color), [color])
  const flow = useRef(texture)
  useEffect(() => {
    flow.current = texture
  }, [texture])
  const { geometry, labelPos, head } = useMemo(() => {
    const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)))
    const n = 80
    const len = curve.getLength()
    const pos: number[] = []
    const uv: number[] = []
    const idx: number[] = []
    const up = new THREE.Vector3(0, 1, 0)
    const bodyEnd = 1 - (width * 1.3) / len
    for (let i = 0; i <= n; i++) {
      const u = (i / n) * bodyEnd
      const p = curve.getPointAt(u)
      const t = curve.getTangentAt(u)
      const side = new THREE.Vector3().crossVectors(t, up).normalize().multiplyScalar(width / 2)
      pos.push(p.x + side.x, p.y + side.y, p.z + side.z, p.x - side.x, p.y - side.y, p.z - side.z)
      uv.push((u * len) / (width * 1.2), 0, (u * len) / (width * 1.2), 1)
      if (i < n) {
        const k = i * 2
        idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2)
      }
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    g.setIndex(idx)
    g.computeVertexNormals()
    // Arrow head.
    const base = curve.getPointAt(bodyEnd)
    const tip = curve.getPointAt(1)
    const tb = curve.getTangentAt(bodyEnd)
    const sb = new THREE.Vector3().crossVectors(tb, up).normalize().multiplyScalar(width)
    const h = new THREE.BufferGeometry()
    h.setAttribute('position', new THREE.Float32BufferAttribute([base.x + sb.x, base.y + sb.y, base.z + sb.z, base.x - sb.x, base.y - sb.y, base.z - sb.z, tip.x, tip.y, tip.z], 3))
    h.setIndex([0, 1, 2])
    h.computeVertexNormals()
    const lp = curve.getPointAt(labelAt)
    return { geometry: g, labelPos: [lp.x, lp.y + 0.15, lp.z] as Vec3, head: h }
  }, [points, width, labelAt])
  useFrame((_, dt) => {
    if (active) flow.current.offset.x -= dt * 0.9
  })
  return (
    <group>
      <mesh geometry={geometry}>
        <meshBasicMaterial map={texture} transparent opacity={active ? 0.85 : 0.35} side={THREE.DoubleSide} depthWrite={false} />
      </mesh>
      <mesh geometry={head}>
        <meshBasicMaterial color={color} transparent opacity={active ? 0.9 : 0.4} side={THREE.DoubleSide} depthWrite={false} />
      </mesh>
      <PinnedHtml position={labelPos} zIndex={5}>
        <div className="hw-ribbon-label">{label}</div>
      </PinnedHtml>
    </group>
  )
}

// ---------- flow lines (connections with direction and moving dots) ----------

export function FlowLine({
  curve,
  color,
  radius = 0.05,
  active = true,
  dots = 3,
  speed = 0.35,
  arrow = true,
  dashed = false,
  opacity = 0.9,
  children,
}: {
  curve: THREE.Curve<THREE.Vector3>
  color: string
  radius?: number
  active?: boolean
  dots?: number
  speed?: number
  arrow?: boolean
  dashed?: boolean
  opacity?: number
  children?: ReactNode
}) {
  const tube = useMemo(() => new THREE.TubeGeometry(curve, 64, radius, 8, false), [curve, radius])
  const head = useMemo(() => {
    const end = curve.getPointAt(1)
    const t = curve.getTangentAt(0.985)
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), t)
    return { position: end.clone().addScaledVector(t, -radius * 3), quaternion: q }
  }, [curve, radius])
  const dotRefs = useRef<(THREE.Mesh | null)[]>([])
  useFrame(({ clock }) => {
    for (let i = 0; i < dots; i++) {
      const m = dotRefs.current[i]
      if (!m) continue
      m.visible = active
      if (!active) continue
      const u = (clock.elapsedTime * speed + i / dots) % 1
      m.position.copy(curve.getPointAt(u))
    }
  })
  const col = active ? color : '#9aa5b1'
  return (
    <group>
      <mesh geometry={tube}>
        <meshStandardMaterial color={col} emissive={col} emissiveIntensity={active ? 0.35 : 0} transparent opacity={active ? opacity : 0.35} wireframe={dashed && !active} />
      </mesh>
      {arrow ? (
        <mesh position={head.position} quaternion={head.quaternion}>
          <coneGeometry args={[radius * 3.2, radius * 8, 12]} />
          <meshStandardMaterial color={col} emissive={col} emissiveIntensity={active ? 0.35 : 0} transparent opacity={active ? 1 : 0.4} />
        </mesh>
      ) : null}
      {Array.from({ length: dots }, (_, i) => (
        <mesh key={i} ref={(m) => void (dotRefs.current[i] = m)}>
          <sphereGeometry args={[radius * 2.2, 10, 10]} />
          <meshBasicMaterial color={color} />
        </mesh>
      ))}
      {children}
    </group>
  )
}

/** A simple curved path between two points, lifted by `lift`. */
export function arc(a: Vec3, b: Vec3, lift: number): THREE.QuadraticBezierCurve3 {
  const va = new THREE.Vector3(...a)
  const vb = new THREE.Vector3(...b)
  const mid = va.clone().lerp(vb, 0.5)
  mid.y += lift
  return new THREE.QuadraticBezierCurve3(va, mid, vb)
}

/** A straight-ish path through points (for cables on platforms). */
export function polyline(points: Vec3[]): THREE.CatmullRomCurve3 {
  return new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), false, 'catmullrom', 0.05)
}

/** A small status LED. */
export function Led({ position, color, on = true, size = 0.09, blink = false }: { position: Vec3; color: string; on?: boolean; size?: number; blink?: boolean }) {
  const ref = useRef<THREE.MeshStandardMaterial>(null)
  useFrame(({ clock }) => {
    if (ref.current) ref.current.emissiveIntensity = on ? (blink ? (Math.sin(clock.elapsedTime * 10) > 0 ? 2.2 : 0.2) : 1.6) : 0
  })
  return (
    <mesh position={position}>
      <sphereGeometry args={[size, 12, 12]} />
      <meshStandardMaterial ref={ref} color={on ? color : '#3a414a'} emissive={color} emissiveIntensity={on ? 1.6 : 0} />
    </mesh>
  )
}
