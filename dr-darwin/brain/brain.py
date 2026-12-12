"""Dr Darwin Brain: ETA to each signal on an ambulance route, the LoRa relay plan, and offline rerouting.

Everything runs from bundled OpenStreetMap files, with no network:
  signals-blr.json      the same signal snapshot the driver app bundles (same signal IDs)
  roads-blr.json.gz     main roads with their class, for speed priors and rerouting (fetch_roads.py)

Signal IDs follow frontend/src/services/mapData.ts exactly: signal nodes within 30 m of the route
(and more than 15 m from either end) are grouped when within 70 m along the route of the group's
first node; a group's ID is osm-<smallest OSM node id>.
"""

from __future__ import annotations

import gzip
import heapq
import json
import math
import os
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

R = 6_371_000.0
HERE = Path(__file__).parent


def env_num(name: str, fallback: float) -> float:
    try:
        return float(os.environ.get(name, ""))
    except ValueError:
        return fallback


# Same defaults as backend/src/config.ts and frontend/src/config.ts.
SIGNAL_ROUTE_TOLERANCE_M = env_num("SIGNAL_ROUTE_TOLERANCE_M", 30)
JUNCTION_CLUSTER_M = env_num("JUNCTION_CLUSTER_M", 70)
LORA_HOP_MS = env_num("LORA_HOP_MS", 400)
GREEN_LEAD_S = env_num("GREEN_LEAD_S", 15)
GREEN_LEAD_M = env_num("GREEN_LEAD_M", 150)
MIN_HOLD_S = env_num("MIN_HOLD_S", 10)
PASS_MARGIN_M = env_num("PASS_MARGIN_M", 25)
# Reliable urban LoRa range between two signal poles (IN865 band, SF9, pole-mounted antennas).
LORA_RANGE_M = env_num("LORA_RANGE_M", 1500)
# How fast the live-speed factor forgets old GPS (seconds), and how much each GPS fix moves it.
GPS_HALF_LIFE_S = env_num("GPS_HALF_LIFE_S", 30)
GPS_WEIGHT = env_num("GPS_WEIGHT", 0.3)

# Ambulance speed priors in Bengaluru traffic (km/h), by OSM highway class.
SPEED_PRIOR_KMH = {
    "motorway": 45, "motorway_link": 35,
    "trunk": 35, "trunk_link": 28,
    "primary": 30, "primary_link": 25,
    "secondary": 25, "secondary_link": 22,
    "tertiary": 20, "tertiary_link": 18,
    "unclassified": 18,
    "residential": 15,
}
DEFAULT_CLASS = "residential"
FACTOR_MIN, FACTOR_MAX = 0.4, 1.6

LatLng = tuple[float, float]


# ---------------------------------------------------------------- geometry (mirrors lib/geo.ts)

def haversine(a: LatLng, b: LatLng) -> float:
    dlat = math.radians(b[0] - a[0])
    dlng = math.radians(b[1] - a[1])
    h = math.sin(dlat / 2) ** 2 + math.cos(math.radians(a[0])) * math.cos(math.radians(b[0])) * math.sin(dlng / 2) ** 2
    return 2 * R * math.asin(min(1.0, math.sqrt(h)))


def cumulative(points: list[LatLng]) -> list[float]:
    out = [0.0]
    for i in range(1, len(points)):
        out.append(out[-1] + haversine(points[i - 1], points[i]))
    return out


class Line:
    """A polyline with fast projection of points onto it (same maths as projectOnLine)."""

    def __init__(self, points: list[LatLng]):
        if len(points) < 2:
            raise ValueError("a route needs at least two points")
        self.points = points
        self.cum = cumulative(points)
        arr = np.asarray(points, dtype=float)
        self.lat = arr[:, 0]
        self.lng = arr[:, 1]
        self.cum_np = np.asarray(self.cum)

    @property
    def length(self) -> float:
        return self.cum[-1]

    def project(self, p: LatLng) -> tuple[float, float, int]:
        """(distance along, distance off, segment index) of the closest point on the line."""
        kx = math.cos(math.radians(p[0])) * (math.pi / 180) * R
        ky = (math.pi / 180) * R
        ax = (self.lng[:-1] - p[1]) * kx
        ay = (self.lat[:-1] - p[0]) * ky
        dx = (self.lng[1:] - p[1]) * kx - ax
        dy = (self.lat[1:] - p[0]) * ky - ay
        len2 = dx * dx + dy * dy
        with np.errstate(invalid="ignore", divide="ignore"):
            t = np.where(len2 == 0, 0.0, np.clip(-(ax * dx + ay * dy) / len2, 0, 1))
        d = np.hypot(ax + t * dx, ay + t * dy)
        i = int(np.argmin(d))  # first minimum, like the app's strict "<"
        along = self.cum[i] + t[i] * (self.cum[i + 1] - self.cum[i])
        return float(along), float(d[i]), i

    def point_at(self, along: float) -> LatLng:
        along = min(max(along, 0.0), self.length)
        i = max(1, int(np.searchsorted(self.cum_np, along, side="right")))
        i = min(i, len(self.points) - 1)
        a, b = self.points[i - 1], self.points[i]
        seg = self.cum[i] - self.cum[i - 1] or 1.0
        t = (along - self.cum[i - 1]) / seg
        return (a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]))


def bearing(a: LatLng, b: LatLng) -> float:
    y = math.sin(math.radians(b[1] - a[1])) * math.cos(math.radians(b[0]))
    x = math.cos(math.radians(a[0])) * math.sin(math.radians(b[0])) - math.sin(math.radians(a[0])) * math.cos(
        math.radians(b[0])
    ) * math.cos(math.radians(b[1] - a[1]))
    return (math.degrees(math.atan2(y, x)) + 360) % 360


# ---------------------------------------------------------------- signals (mirrors signalsAlongRoute)

@dataclass
class Signal:
    id: str
    name: str
    location: LatLng
    distance_along_m: float

    def as_dict(self) -> dict:
        return {
            "id": self.id,
            "name": self.name,
            "location": {"lat": self.location[0], "lng": self.location[1]},
            "distanceAlongM": round(self.distance_along_m, 1),
        }


class SignalSnapshot:
    def __init__(self, path: Path):
        snap = json.loads(path.read_text(encoding="utf-8"))
        self.timestamp = snap.get("osmTimestamp", "")
        rows = snap["signals"]
        self.ids = np.array([r[0] for r in rows], dtype=np.int64)
        self.lat = np.array([r[1] for r in rows])
        self.lng = np.array([r[2] for r in rows])
        self.names = [r[3] for r in rows]

    def __len__(self) -> int:
        return len(self.ids)

    def along_route(self, line: Line, route_distance_m: float | None = None) -> list[Signal]:
        total = route_distance_m if route_distance_m else line.length
        pad = 0.002
        inside = (
            (self.lat >= line.lat.min() - pad) & (self.lat <= line.lat.max() + pad)
            & (self.lng >= line.lng.min() - pad) & (self.lng <= line.lng.max() + pad)
        )
        on_route = []
        for k in np.nonzero(inside)[0]:
            loc = (float(self.lat[k]), float(self.lng[k]))
            along, offset, _ = line.project(loc)
            if offset <= SIGNAL_ROUTE_TOLERANCE_M and 15 < along < total - 15:
                on_route.append((along, int(self.ids[k]), loc, self.names[k]))
        on_route.sort(key=lambda n: n[0])  # stable, like Array.sort

        groups: list[list] = []
        for n in on_route:
            if groups and n[0] - groups[-1][0][0] <= JUNCTION_CLUSTER_M:
                groups[-1].append(n)
            else:
                groups.append([n])

        out = []
        for g in groups:
            names: list[str] = []
            for n in g:
                for r in (n[3].split("|") if n[3] else []):
                    if r not in names:
                        names.append(r)
            along = sum(n[0] for n in g) / len(g)
            if len(names) >= 2:
                name = f"{names[0]} × {names[1]}"
            elif names:
                name = f"{names[0]} signal"
            else:
                name = f"Signal at {along / 1000:.1f} km"
            out.append(Signal(f"osm-{min(n[1] for n in g)}", name, g[0][2], along))
        return out


# ---------------------------------------------------------------- roads: speed priors and routing

def prior_mps(highway: str, maxspeed_kmh: int = 0) -> float:
    kmh = SPEED_PRIOR_KMH.get(highway, SPEED_PRIOR_KMH[DEFAULT_CLASS])
    if maxspeed_kmh:
        kmh = min(kmh, maxspeed_kmh)
    return kmh / 3.6


CELL = 0.002  # degrees, about 220 m


class RoadNet:
    def __init__(self, path: Path):
        with gzip.open(path, "rt", encoding="utf-8") as f:
            data = json.load(f)
        self.timestamp = data.get("osmTimestamp", "")
        self.coords: dict[int, LatLng] = {int(k): (v[0], v[1]) for k, v in data["nodes"].items()}
        # Directed graph: node -> [(next node, metres, seconds)]
        self.adj: dict[int, list[tuple[int, float, float]]] = {}
        # Grid of road segments for snapping: cell -> [(a, b, highway, maxspeed)]
        self.seg_grid: dict[tuple[int, int], list[tuple[int, int, str, int]]] = {}
        self.node_grid: dict[tuple[int, int], list[int]] = {}
        for highway, maxspeed, oneway, ids in data["ways"]:
            v = prior_mps(highway, maxspeed)
            for a, b in zip(ids, ids[1:]):
                pa, pb = self.coords[a], self.coords[b]
                d = haversine(pa, pb)
                if oneway >= 0:
                    self.adj.setdefault(a, []).append((b, d, d / v))
                if oneway <= 0:
                    self.adj.setdefault(b, []).append((a, d, d / v))
                for cell in self._cells_between(pa, pb):
                    self.seg_grid.setdefault(cell, []).append((a, b, highway, maxspeed))
        for n in self.adj:
            self.node_grid.setdefault(self._cell(self.coords[n]), []).append(n)
        self.ways = len(data["ways"])

    @staticmethod
    def _cell(p: LatLng) -> tuple[int, int]:
        return (int(p[0] // CELL), int(p[1] // CELL))

    def _cells_between(self, a: LatLng, b: LatLng):
        (i0, j0), (i1, j1) = self._cell(a), self._cell(b)
        for i in range(min(i0, i1), max(i0, i1) + 1):
            for j in range(min(j0, j1), max(j0, j1) + 1):
                yield (i, j)

    def _near(self, grid: dict, p: LatLng, rings: int = 1):
        ci, cj = self._cell(p)
        for i in range(ci - rings, ci + rings + 1):
            for j in range(cj - rings, cj + rings + 1):
                yield from grid.get((i, j), ())

    def road_at(self, p: LatLng, heading: float | None, max_m: float = 25) -> tuple[str, int]:
        """Class and maxspeed of the road under p, preferring roads that run the same way."""
        kx = math.cos(math.radians(p[0])) * (math.pi / 180) * R
        ky = (math.pi / 180) * R
        best = None
        for a, b, highway, maxspeed in self._near(self.seg_grid, p):
            pa, pb = self.coords[a], self.coords[b]
            ax, ay = (pa[1] - p[1]) * kx, (pa[0] - p[0]) * ky
            dx, dy = (pb[1] - p[1]) * kx - ax, (pb[0] - p[0]) * ky - ay
            len2 = dx * dx + dy * dy
            t = 0.0 if len2 == 0 else max(0.0, min(1.0, -(ax * dx + ay * dy) / len2))
            d = math.hypot(ax + t * dx, ay + t * dy)
            if d > max_m:
                continue
            if heading is not None:
                diff = abs((bearing(pa, pb) - heading + 90) % 180 - 90)  # undirected, 0..90
                d += diff * 0.5  # a road crossing at 90° counts as 45 m further away
            if best is None or d < best[0]:
                best = (d, highway, maxspeed)
        return (best[1], best[2]) if best and best[0] <= max_m + 15 else (DEFAULT_CLASS, 0)

    def nearest_node(self, p: LatLng) -> int | None:
        for rings in (1, 3, 8):
            best = min(
                ((haversine(p, self.coords[n]), n) for n in self._near(self.node_grid, p, rings)),
                default=None,
            )
            if best:
                return best[1]
        return None

    def route(self, start: LatLng, end: LatLng, avoid: list[tuple[LatLng, float]] = ()) -> list[LatLng] | None:
        """Fastest path by the speed priors (A*). avoid: (point, radius m) areas made 10× slower."""
        s, t = self.nearest_node(start), self.nearest_node(end)
        if s is None or t is None:
            return None
        vmax = max(SPEED_PRIOR_KMH.values()) / 3.6
        goal = self.coords[t]

        def penalty(n: int) -> float:
            c = self.coords[n]
            return 10.0 if any(haversine(c, p) <= r for p, r in avoid) else 1.0

        best = {s: 0.0}
        prev: dict[int, int] = {}
        heap = [(haversine(self.coords[s], goal) / vmax, 0.0, s)]
        while heap:
            _, g, n = heapq.heappop(heap)
            if n == t:
                break
            if g > best.get(n, math.inf):
                continue
            for m, _d, sec in self.adj.get(n, ()):
                ng = g + sec * (penalty(m) if avoid else 1.0)
                if ng < best.get(m, math.inf):
                    best[m] = ng
                    prev[m] = n
                    heapq.heappush(heap, (ng + haversine(self.coords[m], goal) / vmax, ng, m))
        if t not in best:
            return None
        path = [t]
        while path[-1] != s:
            path.append(prev[path[-1]])
        pts = [self.coords[n] for n in reversed(path)]
        return [start, *pts, end]


# ---------------------------------------------------------------- ETA and relay

@dataclass
class Trip:
    trip_id: str
    line: Line
    signals: list[Signal]
    seg_mps: list[float]  # prior speed of each route segment
    seg_class: list[str]
    t_cum: list[float]  # prior seconds from the start to each route point
    distance_m: float
    factor: float = 1.0
    factor_at: float | None = None
    along: float = 0.0
    updated_at: float = 0.0
    passed: set[str] = field(default_factory=set)

    def time_at(self, along: float) -> float:
        along = min(max(along, 0.0), self.line.length)
        cum = self.line.cum
        i = max(1, min(int(np.searchsorted(self.line.cum_np, along, side="right")), len(cum) - 1))
        seg = cum[i] - cum[i - 1]
        frac = (along - cum[i - 1]) / seg if seg else 0.0
        return self.t_cum[i - 1] + frac * (self.t_cum[i] - self.t_cum[i - 1])

    def prior_at(self, along: float) -> float:
        i = max(1, min(int(np.searchsorted(self.line.cum_np, along, side="right")), len(self.seg_mps)))
        return self.seg_mps[i - 1]

    def live_factor(self, now: float) -> float:
        """The GPS speed factor, fading back toward the prior (1.0) while GPS is quiet."""
        if self.factor_at is None:
            return 1.0
        age = max(0.0, now - self.factor_at)
        return 1.0 + (self.factor - 1.0) * 0.5 ** (age / GPS_HALF_LIFE_S)

    def observe(self, along: float, speed_mps: float | None, now: float) -> None:
        self.along = along
        self.updated_at = now
        if speed_mps is None:
            return
        ratio = min(max(speed_mps / self.prior_at(along), FACTOR_MIN), FACTOR_MAX)
        base = self.live_factor(now)
        self.factor = base + GPS_WEIGHT * (ratio - base) if self.factor_at is not None else ratio
        self.factor_at = now

    def eta_s(self, target_along: float, now: float, from_along: float | None = None) -> float:
        start = self.along if from_along is None else from_along
        return max(0.0, self.time_at(target_along) - self.time_at(start)) / self.live_factor(now)


def build_trip(trip_id: str, points: list[LatLng], roads: RoadNet | None, snapshot: SignalSnapshot | None,
               signals: list[Signal] | None, distance_m: float | None) -> tuple[Trip, list[Signal]]:
    line = Line(points)
    computed = snapshot.along_route(line, distance_m) if snapshot else []
    seg_mps, seg_class, t_cum = [], [], [0.0]
    for i in range(len(points) - 1):
        a, b = points[i], points[i + 1]
        mid = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
        highway, maxspeed = roads.road_at(mid, bearing(a, b)) if roads else (DEFAULT_CLASS, 0)
        v = prior_mps(highway, maxspeed)
        seg_mps.append(v)
        seg_class.append(highway)
        t_cum.append(t_cum[-1] + (line.cum[i + 1] - line.cum[i]) / v)
    trip = Trip(trip_id, line, signals if signals is not None else computed, seg_mps, seg_class, t_cum,
                distance_m or line.length)
    return trip, computed


def relay_plan(signals: list[Signal], gateway: LatLng | None = None) -> dict:
    """Server -> signal 1, then signal -> signal over LoRa. A hop out of LoRa range is sent by the
    server directly instead (cellular backhaul), which starts a new chain from that signal."""
    hops = []
    t_ms = 0.0
    for k, s in enumerate(signals):
        if k == 0:
            d = haversine(gateway, s.location) if gateway else None
            frm, via, t_ms = "server", "server", 0.0
            in_range = None if d is None else d <= LORA_RANGE_M
        else:
            d = haversine(signals[k - 1].location, s.location)
            in_range = d <= LORA_RANGE_M
            if in_range:
                frm, via, t_ms = signals[k - 1].id, "lora", t_ms + LORA_HOP_MS
            else:
                frm, via, t_ms = "server", "server", 0.0
        hops.append({
            "to": s.id,
            "from": frm,
            "via": via,
            "distanceM": None if d is None else round(d),
            "inLoraRange": in_range,
            "rangeUsedPct": None if d is None else round(100 * d / LORA_RANGE_M),
            "alertAtMs": round(t_ms),
        })
    lora = [h for h in hops if h["via"] == "lora"]
    return {
        "loraRangeM": LORA_RANGE_M,
        "loraHopMs": LORA_HOP_MS,
        "hops": hops,
        "chains": sum(1 for h in hops if h["via"] == "server"),
        "longestLoraHopM": max((h["distanceM"] for h in lora), default=0),
        "allAlertedMs": max((h["alertAtMs"] for h in hops), default=0),
    }


def eta_report(trip: Trip, now: float) -> dict:
    out = []
    for s in trip.signals:
        dist = s.distance_along_m - trip.along
        if s.id in trip.passed or dist < -PASS_MARGIN_M:
            trip.passed.add(s.id)
            continue
        eta = trip.eta_s(s.distance_along_m, now)
        out.append({
            "signalId": s.id,
            "distanceM": round(max(dist, 0.0)),
            "etaS": round(eta, 1),
            "greenInS": round(max(0.0, eta - GREEN_LEAD_S), 1),
            "greenNow": dist <= GREEN_LEAD_M or eta <= GREEN_LEAD_S,
            "holdS": round(2 * max(eta, MIN_HOLD_S), 1),
            "road": trip.seg_class[min(trip.line.project(s.location)[2], len(trip.seg_class) - 1)],
        })
    return {
        "tripId": trip.trip_id,
        "alongM": round(trip.along),
        "speedFactor": round(trip.live_factor(now), 3),
        "hospitalEtaS": round(trip.eta_s(trip.distance_m, now), 1),
        "signals": out,
    }


# ---------------------------------------------------------------- data loading

def find_file(env: str, *candidates: Path) -> Path | None:
    if os.environ.get(env):
        return Path(os.environ[env])
    return next((p for p in candidates if p.exists()), None)


def load_snapshot() -> SignalSnapshot | None:
    p = find_file("SIGNALS_PATH", HERE / "data" / "signals-blr.json",
                  HERE.parent.parent / "frontend" / "public" / "data" / "signals-blr.json")
    return SignalSnapshot(p) if p and p.exists() else None


def load_roads() -> RoadNet | None:
    p = find_file("ROADS_PATH", HERE / "data" / "roads-blr.json.gz")
    return RoadNet(p) if p and p.exists() else None
