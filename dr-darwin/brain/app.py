"""HTTP service for Dr Darwin Brain (offline: bundled OpenStreetMap data only).

POST /plan     {tripId, route: {geometry: [[lat, lng], ...], distanceM?}, signals?, gateway?}
               -> signals on the route, prior ETA to each, and the LoRa relay plan
POST /eta      {tripId, distanceAlongM, speed?, at?}
               -> live ETA, green timing and hold (2x ETA) for each signal not yet passed
POST /reroute  {tripId?, from: {lat, lng}, to: {lat, lng}, avoid?: [{lat, lng, radiusM}]}
               -> a new route found offline, its signals, ETAs and relay plan
DELETE /trips/{tripId}
GET  /health
"""

from __future__ import annotations

import time

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

import brain
from brain import Signal

TRIP_TTL_S = 6 * 3600

app = FastAPI(title="Dr Darwin Brain")
snapshot = brain.load_snapshot()
roads = brain.load_roads()
trips: dict[str, brain.Trip] = {}


class LatLngIn(BaseModel):
    lat: float
    lng: float


class SignalIn(BaseModel):
    id: str
    name: str = ""
    location: LatLngIn
    distanceAlongM: float


class RouteIn(BaseModel):
    geometry: list[tuple[float, float]] = Field(min_length=2)
    distanceM: float | None = None


class PlanIn(BaseModel):
    tripId: str
    route: RouteIn
    signals: list[SignalIn] | None = None
    gateway: LatLngIn | None = None
    at: float | None = None


class EtaIn(BaseModel):
    tripId: str
    distanceAlongM: float
    speed: float | None = None
    at: float | None = None


class AvoidIn(LatLngIn):
    radiusM: float = 80


class RerouteIn(BaseModel):
    tripId: str | None = None
    from_: LatLngIn = Field(alias="from")
    to: LatLngIn
    avoid: list[AvoidIn] = []
    gateway: LatLngIn | None = None


def now_s(at: float | None) -> float:
    """Clients send epoch milliseconds, like the rest of ALIVE."""
    return at / 1000 if at else time.time()


def forget_old(now: float) -> None:
    for k in [k for k, t in trips.items() if now - t.updated_at > TRIP_TTL_S]:
        del trips[k]


def plan_response(trip: brain.Trip, computed: list[Signal], gateway: LatLngIn | None, now: float) -> dict:
    gw = (gateway.lat, gateway.lng) if gateway else None
    app_ids = [s.id for s in trip.signals]
    our_ids = [s.id for s in computed]
    return {
        "tripId": trip.trip_id,
        "distanceM": round(trip.distance_m),
        "priorDurationS": round(trip.t_cum[-1]),
        "signals": [
            {**s.as_dict(), "priorEtaS": round(trip.eta_s(s.distance_along_m, now, from_along=0.0), 1)}
            for s in trip.signals
        ],
        "signalIdsMatch": snapshot is None or app_ids == our_ids,
        "missingFromApp": [i for i in our_ids if i not in app_ids],
        "unknownToBrain": [i for i in app_ids if i not in our_ids],
        "relay": brain.relay_plan(trip.signals, gw),
        "roadMix": road_mix(trip),
    }


def road_mix(trip: brain.Trip) -> dict:
    mix: dict[str, float] = {}
    for k, c in enumerate(trip.seg_class):
        mix[c] = mix.get(c, 0.0) + trip.line.cum[k + 1] - trip.line.cum[k]
    return {c: round(m) for c, m in sorted(mix.items(), key=lambda x: -x[1])}


@app.get("/health")
def health() -> dict:
    return {
        "status": "ok" if snapshot else "no_signals",
        "service": "dr-darwin-brain",
        "signals": len(snapshot) if snapshot else 0,
        "signalsOsm": snapshot.timestamp if snapshot else None,
        "roads": roads.ways if roads else 0,
        "roadsOsm": roads.timestamp if roads else None,
        "reroute": roads is not None,
        "trips": len(trips),
    }


@app.post("/plan")
def plan(body: PlanIn) -> dict:
    now = now_s(body.at)
    forget_old(now)
    sigs = None
    if body.signals is not None:
        sigs = sorted(
            (Signal(s.id, s.name, (s.location.lat, s.location.lng), s.distanceAlongM) for s in body.signals),
            key=lambda s: s.distance_along_m,
        )
    try:
        trip, computed = brain.build_trip(body.tripId, list(body.route.geometry), roads, snapshot, sigs, body.route.distanceM)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    trip.updated_at = now
    trips[body.tripId] = trip
    return plan_response(trip, computed, body.gateway, now)


@app.post("/eta")
def eta(body: EtaIn) -> dict:
    trip = trips.get(body.tripId)
    if trip is None:
        raise HTTPException(404, f"No plan for trip {body.tripId}: call /plan first")
    now = now_s(body.at)
    speed = body.speed if body.speed is not None and body.speed >= 0 else None
    trip.observe(body.distanceAlongM, speed, now)
    return brain.eta_report(trip, now)


@app.post("/reroute")
def reroute(body: RerouteIn) -> dict:
    if roads is None:
        raise HTTPException(503, "No road data: run fetch_roads.py")
    start, end = (body.from_.lat, body.from_.lng), (body.to.lat, body.to.lng)
    points = roads.route(start, end, [((a.lat, a.lng), a.radiusM) for a in body.avoid])
    if points is None:
        raise HTTPException(404, "No road route found between these points")
    line = brain.Line(points)
    now = time.time()
    trip_id = body.tripId or f"reroute-{int(now * 1000)}"
    trip, computed = brain.build_trip(trip_id, points, roads, snapshot, None, line.length)
    trip.updated_at = now
    if body.tripId:
        trips[body.tripId] = trip  # following ETAs use the new route
    out = plan_response(trip, computed, body.gateway, now)
    out["route"] = {
        "distanceM": round(trip.distance_m),
        "durationS": round(trip.t_cum[-1]),
        "provider": "Dr Darwin Brain · offline OSM",
        "geometry": [[round(p[0], 6), round(p[1], 6)] for p in points],
    }
    return out


@app.delete("/trips/{trip_id}")
def end_trip(trip_id: str) -> dict:
    return {"removed": trips.pop(trip_id, None) is not None}
