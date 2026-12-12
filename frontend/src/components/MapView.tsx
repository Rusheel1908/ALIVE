import { useEffect, useRef } from 'react'
import { LngLatBounds, Map as MLMap, Marker, setWorkerUrl, type GeoJSONSource } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'

// Let Vite bundle MapLibre's background worker (its default path breaks under the bundler).
setWorkerUrl(maplibreWorkerUrl)
import { config } from '../config'
import { lerp, lerpAngle, sliceFrom, type LatLng } from '../lib/geo'
import type { RouteInfo, Signal } from '../types'

type Props = {
  theme: 'light' | 'dark'
  center: LatLng
  zoom?: number
  route?: RouteInfo | null
  progressAlongM?: number
  hospital?: { location: LatLng; name: string } | null
  pin?: LatLng | null
  signals?: Signal[]
  ambulance?: { position: LatLng; heading: number | null } | null
  follow?: boolean
  onUserMove?: () => void
  onMapClick?: (p: LatLng) => void
  fitToRoute?: boolean
  bottomPadding?: number
  className?: string
}

const ROUTE_SRC = 'alive-route'
const DONE_SRC = 'alive-route-done'

function colors(theme: 'light' | 'dark') {
  return theme === 'dark'
    ? { casing: '#3D101F', line: '#F5EBDD', done: '#929097' }
    : { casing: '#FFF9F0', line: '#802641', done: '#B7B3B8' }
}

function lineData(points: LatLng[]) {
  return { type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: points.map((p) => [p.lng, p.lat]) } }
}

function ensureLayers(map: MLMap, theme: 'light' | 'dark') {
  if (map.getSource(ROUTE_SRC)) return
  const c = colors(theme)
  map.addSource(DONE_SRC, { type: 'geojson', data: lineData([]) })
  map.addSource(ROUTE_SRC, { type: 'geojson', data: lineData([]) })
  map.addLayer({ id: 'alive-done', type: 'line', source: DONE_SRC, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': c.done, 'line-width': 6, 'line-opacity': 0.7 } })
  map.addLayer({ id: 'alive-casing', type: 'line', source: ROUTE_SRC, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': c.casing, 'line-width': 11 } })
  map.addLayer({ id: 'alive-line', type: 'line', source: ROUTE_SRC, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': c.line, 'line-width': 6 } })
}

function ambulanceElement() {
  const el = document.createElement('div')
  el.className = 'amb-marker'
  el.innerHTML = `
    <div class="amb-halo"></div>
    <svg viewBox="0 0 40 64" width="30" height="48" aria-label="Ambulance">
      <defs>
        <linearGradient id="amb-body" x1="0" x2="1">
          <stop offset="0" stop-color="#E9E4DC"/><stop offset=".5" stop-color="#FFFFFF"/><stop offset="1" stop-color="#D9D3CA"/>
        </linearGradient>
      </defs>
      <rect x="4" y="3" width="32" height="58" rx="7" fill="#101010" opacity=".25" transform="translate(1.5 2)"/>
      <rect x="4" y="3" width="32" height="58" rx="7" fill="url(#amb-body)" stroke="#641B32" stroke-width="1.5"/>
      <rect x="8" y="6" width="24" height="10" rx="3" fill="#3D4A5C"/>
      <rect x="9" y="19" width="22" height="4" rx="2" fill="#F52235"/>
      <rect x="9" y="19" width="11" height="4" rx="2" fill="#2F6BFF" class="amb-light"/>
      <path d="M17 32h6v6h6v6h-6v6h-6v-6h-6v-6h6z" fill="#F52235"/>
      <rect x="8" y="54" width="24" height="4" rx="2" fill="#802641"/>
    </svg>`
  return el
}

function signalElement(s: Signal) {
  const el = document.createElement('div')
  el.className = 'sig-marker'
  update(el, s)
  return el
}

function update(el: HTMLElement, s: Signal) {
  const green = s.state === 'green_confirmed' && s.verified
  el.dataset.state = green ? 'green' : s.state === 'passed' ? 'passed' : s.state === 'waiting' ? 'waiting' : 'requested'
  el.title = s.name
}

export function MapView(props: Props) {
  const { theme, center, zoom = 14, route, progressAlongM = 0, hospital, pin, signals, ambulance, follow, onUserMove, onMapClick, fitToRoute, bottomPadding = 0, className = '' } = props
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MLMap | null>(null)
  const themeRef = useRef(theme)
  const ambMarker = useRef<Marker | null>(null)
  const ambShown = useRef<{ p: LatLng; h: number } | null>(null)
  const anim = useRef<number | null>(null)
  const hospitalMarker = useRef<Marker | null>(null)
  const pinMarker = useRef<Marker | null>(null)
  const sigMarkers = useRef(new Map<string, { m: Marker; el: HTMLElement }>())
  const latest = useRef({ route, progressAlongM, onMapClick, onUserMove, follow, bottomPadding })
  latest.current = { route, progressAlongM, onMapClick, onUserMove, follow, bottomPadding }

  const drawRoute = () => {
    const map = mapRef.current
    if (!map || !map.getSource(ROUTE_SRC)) return
    const { route: r, progressAlongM: along } = latest.current
    const remaining = r ? sliceFrom(r.geometry, r.cumulative, along) : []
    const done = r && along > 0 ? r.geometry.filter((_, i) => r.cumulative[i] <= along).concat(remaining.slice(0, 1)) : []
    ;(map.getSource(ROUTE_SRC) as GeoJSONSource).setData(lineData(remaining))
    ;(map.getSource(DONE_SRC) as GeoJSONSource).setData(lineData(done))
  }

  // Create the map once.
  useEffect(() => {
    if (!container.current) return
    const map = new MLMap({
      container: container.current,
      style: theme === 'dark' ? config.mapStyleDark : config.mapStyleLight,
      center: [center.lng, center.lat],
      zoom,
      attributionControl: { compact: true },
    })
    mapRef.current = map
    map.on('style.load', () => {
      ensureLayers(map, themeRef.current)
      drawRoute()
    })
    map.on('click', (e) => latest.current.onMapClick?.({ lat: e.lngLat.lat, lng: e.lngLat.lng }))
    map.on('dragstart', (e) => {
      if ((e as { originalEvent?: Event }).originalEvent) latest.current.onUserMove?.()
    })
    return () => {
      if (anim.current) cancelAnimationFrame(anim.current)
      map.remove()
      mapRef.current = null
      ambMarker.current = null
      hospitalMarker.current = null
      pinMarker.current = null
      sigMarkers.current.clear()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Day / night map style.
  useEffect(() => {
    const map = mapRef.current
    if (!map || themeRef.current === theme) return
    themeRef.current = theme
    map.setStyle(theme === 'dark' ? config.mapStyleDark : config.mapStyleLight)
  }, [theme])

  // Route line.
  useEffect(() => {
    drawRoute()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route, progressAlongM])

  // Fit the whole route on screen (route preview).
  useEffect(() => {
    const map = mapRef.current
    if (!map || !route || !fitToRoute || route.geometry.length < 2) return
    const b = new LngLatBounds()
    route.geometry.forEach((p) => b.extend([p.lng, p.lat]))
    map.fitBounds(b, { padding: { top: 90, bottom: 60 + bottomPadding, left: 40, right: 40 }, duration: 700 })
  }, [route, fitToRoute, bottomPadding])

  // Hospital marker.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (!hospital) {
      hospitalMarker.current?.remove()
      hospitalMarker.current = null
      return
    }
    if (!hospitalMarker.current) {
      const el = document.createElement('div')
      el.className = 'hosp-marker'
      el.innerHTML = '<div class="hosp-pin"><span>H</span></div>'
      hospitalMarker.current = new Marker({ element: el, anchor: 'bottom' }).setLngLat([hospital.location.lng, hospital.location.lat]).addTo(map)
    }
    hospitalMarker.current.setLngLat([hospital.location.lng, hospital.location.lat])
    hospitalMarker.current.getElement().title = hospital.name
  }, [hospital])

  // Dropped pin (choosing a hospital on the map).
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (!pin) {
      pinMarker.current?.remove()
      pinMarker.current = null
      return
    }
    if (!pinMarker.current) pinMarker.current = new Marker({ color: '#802641' }).setLngLat([pin.lng, pin.lat]).addTo(map)
    pinMarker.current.setLngLat([pin.lng, pin.lat])
    map.easeTo({ center: [pin.lng, pin.lat], duration: 400 })
  }, [pin])

  // Signal markers.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const current = sigMarkers.current
    const ids = new Set((signals ?? []).map((s) => s.id))
    for (const [id, { m }] of current) {
      if (!ids.has(id)) {
        m.remove()
        current.delete(id)
      }
    }
    for (const s of signals ?? []) {
      const existing = current.get(s.id)
      if (existing) update(existing.el, s)
      else {
        const el = signalElement(s)
        current.set(s.id, { el, m: new Marker({ element: el }).setLngLat([s.location.lng, s.location.lat]).addTo(map) })
      }
    }
  }, [signals])

  // Ambulance marker: glides to each new GPS position and turns to the direction of travel.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (!ambulance) {
      ambMarker.current?.remove()
      ambMarker.current = null
      ambShown.current = null
      return
    }
    if (!ambMarker.current) {
      ambMarker.current = new Marker({ element: ambulanceElement(), rotationAlignment: 'map', pitchAlignment: 'map' })
        .setLngLat([ambulance.position.lng, ambulance.position.lat])
        .addTo(map)
    }
    const from = ambShown.current ?? { p: ambulance.position, h: ambulance.heading ?? 0 }
    const target = { p: ambulance.position, h: ambulance.heading ?? from.h }
    const startT = performance.now()
    const dur = 900
    if (anim.current) cancelAnimationFrame(anim.current)
    const step = (now: number) => {
      const k = Math.min(1, (now - startT) / dur)
      const p = lerp(from.p, target.p, k)
      const h = lerpAngle(from.h, target.h, k)
      ambShown.current = { p, h }
      ambMarker.current?.setLngLat([p.lng, p.lat]).setRotation(h)
      if (k < 1) anim.current = requestAnimationFrame(step)
    }
    anim.current = requestAnimationFrame(step)
    if (latest.current.follow) {
      map.easeTo({
        center: [target.p.lng, target.p.lat],
        bearing: ambulance.heading ?? map.getBearing(),
        pitch: 50,
        zoom: Math.max(map.getZoom(), 16),
        padding: { top: 0, bottom: latest.current.bottomPadding, left: 0, right: 0 },
        duration: dur,
      })
    }
  }, [ambulance])

  // Re-centre when follow mode is switched back on.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !follow || !ambShown.current) return
    const { p, h } = ambShown.current
    map.easeTo({ center: [p.lng, p.lat], bearing: h, pitch: 50, zoom: 16.5, padding: { top: 0, bottom: bottomPadding, left: 0, right: 0 }, duration: 600 })
  }, [follow, bottomPadding])

  return <div ref={container} className={`map ${className}`} />
}
