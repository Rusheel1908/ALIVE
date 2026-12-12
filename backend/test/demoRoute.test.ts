import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { openDb } from "../src/db.js";
import { loadDemoRoute, projectOnLine, withoutAliveTotalS, type DemoRoute } from "../src/demoRoute.js";
import { createAliveServer } from "../src/server.js";

const PATH = "data/demo-route.json";

test("demo route: 5 demo signals S01..S05 in driving order, on the route, and timings that add up", () => {
  const r = loadDemoRoute(PATH);
  assert.equal(r.simulated, true);
  assert.equal(r.route.source, "OSRM");
  assert.ok(r.route.geometry.length >= 2);
  assert.ok(r.route.distanceM > 0 && r.route.durationS > 0);

  assert.deepEqual(r.signals.map((s) => s.id), ["S01", "S02", "S03", "S04", "S05"]);
  assert.equal(new Set(r.signals.map((s) => s.name)).size, r.signals.length, "every signal has its own name");
  for (let i = 1; i < r.signals.length; i++) assert.ok(r.signals[i].distanceAlongM > r.signals[i - 1].distanceAlongM, `${r.signals[i].id} after ${r.signals[i - 1].id}`);
  for (const s of r.signals) {
    assert.equal(s.demoPoint, true);
    assert.ok(s.name);
    const { offset } = projectOnLine([s.lat, s.lng], r.route.geometry);
    assert.ok(offset <= 30, `${s.id} is ${offset.toFixed(1)} m from the route`);
  }

  assert.equal(r.timings.illustrative, true);
  assert.deepEqual(Object.keys(r.timings.withoutAlive.waitsS), ["S01", "S02", "S03", "S04", "S05"]);
  assert.equal(withoutAliveTotalS(r.timings), 20 * 60);
});

test("GET /api/demo/route serves the demo route without sign-in", async (t) => {
  const alive = createAliveServer({ db: openDb(":memory:"), demoRoutePath: PATH, sms: null });
  await new Promise<void>((r) => alive.httpServer.listen(0, r));
  t.after(() => alive.io.close());
  const base = `http://localhost:${(alive.httpServer.address() as AddressInfo).port}`;

  const res = await fetch(`${base}/api/demo/route`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as DemoRoute;
  assert.deepEqual(body, loadDemoRoute(PATH));
});
