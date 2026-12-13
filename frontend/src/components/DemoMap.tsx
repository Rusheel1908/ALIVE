/**
 * The demo map in the control room: the demo route, its 5 demo signals, the ambulance, and while
 * the phone is offline the server's estimated position with an uncertainty circle (sized by
 * the server's confidence in it) and the last GPS fix. A red signal the ambulance is stopped at gets a popup with its countdown (Demo 01), and
 * small pulses show the messages between the signals (Demo 02, see signalPulses).
 * Everything on it is simulated.
 */
import { useEffect, useRef } from 'react'
import { LngLatBounds, Map as MLMap, Marker, Popup, type GeoJSONSource } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { config } from '../config'
import { ambulanceElement } from './ambulanceMarker'
import { useSignalPulses } from './signalPulses'
import { clock, type DemoEvent, type DemoFrame, type DemoRoute, type DemoSignalState, type DemoStatus } from '../services/demo'

export type Predicted = { lat: number; lng: number; radiusM: number; confidence: number; ageS: number }
export type RedTimer = { signalId: string; leftS: number; totalS: number }

type Props = {
  theme: 'light' | 'dark'
  route: DemoRoute
  frame: DemoFrame | null
  predicted: Predicted | null
  lastGps: { lat: number; lng: number } | null
  redTimer: RedTimer | null
  /** The demo's status and its events (newest first), for the messages between signals. */
  status: DemoStatus | null
  events: DemoEvent[]
}

const ROUTE = 'demo-route'
const CIRCLE = 'demo-uncertainty'

const stateLabel: Record<DemoSignalState, string> = {
  normal: 'usual cycle',
  red: 'red',
  requested: 'green requested',
  green: 'green',
  fault: 'no confirmation',
  passed: 'passed',
  restored: 'restored',
  suspected: 'suspected silent',
  out: 'out of plan',
  checking: 'checking',
  withheld: 'green withheld',
}

/** A circle as a polygon, metres around a point (flat earth, fine at city scale). */
function circle(lat: number, lng: number, radiusM: number) {
  const pts: [number, number][] = []
  const dLat = radiusM / 111_320
  const dLng = radiusM / (111_320 * Math.cos((lat * Math.PI) / 180))
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * 2 * Math.PI
    pts.push([lng + dLng * Math.cos(a), lat + dLat * Math.sin(a)])
  }
  return { type: 'Feature' as const, properties: {}, geometry: { type: 'Polygon' as const, coordinates: [pts] } }
}
const empty = { type: 'FeatureCollection' as const, features: [] }

function addLayers(map: MLMap, route: DemoRoute, theme: 'light' | 'dark') {
  if (map.getSource(ROUTE)) return
  const line = { type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: route.route.geometry.map(([la, ln]) => [ln, la]) } }
  map.addSource(ROUTE, { type: 'geojson', data: line })
  map.addSource(CIRCLE, { type: 'geojson', data: empty })
  map.addLayer({ id: 'demo-casing', type: 'line', source: ROUTE, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': theme === 'dark' ? '#3D101F' : '#FFF9F0', 'line-width': 11 } })
  map.addLayer({ id: 'demo-line', type: 'line', source: ROUTE, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': theme === 'dark' ? '#F5EBDD' : '#802641', 'line-width': 6 } })
  map.addLayer({ id: 'demo-circle-fill', type: 'fill', source: CIRCLE, paint: { 'fill-color': '#C98A2B', 'fill-opacity': 0.15 } })
  map.addLayer({ id: 'demo-circle-edge', type: 'line', source: CIRCLE, paint: { 'line-color': '#C98A2B', 'line-width': 1.5, 'line-dasharray': [2, 2] } })
}

function paintSignal(el: HTMLElement, id: string, name: string, state: DemoSignalState, via: string | null) {
  el.dataset.state = state
  el.dataset.via = via ?? ''
  el.title = `${id} ${name} (demo point): ${stateLabel[state]}${via === 'lora' ? ', over LoRa' : ''}`
}

function dot(className: string, title: string) {
  const el = document.createElement('div')
  el.className = className
  el.title = title
  return el
}

export function DemoMap({ theme, route, frame, predicted, lastGps, redTimer, status, events }: Props) {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MLMap | null>(null)
  const markers = useRef<{ signals: Map<string, HTMLElement>; amb?: Marker; predicted?: Marker; gps?: Marker; popup?: Popup }>({ signals: new Map() })
  const latest = useRef({ predicted })
  useEffect(() => {
    latest.current = { predicted }
  })

  // Messages between the signals (Demo 02): simulated, from the server's demo signal network.
  useSignalPulses({ mapRef, route, scenario: status?.scenario ?? null, state: status?.state ?? null, events, frame })

  const drawCircle = () => {
    const src = mapRef.current?.getSource(CIRCLE) as GeoJSONSource | undefined
    const p = latest.current.predicted
    src?.setData(p ? circle(p.lat, p.lng, p.radiusM) : empty)
  }

  // The map, the route and the signals: once per route and theme.
  useEffect(() => {
    if (!container.current) return
    const map = new MLMap({ container: container.current, style: theme === 'dark' ? config.mapStyleDark : config.mapStyleLight, center: [route.start.lng, route.start.lat], zoom: 14, attributionControl: { compact: true } })
    mapRef.current = map
    // Fresh markers for each new map (theme or route change).
    const m: typeof markers.current = { signals: new Map() }
    markers.current = m
    map.on('style.load', () => {
      addLayers(map, route, theme)
      drawCircle()
    })
    const b = new LngLatBounds()
    route.route.geometry.forEach(([la, ln]) => b.extend([ln, la]))
    map.fitBounds(b, { padding: 50, duration: 0 })

    for (const s of route.signals) {
      const el = document.createElement('div')
      el.className = 'demo-map-sig'
      el.dataset.state = 'normal'
      el.innerHTML = `<span class="demo-map-sig-light"></span><span class="demo-map-sig-id">${s.id}</span>`
      el.title = `${s.id} ${s.name} (demo point)`
      new Marker({ element: el }).setLngLat([s.lng, s.lat]).addTo(map)
      m.signals.set(s.id, el)
    }
    const hosp = document.createElement('div')
    hosp.className = 'hosp-marker'
    hosp.innerHTML = '<div class="hosp-pin"><span>H</span></div>'
    hosp.title = route.destination.name
    new Marker({ element: hosp, anchor: 'bottom' }).setLngLat([route.destination.lng, route.destination.lat]).addTo(map)

    return () => {
      map.remove()
      mapRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route, theme])

  // Signal states and the ambulance.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const m = markers.current
    for (const [id, el] of m.signals) {
      const st = frame?.signals.find((s) => s.id === id)
      paintSignal(el, id, route.signals.find((s) => s.id === id)?.name ?? '', st?.state ?? 'normal', st?.via ?? null)
    }
    if (!frame) {
      m.amb?.remove()
      m.amb = undefined
      return
    }
    if (!m.amb) m.amb = new Marker({ element: ambulanceElement(), rotationAlignment: 'map' }).setLngLat([frame.lng, frame.lat]).addTo(map)
    else m.amb.setLngLat([frame.lng, frame.lat])
  }, [frame, route])

  // Predicted position, uncertainty circle and last GPS fix (only while the phone is offline).
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const m = markers.current
    drawCircle()
    if (predicted) {
      if (!m.predicted) m.predicted = new Marker({ element: dot('demo-predicted', 'Predicted position (estimated)') }).setLngLat([predicted.lng, predicted.lat]).addTo(map)
      else m.predicted.setLngLat([predicted.lng, predicted.lat])
      m.predicted.getElement().title = `Estimated position: confidence ${Math.round(predicted.confidence * 100)}%, last GPS fix ${Math.round(predicted.ageS)} s old`
    } else {
      m.predicted?.remove()
      m.predicted = undefined
    }
    if (lastGps && predicted) {
      if (!m.gps) m.gps = new Marker({ element: dot('demo-last-gps', 'Last GPS fix') }).setLngLat([lastGps.lng, lastGps.lat]).addTo(map)
      else m.gps.setLngLat([lastGps.lng, lastGps.lat])
    } else {
      m.gps?.remove()
      m.gps = undefined
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [predicted, lastGps])

  // Red signal popup with its countdown.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const m = markers.current
    const sig = redTimer && route.signals.find((s) => s.id === redTimer.signalId)
    if (!redTimer || !sig) {
      m.popup?.remove()
      m.popup = undefined
      return
    }
    const html = `<div class="demo-red-pop"><strong>${sig.id} red</strong><span>${clock(redTimer.leftS)} left of ${clock(redTimer.totalS)}</span></div>`
    if (!m.popup) m.popup = new Popup({ closeButton: false, closeOnClick: false, offset: 18, className: 'demo-popup' }).setLngLat([sig.lng, sig.lat]).setHTML(html).addTo(map)
    else m.popup.setLngLat([sig.lng, sig.lat]).setHTML(html)
  }, [redTimer, route])

  return <div ref={container} className="map demo-map" />
}
