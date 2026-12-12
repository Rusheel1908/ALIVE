"""Run from dr-darwin/brain:  .venv\\Scripts\\python -m pytest -q"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import brain  # noqa: E402
from brain import Line, Signal, haversine, relay_plan  # noqa: E402

# Straight line north along a meridian: 1e-3 degrees of latitude is about 111 m.
LAT0, LNG0 = 12.95, 77.60


def north(m: float) -> tuple[float, float]:
    return (LAT0 + m / 111_195, LNG0)


def test_projection_matches_distance():
    line = Line([north(0), north(500), north(1000)])
    along, off, seg = line.project((north(700)[0], LNG0 + 0.0001))
    assert abs(along - 700) < 1
    assert 9 < off < 12
    assert seg == 1


def test_relay_hops_and_lora_range():
    sigs = [Signal("a", "", north(300), 300), Signal("b", "", north(1000), 1000), Signal("c", "", north(4000), 4000),
            Signal("d", "", north(4500), 4500)]
    plan = relay_plan(sigs)
    hops = plan["hops"]
    assert [h["via"] for h in hops] == ["server", "lora", "server", "lora"]  # b->c is 3 km: out of range
    assert hops[1]["from"] == "a" and abs(hops[1]["distanceM"] - 700) <= 1
    assert hops[2]["inLoraRange"] is False and hops[2]["alertAtMs"] == 0
    assert hops[3]["alertAtMs"] == brain.LORA_HOP_MS
    assert plan["chains"] == 2
    assert plan["longestLoraHopM"] == pytest.approx(700, abs=1)


def make_trip(prior_kmh: float = 36.0, length: float = 3000):
    line = Line([north(0), north(length)])
    v = prior_kmh / 3.6
    sigs = [Signal("s1", "", north(1000), 1000), Signal("s2", "", north(2000), 2000)]
    return brain.Trip("T", line, sigs, [v], ["primary"], [0.0, length / v], length)


def test_eta_uses_prior_then_live_speed():
    trip = make_trip()  # 10 m/s prior
    assert trip.eta_s(1000, now=0) == pytest.approx(100)
    trip.observe(0, 5.0, now=0)  # ambulance is going at half the prior
    assert trip.eta_s(1000, now=0) == pytest.approx(200)
    # GPS goes quiet: after one half-life the factor is halfway back to the prior
    assert trip.live_factor(now=brain.GPS_HALF_LIFE_S) == pytest.approx(0.75)
    trip.observe(500, 30.0, now=1)  # far faster than the prior: capped
    assert trip.live_factor(now=1) <= brain.FACTOR_MAX


def test_eta_report_green_and_hold():
    trip = make_trip()
    trip.observe(900, 10.0, now=0)
    rep = brain.eta_report(trip, now=0)
    s1 = rep["signals"][0]
    assert s1["signalId"] == "s1" and s1["etaS"] == pytest.approx(10)
    assert s1["greenNow"] is True
    assert s1["holdS"] == pytest.approx(20)  # 2x ETA
    trip.observe(1100, 10.0, now=10)
    ids = [s["signalId"] for s in brain.eta_report(trip, now=10)["signals"]]
    assert ids == ["s2"]  # s1 passed


def test_hold_never_below_minimum():
    trip = make_trip()
    trip.observe(995, 10.0, now=0)
    assert brain.eta_report(trip, now=0)["signals"][0]["holdS"] == 2 * brain.MIN_HOLD_S


# ---------------------------------------------------------------- with the bundled OSM data

snapshot = brain.load_snapshot()
roads = brain.load_roads()


@pytest.mark.skipif(snapshot is None, reason="no signals-blr.json")
def test_signal_ids_and_clustering_rules():
    # A route straight through a real signal node gives that node's junction ID.
    k = 0
    p = (float(snapshot.lat[k]), float(snapshot.lng[k]))
    line = Line([(p[0] - 0.003, p[1]), (p[0] + 0.003, p[1])])
    found = snapshot.along_route(line)
    assert found, "no signal found on a route through a signal node"
    assert all(s.id.startswith("osm-") for s in found)
    for s in found:
        assert 15 < s.distance_along_m < line.length - 15
    alongs = [s.distance_along_m for s in found]
    assert alongs == sorted(alongs)


@pytest.mark.skipif(roads is None, reason="no roads-blr.json.gz (run fetch_roads.py)")
def test_reroute_offline_and_avoid():
    a, b = (12.9716, 77.5946), (12.9352, 77.6245)  # MG Road area -> Koramangala
    pts = roads.route(a, b)
    assert pts and len(pts) > 10
    length = Line(pts).length
    assert 4_000 < length < 12_000
    mid = pts[len(pts) // 2]
    detour = roads.route(a, b, [(mid, 150)])
    assert detour and all(haversine(p, mid) > 100 for p in detour[1:-1]) or Line(detour).length >= length


@pytest.mark.skipif(roads is None, reason="no roads-blr.json.gz")
def test_road_classes_found_on_main_road():
    pts = roads.route((12.9716, 77.5946), (12.9352, 77.6245))
    trip, _ = brain.build_trip("T", pts, roads, snapshot, None, None)
    main = {"primary", "secondary", "trunk", "tertiary", "motorway", "primary_link", "secondary_link", "trunk_link"}
    on_main = sum(1 for c in trip.seg_class if c in main) / len(trip.seg_class)
    assert on_main > 0.5


def test_api_plan_eta_flow():
    from fastapi.testclient import TestClient

    import app as app_module

    c = TestClient(app_module.app)
    assert c.get("/health").json()["service"] == "dr-darwin-brain"
    route = {"geometry": [north(0), north(3000)], "distanceM": 3000}
    signals = [{"id": "x1", "name": "X", "location": {"lat": north(1000)[0], "lng": LNG0}, "distanceAlongM": 1000}]
    r = c.post("/plan", json={"tripId": "T9", "route": route, "signals": signals, "at": 1_000_000})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["relay"]["hops"][0]["via"] == "server"
    assert body["signals"][0]["priorEtaS"] > 0
    r = c.post("/eta", json={"tripId": "T9", "distanceAlongM": 500, "speed": 8, "at": 1_010_000})
    assert r.status_code == 200
    eta = r.json()["signals"][0]
    assert eta["signalId"] == "x1" and eta["distanceM"] == 500
    assert c.post("/eta", json={"tripId": "nope", "distanceAlongM": 0}).status_code == 404
    assert c.delete("/trips/T9").json() == {"removed": True}


@pytest.mark.skipif(snapshot is None, reason="no signals-blr.json")
def test_same_signal_ids_as_the_driver_app():
    """fixtures/app-signals.json is the output of the app's own signalsAlongRoute code
    (frontend/src/services/mapData.ts) on four real Bengaluru roads."""
    import json

    data = json.loads((Path(__file__).parent / "fixtures" / "app-signals.json").read_text())
    for road, v in data.items():
        got = snapshot.along_route(Line([tuple(p) for p in v["geometry"]]))
        assert [s.id for s in got] == v["ids"], road
        assert all(abs(s.distance_along_m - a) < 0.5 for s, a in zip(got, v["along"])), road
