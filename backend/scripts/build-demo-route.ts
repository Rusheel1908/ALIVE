/**
 * One-off: builds data/demo-route.json, the shared route every demo scenario uses.
 *
 *   npx tsx scripts/build-demo-route.ts                          start at Koramangala BDA Complex
 *   npx tsx scripts/build-demo-route.ts --start "12.93,77.62"    start from another pickup spot
 *   npx tsx scripts/build-demo-route.ts --start "12.93,77.62" --start-name "Forum Mall"
 *
 * It looks up the start and Sagar Hospitals (Jayanagar) with Nominatim, fetches the driving route
 * once from OSRM, and picks 5 demo signals (S01..S05) on real OpenStreetMap traffic signal nodes
 * within 30 m of the route, from the same snapshot the driver app bundles
 * (frontend/public/data/signals-blr.json), grouped and named the way the app does. Commit the
 * output: the demo then never needs OSRM, Nominatim or Overpass.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { haversineM, projectOnLine, withoutAliveTotalS, type DemoRoute, type DemoSignal, type LatLngTuple, type NamedPoint } from "../src/demoRoute.js";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(here, "../data/demo-route.json");
const SIGNALS = resolve(here, "../../frontend/public/data/signals-blr.json");
const UA = "alive-demo-route-builder/1.0";

const START_QUERY = "Koramangala BDA Complex, Bengaluru";
const DEST_QUERY = "Sagar Hospitals, Jayanagar, Bengaluru";
const SIGNAL_TOLERANCE_M = 30; // same as the app (frontend/src/config.ts signalRouteToleranceM)
const JUNCTION_CLUSTER_M = 70; // same as the app (junctionClusterM)
const SIGNAL_COUNT = 5;

// Illustrative demo timings, not measured.
const WAITS_S = { S01: 180, S02: 240, S03: 120, S04: 180, S05: 120 };
const DRIVE_S = 360;
const WITH_ALIVE_JOURNEY_S = 420;
const PRESENTATION_S = 30;

const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { "User-Agent": UA, ...init?.headers } });
  if (!res.ok) throw new Error(`${url.split("?")[0]}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

type NominatimHit = { lat: string; lon: string; name?: string; display_name: string; category?: string; type?: string };
const nominatim = (path: string, params: Record<string, string>) =>
  getJson<NominatimHit | NominatimHit[]>(`https://nominatim.openstreetmap.org/${path}?${new URLSearchParams({ format: "jsonv2", ...params })}`);
const pause = () => new Promise((r) => setTimeout(r, 1100)); // Nominatim allows 1 request a second

async function startPoint(): Promise<NamedPoint> {
  const given = arg("start");
  if (given) {
    const [lat, lng] = given.split(",").map(Number);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new Error(`--start must be "lat,lng", got "${given}"`);
    let name = arg("start-name");
    if (!name) {
      const r = (await nominatim("reverse", { lat: String(lat), lon: String(lng), zoom: "17" }).catch(() => null)) as NominatimHit | null;
      name = r?.name || r?.display_name.split(", ")[0] || `Pickup at ${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    }
    return { name, lat, lng };
  }
  const hits = (await nominatim("search", { q: START_QUERY, limit: "1" })) as NominatimHit[];
  if (!hits.length) throw new Error(`Nominatim found nothing for "${START_QUERY}"`);
  return { name: "Koramangala BDA Complex", lat: Number(hits[0].lat), lng: Number(hits[0].lon) };
}

async function destination(): Promise<NamedPoint> {
  const hits = (await nominatim("search", { q: DEST_QUERY, limit: "10" })) as NominatimHit[];
  const hospitals = hits.filter((h) => h.type === "hospital");
  if (hospitals.length !== 1) {
    throw new Error(`expected exactly one hospital for "${DEST_QUERY}", got ${hospitals.length}:\n${hospitals.map((h) => `  ${h.display_name}`).join("\n")}\nPick the branch and pin it here.`);
  }
  return { name: "Sagar Hospitals, Jayanagar", lat: Number(hospitals[0].lat), lng: Number(hospitals[0].lon) };
}

async function osrmRoute(a: NamedPoint, b: NamedPoint) {
  type Osrm = { code: string; routes: { distance: number; duration: number; geometry: { coordinates: [number, number][] } }[] };
  const url = `https://router.project-osrm.org/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=full&geometries=geojson`;
  const r = await getJson<Osrm>(url);
  if (r.code !== "Ok" || !r.routes.length) throw new Error(`OSRM: ${r.code}`);
  const best = r.routes[0];
  const geometry = best.geometry.coordinates.map(([lng, lat]) => [round6(lat), round6(lng)] as LatLngTuple);
  return { geometry, distanceM: Math.round(best.distance), durationS: Math.round(best.duration) };
}

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;

type Junction = { nodes: { id: number; lat: number; lng: number; along: number; offset: number }[]; roads: Set<string> };

/** Signal nodes on the route, grouped into junctions like frontend/src/services/mapData.ts signalsAlongRoute. */
function junctionsOnRoute(line: LatLngTuple[], lengthM: number): Junction[] {
  const snap = JSON.parse(readFileSync(SIGNALS, "utf8")) as { signals: [number, number, number, string][] };
  const onRoute = snap.signals
    .map(([id, lat, lng, roads]) => ({ id, lat, lng, roads, ...projectOnLine([lat, lng], line) }))
    .filter((n) => n.offset <= SIGNAL_TOLERANCE_M && n.along > 15 && n.along < lengthM - 15)
    .sort((a, b) => a.along - b.along);
  const groups: Junction[] = [];
  for (const n of onRoute) {
    const last = groups[groups.length - 1];
    if (last && n.along - last.nodes[0].along <= JUNCTION_CLUSTER_M) last.nodes.push(n);
    else groups.push({ nodes: [n], roads: new Set() });
    const g = groups[groups.length - 1];
    if (n.roads) n.roads.split("|").forEach((r) => g.roads.add(r));
  }
  return groups;
}

type OsmElement = { id: number; tags?: Record<string, string>; lat?: number; lon?: number; center?: { lat: number; lon: number }; geometry?: { lat: number; lon: number }[] };
const OVERPASS_SERVERS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
];

/** Runs an Overpass query, trying each server in turn, twice. Null if none answers. */
async function overpass(q: string): Promise<OsmElement[] | null> {
  for (const [round, server] of [...OVERPASS_SERVERS, ...OVERPASS_SERVERS].entries()) {
    if (round === OVERPASS_SERVERS.length) await new Promise((r) => setTimeout(r, 10_000)); // busy everywhere: wait, then go round again
    try {
      const r = await getJson<{ elements: OsmElement[] }>(server, { method: "POST", body: new URLSearchParams({ data: q }) });
      return r.elements;
    } catch (e) {
      console.warn(`Overpass ${server} failed (${(e as Error).message}), trying the next one`);
    }
  }
  return null;
}

/** Junction names from OSM node tags (name / junction:name), where OSM has one. Best effort. */
async function osmJunctionNames(ids: number[]): Promise<Map<number, string>> {
  const names = new Map<number, string>();
  const elements = await overpass(`[out:json][timeout:25];node(id:${ids.join(",")});out tags;`);
  if (!elements) console.warn("no Overpass server answered: naming junctions after their roads");
  for (const e of elements ?? []) {
    const n = e.tags?.["junction:name"] ?? e.tags?.name ?? e.tags?.["name:en"];
    if (n) names.set(e.id, n);
  }
  return names;
}

const CROSS_STREET_M = 40; // a named street this close counts as the cross street
const LANDMARK_M = 150; // otherwise name it after a well-known landmark (park, place of worship, school, hospital) this close

/**
 * A name for a demo point that is not on a real signal: its road and the nearest cross street,
 * else its road and the nearest landmark, so two points on the same road can be told apart.
 */
async function demoPointName(p: LatLngTuple, road: string | undefined, along: number): Promise<string> {
  const fallback = road ? `Demo point on ${road}` : `Demo point at ${(along / 1000).toFixed(1)} km`;
  const at = `${p[0]},${p[1]}`;
  const elements = await overpass(
    `[out:json][timeout:25];(way(around:${CROSS_STREET_M},${at})[highway][name];nwr(around:${LANDMARK_M},${at})[name][leisure=park];nwr(around:${LANDMARK_M},${at})[name][amenity~"^(place_of_worship|school|college|university|hospital)$"];);out tags center geom;`,
  );
  if (!elements) return fallback;
  const distance = (e: OsmElement) => {
    if (e.geometry && e.geometry.length > 1) return projectOnLine(p, e.geometry.map((q): LatLngTuple => [q.lat, q.lon])).offset;
    const q = e.center ?? e.geometry?.[0] ?? (e.lat !== undefined ? { lat: e.lat, lon: e.lon! } : null);
    return q ? haversineM(p, [q.lat, q.lon]) : Infinity;
  };
  const nearest = (list: OsmElement[]) => list.map((e) => ({ name: e.tags!.name, d: distance(e) })).sort((a, b) => a.d - b.d)[0]?.name;
  const cross = nearest(elements.filter((e) => e.tags?.highway && e.tags.name !== road));
  if (cross) return road ? `Demo point: ${road} × ${cross}` : `Demo point at ${cross}`;
  const landmark = nearest(elements.filter((e) => !e.tags?.highway));
  if (landmark) return `${fallback}, near ${landmark}`;
  return fallback;
}

async function main() {
  const start = await startPoint();
  await pause();
  const dest = await destination();
  const route = await osrmRoute(start, dest);
  const junctions = junctionsOnRoute(route.geometry, route.distanceM);
  console.log(`${junctions.length} signal junctions within ${SIGNAL_TOLERANCE_M} m of the route`);

  // Spread the 5 picks along the route: the junction nearest each sixth of the way.
  const chosen = new Set<Junction>();
  for (let k = 1; k <= SIGNAL_COUNT; k++) {
    const target = (k * route.distanceM) / (SIGNAL_COUNT + 1);
    const best = junctions
      .filter((j) => !chosen.has(j))
      .sort((a, b) => Math.abs(a.nodes[0].along - target) - Math.abs(b.nodes[0].along - target))[0];
    if (best) chosen.add(best);
  }
  const picked = [...chosen].sort((a, b) => a.nodes[0].along - b.nodes[0].along);
  const tagNames = picked.length ? await osmJunctionNames(picked.flatMap((j) => j.nodes.map((n) => n.id))) : new Map<number, string>();

  const signals: DemoSignal[] = picked.map((j, i) => {
    const node = [...j.nodes].sort((a, b) => a.offset - b.offset)[0]; // the node closest to the route
    const roads = [...j.roads].slice(0, 2);
    const tagged = j.nodes.map((n) => tagNames.get(n.id)).find(Boolean);
    const name = tagged ?? (roads.length === 2 ? `${roads[0]} × ${roads[1]}` : roads.length === 1 ? `${roads[0]} signal` : `Signal at ${(node.along / 1000).toFixed(1)} km`);
    return { id: `S0${i + 1}`, name, lat: node.lat, lng: node.lng, distanceAlongM: Math.round(node.along), osmNodeId: node.id, demoPoint: true };
  });

  // Not enough real signals on this route: fill in with plain points on the route.
  for (let k = signals.length; k < SIGNAL_COUNT; k++) {
    const along = ((k + 1) * route.distanceM) / (SIGNAL_COUNT + 1);
    const p = pointAt(route.geometry, along);
    await pause();
    const hit = (await nominatim("reverse", { lat: String(p[0]), lon: String(p[1]), zoom: "17" }).catch(() => null)) as (NominatimHit & { address?: { road?: string } }) | null;
    const road = hit?.address?.road;
    const name = await demoPointName(p, road, along);
    signals.push({ id: "", name, lat: p[0], lng: p[1], distanceAlongM: Math.round(along), osmNodeId: null, demoPoint: true });
  }
  if (signals.some((s) => s.osmNodeId === null)) console.log(`only ${picked.length} real signal junctions: the rest are plain demo points on the route (osmNodeId null)`);
  signals.sort((a, b) => a.distanceAlongM - b.distanceAlongM).forEach((s, i) => (s.id = `S0${i + 1}`));
  // Every signal must be told apart on screen: add the distance to any name that is still shared.
  for (const s of signals) {
    if (signals.filter((o) => o.name === s.name).length > 1) s.name = `${s.name} (${(s.distanceAlongM / 1000).toFixed(1)} km)`;
  }

  const out: DemoRoute = {
    start,
    destination: dest,
    route: { geometry: route.geometry, distanceM: route.distanceM, durationS: route.durationS, source: "OSRM", fetchedAt: new Date().toISOString() },
    signals,
    timings: {
      illustrative: true,
      note: "Illustrative demo timings, not measured.",
      withoutAlive: { driveS: DRIVE_S, waitsS: WAITS_S },
      withAlive: { journeyS: WITH_ALIVE_JOURNEY_S, presentationS: PRESENTATION_S },
    },
    note: "Demo points placed on real OpenStreetMap traffic signal locations. ALIVE is not connected to these signals.",
    attribution: "Route: OSRM (router.project-osrm.org). Map data: OpenStreetMap contributors (ODbL).",
    simulated: true,
  };
  writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");

  console.log(`\nwrote ${OUT}`);
  console.log(`start        ${start.name} (${start.lat}, ${start.lng})`);
  console.log(`destination  ${dest.name} (${dest.lat}, ${dest.lng})`);
  console.log(`route        ${(route.distanceM / 1000).toFixed(2)} km, OSRM ${Math.round(route.durationS / 60)} min (${route.durationS} s), ${route.geometry.length} points`);
  for (const s of signals) console.log(`${s.id}  ${(s.distanceAlongM / 1000).toFixed(2).padStart(5)} km  ${s.name}  (${s.lat}, ${s.lng})  osm ${s.osmNodeId ?? "-"}`);
  console.log(`without ALIVE: ${withoutAliveTotalS(out.timings) / 60} min (illustrative)`);
}

function pointAt(line: LatLngTuple[], alongM: number): LatLngTuple {
  // Walk the line with the same flat-earth lengths projectOnLine uses.
  let walked = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const [a, b] = [line[i], line[i + 1]];
    const kx = 6_371_000 * (Math.PI / 180) * Math.cos((a[0] * Math.PI) / 180);
    const ky = 6_371_000 * (Math.PI / 180);
    const len = Math.hypot((b[1] - a[1]) * kx, (b[0] - a[0]) * ky);
    if (walked + len >= alongM && len > 0) {
      const t = (alongM - walked) / len;
      return [round6(a[0] + t * (b[0] - a[0])), round6(a[1] + t * (b[1] - a[1]))];
    }
    walked += len;
  }
  return line[line.length - 1];
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
