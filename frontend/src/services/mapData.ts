import { config } from '../config'
import { cumulativeDistances, haversine, projectOnLine, type LatLng } from '../lib/geo'
import type { Place, RouteInfo, Signal } from '../types'

async function fetchJson<T>(url: string, init?: RequestInit, timeoutMs = 20_000, outer?: AbortSignal): Promise<T> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  const onOuter = () => ctrl.abort()
  outer?.addEventListener('abort', onOuter)
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.json()) as T
  } finally {
    clearTimeout(timer)
    outer?.removeEventListener('abort', onOuter)
  }
}

// ---------- Overpass (OpenStreetMap data), tried on several servers in turn ----------

type OsmElement = {
  type: 'node' | 'way' | 'relation'
  id: number
  lat?: number
  lon?: number
  center?: { lat: number; lon: number }
  nodes?: number[]
  tags?: Record<string, string>
}

/**
 * Asks every configured Overpass server at once and uses the first valid answer, so one slow
 * or broken public server never holds up the driver. The other requests are then cancelled.
 */
async function overpass(query: string): Promise<OsmElement[]> {
  const ctrl = new AbortController()
  const init: RequestInit = { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(query) }
  try {
    return await Promise.any(
      config.overpassUrls.map(async (url) => {
        const data = await fetchJson<{ elements?: OsmElement[]; remark?: string }>(url, init, 30_000, ctrl.signal)
        if (!Array.isArray(data.elements) || (data.remark && /error|timed out/i.test(data.remark))) throw new Error('Bad Overpass answer')
        return data.elements
      }),
    )
  } catch {
    throw new Error('Map data unavailable')
  } finally {
    ctrl.abort()
  }
}

const hospitalCache = new Map<string, { at: number; places: Place[] }>()

// ---------- Bundled OpenStreetMap snapshot (Bengaluru) ----------
// Real OSM traffic signals and hospitals for the Bengaluru area, shipped with the app so that
// lookups there do not depend on the public Overpass servers. Outside its area, live Overpass is used.

type Bbox = [number, number, number, number] // south, west, north, east
type SignalSnapshot = { bbox: string; signals: [number, number, number, string][] }
type HospitalSnapshot = { bbox: string; hospitals: [string, string, number, number, string][] }

const snapshots = new Map<string, Promise<unknown>>()
function loadSnapshot<T>(file: string): Promise<T | null> {
  if (!snapshots.has(file)) {
    snapshots.set(
      file,
      fetch(`${import.meta.env.BASE_URL ?? '/'}data/${file}`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    )
  }
  return snapshots.get(file) as Promise<T | null>
}

const parseBbox = (s: string) => s.split(',').map(Number) as Bbox
const inside = (b: Bbox, p: LatLng) => p.lat >= b[0] && p.lng >= b[1] && p.lat <= b[2] && p.lng <= b[3]

// ---------- Hospitals ----------

function addressOf(tags: Record<string, string> = {}): string | undefined {
  const parts = [tags['addr:housenumber'], tags['addr:street'], tags['addr:suburb'] ?? tags['addr:city']].filter(Boolean)
  return parts.length ? parts.join(', ') : undefined
}

/** Real hospitals (OpenStreetMap) around a point, nearest first. */
export async function nearbyHospitals(near: LatLng, radiusM = config.nearbyHospitalRadiusM): Promise<Place[]> {
  // Cache per ~1 km cell for 15 minutes: hospitals do not move.
  const cell = `${near.lat.toFixed(2)},${near.lng.toFixed(2)},${radiusM}`
  const cached = hospitalCache.get(cell)
  if (cached && Date.now() - cached.at < 15 * 60_000) {
    return rankHospitals(cached.places.map((p) => ({ ...p, distanceM: haversine(near, p.location) })))
  }
  const snap = await loadSnapshot<HospitalSnapshot>('hospitals-blr.json')
  const places = snap && inside(parseBbox(snap.bbox), near) ? hospitalsFromSnapshot(snap, near, radiusM) : await fetchNearbyHospitals(near, radiusM)
  hospitalCache.set(cell, { at: Date.now(), places })
  return rankHospitals(places)
}

/**
 * OpenStreetMap tags many small specialty clinics as hospitals. For an ambulance they are rarely the
 * right destination, so they are listed after general hospitals (still shown, never hidden).
 */
const SPECIALTY = /clinic|laser|therap|physio|dental|dentist|\beye\b|vision|diagnos|\blab\b|scan|imaging|derma|skin|hair|ivf|fertility|ayur|homoe|homeo|siddha|unani|rehab|de-?addiction|vet(erinary)?\b|\bpet\b|wellness|polyclinic|nursing home/i

export function rankHospitals(places: Place[]): Place[] {
  const general = places.filter((p) => !SPECIALTY.test(p.name))
  const specialty = places.filter((p) => SPECIALTY.test(p.name))
  const byDistance = (x: Place, y: Place) => (x.distanceM ?? 0) - (y.distanceM ?? 0)
  return [...general.sort(byDistance), ...specialty.sort(byDistance)]
}

function hospitalsFromSnapshot(snap: HospitalSnapshot, near: LatLng, radiusM: number): Place[] {
  const seen = new Set<string>()
  const places: Place[] = []
  for (const [id, name, lat, lng, address] of snap.hospitals) {
    const location = { lat, lng }
    const distanceM = haversine(near, location)
    if (distanceM > radiusM || seen.has(name.toLowerCase())) continue
    seen.add(name.toLowerCase())
    places.push({ id: `osm-${id}`, name, address: address || undefined, location, distanceM })
  }
  return places.sort((x, y) => (x.distanceM ?? 0) - (y.distanceM ?? 0))
}

async function fetchNearbyHospitals(near: LatLng, radiusM: number): Promise<Place[]> {
  const a = `around:${radiusM},${near.lat},${near.lng}`
  const q = `[out:json][timeout:25];(node(${a})[amenity=hospital];way(${a})[amenity=hospital];relation(${a})[amenity=hospital];);out center tags;`
  const elements = await overpass(q)
  const seen = new Set<string>()
  const places: Place[] = []
  for (const el of elements) {
    const lat = el.lat ?? el.center?.lat
    const lng = el.lon ?? el.center?.lon
    const name = el.tags?.name ?? el.tags?.['name:en']
    if (lat === undefined || lng === undefined || !name) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const location = { lat, lng }
    places.push({ id: `osm-${el.type}-${el.id}`, name, address: addressOf(el.tags), location, distanceM: haversine(near, location) })
  }
  return places.sort((x, y) => (x.distanceM ?? 0) - (y.distanceM ?? 0))
}

type NominatimResult = { place_id: number; lat: string; lon: string; name?: string; display_name: string }

/** Search for any place by name (Nominatim), biased towards the driver's area. */
export async function searchPlaces(query: string, near: LatLng): Promise<Place[]> {
  const d = 0.35
  const params = new URLSearchParams({
    format: 'jsonv2',
    q: query,
    limit: '8',
    countrycodes: 'in',
    viewbox: `${near.lng - d},${near.lat + d},${near.lng + d},${near.lat - d}`,
    bounded: '0',
  })
  const results = await fetchJson<NominatimResult[]>(`${config.nominatimUrl}/search?${params}`)
  return results.map((r) => {
    const location = { lat: Number(r.lat), lng: Number(r.lon) }
    const [first, ...rest] = r.display_name.split(', ')
    return {
      id: `nom-${r.place_id}`,
      name: r.name || first,
      address: rest.slice(0, 3).join(', '),
      location,
      distanceM: haversine(near, location),
    }
  })
}

/** Name of the place at a point (used when the driver picks a hospital on the map). */
export async function reverseGeocode(p: LatLng): Promise<Place> {
  const params = new URLSearchParams({ format: 'jsonv2', lat: String(p.lat), lon: String(p.lng), zoom: '18' })
  const r = await fetchJson<NominatimResult>(`${config.nominatimUrl}/reverse?${params}`)
  const [first, ...rest] = (r.display_name ?? '').split(', ')
  return { id: `pin-${p.lat.toFixed(5)},${p.lng.toFixed(5)}`, name: r.name || first || 'Selected location', address: rest.slice(0, 3).join(', '), location: p }
}

// ---------- Routing ----------

type OsrmResponse = { code: string; routes: { distance: number; duration: number; geometry: { coordinates: [number, number][] } }[] }

/** Fastest driving route on real roads (OSRM). */
export async function getRoute(from: LatLng, to: LatLng): Promise<RouteInfo> {
  const url = `${config.osrmUrl}/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson&alternatives=false&steps=false`
  const data = await fetchJson<OsrmResponse>(url)
  const r = data.routes?.[0]
  if (data.code !== 'Ok' || !r) throw new Error('No route found')
  const geometry = r.geometry.coordinates.map(([lng, lat]) => ({ lat, lng }))
  return { geometry, cumulative: cumulativeDistances(geometry), distanceM: r.distance, durationS: r.duration, provider: 'OSRM · OpenStreetMap' }
}

// ---------- Traffic signals along a route ----------

/**
 * Finds the real traffic signals (OpenStreetMap highway=traffic_signals) that lie on the route,
 * groups the several signal nodes of one junction into a single junction, and names each
 * junction after the roads that meet there.
 */
type SignalNode = { id: number; lat: number; lng: number }

export async function signalsAlongRoute(route: RouteInfo): Promise<Signal[]> {
  const lats = route.geometry.map((p) => p.lat)
  const lngs = route.geometry.map((p) => p.lng)
  const pad = 0.002
  const box: Bbox = [Math.min(...lats) - pad, Math.min(...lngs) - pad, Math.max(...lats) + pad, Math.max(...lngs) + pad]

  let nodes: SignalNode[]
  const roadNames = new Map<number, Set<string>>()
  const snap = await loadSnapshot<SignalSnapshot>('signals-blr.json')
  const area = snap && parseBbox(snap.bbox)
  if (snap && area && inside(area, { lat: box[0], lng: box[1] }) && inside(area, { lat: box[2], lng: box[3] })) {
    nodes = []
    for (const [id, lat, lng, names] of snap.signals) {
      if (!inside(box, { lat, lng })) continue
      nodes.push({ id, lat, lng })
      if (names) roadNames.set(id, new Set(names.split('|')))
    }
  } else {
    const q = `[out:json][timeout:30];node(${box.join(',')})[highway=traffic_signals]->.s;.s out body;way(bn.s)[highway][name];out body;`
    const elements = await overpass(q)
    nodes = elements.filter((e) => e.type === 'node' && e.lat !== undefined).map((e) => ({ id: e.id, lat: e.lat!, lng: e.lon! }))
    for (const w of elements.filter((e) => e.type === 'way')) {
      const name = w.tags?.name
      if (!name) continue
      for (const n of w.nodes ?? []) {
        if (!roadNames.has(n)) roadNames.set(n, new Set())
        roadNames.get(n)!.add(name)
      }
    }
  }

  const onRoute = nodes
    .map((n) => {
      const location = { lat: n.lat, lng: n.lng }
      const proj = projectOnLine(location, route.geometry, route.cumulative)
      return { id: n.id, location, along: proj.along, offset: proj.offset }
    })
    .filter((n) => n.offset <= config.signalRouteToleranceM && n.along > 15 && n.along < route.distanceM - 15)
    .sort((a, b) => a.along - b.along)

  // Group signal nodes that belong to the same junction.
  const groups: (typeof onRoute)[] = []
  for (const n of onRoute) {
    const last = groups[groups.length - 1]
    if (last && n.along - last[0].along <= config.junctionClusterM) last.push(n)
    else groups.push([n])
  }

  return groups.map((g) => {
    const names = new Set<string>()
    g.forEach((n) => roadNames.get(n.id)?.forEach((r) => names.add(r)))
    const list = [...names].slice(0, 2)
    const along = g.reduce((s, n) => s + n.along, 0) / g.length
    const name = list.length === 2 ? `${list[0]} × ${list[1]}` : list.length === 1 ? `${list[0]} signal` : `Signal at ${(along / 1000).toFixed(1)} km`
    return {
      id: `osm-${Math.min(...g.map((n) => n.id))}`,
      name,
      location: g[0].location,
      distanceAlongM: along,
      state: 'waiting' as const,
      verified: false,
      source: 'none' as const,
    }
  })
}
