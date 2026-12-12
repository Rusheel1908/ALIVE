import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { config } from "../src/config.js";
import type { SignalStatusMessage, SignalSummary } from "../src/contract.js";
import { Coordinator, type Junction } from "../src/coordinator.js";
import { openDb } from "../src/db.js";
import { Dedupe, handleEvent } from "../src/events.js";
import { createAliveServer } from "../src/server.js";
import { calculateTimeSaved, usualWaitS, type TimeSavedOptions, type TracePoint } from "../src/timeSaved.js";
import { TripService } from "../src/trips.js";

// About 11.1 m per 0.0001° of latitude. Signal A sits at 12.97, 77.59.
const LAT0 = 12.97;
const LNG = 77.59;
const M_PER_DEG = 111_195;
const sig = (id: string, distanceAlongM: number): SignalSummary => ({ id, name: id, location: { lat: LAT0 + (distanceAlongM - 1000) / M_PER_DEG, lng: LNG }, distanceAlongM });
const gps = (alongM: number) => ({ lat: LAT0 + (alongM - 1000) / M_PER_DEG, lng: LNG, accuracy: 10, speed: null, heading: null, distanceAlongM: alongM, offRouteM: 0, lowConfidence: false });

let n = 0;
const evt = (type: string, tripId: string, payload: Record<string, unknown>, at = 0) => ({ eventId: `e${++n}`, type, driverId: "d1", tripId, at, payload });

/** One server "process" on a shared database: what survives a restart is only what is in the db. */
function boot(db = openDb(":memory:")) {
  const sent: SignalStatusMessage[] = [];
  const trips = new TripService(db);
  const coordinator = new Coordinator((_d, m) => sent.push(m), () => {}, trips);
  coordinator.restore(trips.liveRuns(0));
  const dedupe = new Dedupe(db);
  const send = (e: unknown, now: number) => handleEvent(e, "d1", { coordinator, dedupe, log: () => {}, now, trips });
  return { db, trips, coordinator, sent, send };
}

/** Drives along the route from `from` to `to` metres at `mps`, one fix every 2.5 s. Returns the time at the end. */
function drive(send: (e: unknown, now: number) => unknown, tripId: string, from: number, to: number, mps: number, t: number) {
  for (let along = from; along <= to; along += mps * 2.5) {
    send(evt("gps", tripId, gps(along)), t);
    t += 2_500;
  }
  return t;
}

test("a live trip survives a server restart and carries on", () => {
  const first = boot();
  first.send(evt("trip_started", "T1", { signals: [sig("A", 1000), sig("B", 2000)], route: null, hospital: { name: "Victoria" } }), 0);
  first.send(evt("gps", "T1", gps(880)), 1_000);
  first.coordinator.tick(1_000 + config.controllerConfirmMs);
  assert.equal(first.coordinator.trips()[0].signals[0].state, "green_confirmed");

  // Restart: a new process on the same database.
  const second = boot(first.db);
  assert.deepEqual(second.coordinator.trips(), first.coordinator.trips());
  second.send(evt("gps", "T1", gps(1000 + config.passMarginM + 5)), 4_000);
  assert.equal(second.coordinator.trips()[0].signals[0].state, "passed");
  assert.equal(second.coordinator.snapshot("d1", 4_000).length, 2);
});

test("events re-sent after a restart are applied once; a finished trip is never started again", () => {
  const first = boot();
  const start = evt("trip_started", "T2", { signals: [sig("A", 1000)], route: null });
  first.send(start, 0);
  const done = evt("trip_completed", "T2", { estimatedSavedS: 30 }, 60_000);
  first.send(done, 60_000);
  assert.equal(first.trips.get("T2")?.status, "completed");

  const second = boot(first.db);
  assert.deepEqual(second.send(done, 70_000), { ok: true, duplicate: true });
  assert.equal(second.send({ ...start, eventId: "fresh-id" }, 70_000).ignored, "trip already known");
  assert.equal(second.coordinator.trips().length, 0);
});

test("stale live trips are closed as abandoned instead of restored", () => {
  const first = boot();
  first.send(evt("trip_started", "T3", { signals: [sig("A", 1000)], route: null }), 0);
  const trips = new TripService(first.db);
  assert.equal(trips.liveRuns(config.liveTripMaxAgeH * 3_600_000 + 1).length, 0);
  assert.equal(trips.get("T3")?.status, "abandoned");
});

test("a finished trip is recorded with the server's own stats and calculated time saved", () => {
  const { send, trips, coordinator } = boot();
  send(evt("trip_started", "T4", { signals: [sig("A", 1000), sig("B", 3000)], route: { distanceM: 3500 }, hospital: { name: "Victoria" } }, 0), 0);
  let t = drive(send, "T4", 0, 3400, 10, 1_000); // straight through both signals at 10 m/s
  coordinator.tick(t);
  send(evt("hospital_arrival", "T4", {}, t), t);
  send(evt("trip_completed", "T4", { estimatedSavedS: 60 }, t), t);

  const rec = trips.history("d1")[0];
  assert.equal(rec.tripId, "T4");
  assert.equal(rec.status, "completed");
  assert.equal(rec.hospital && (rec.hospital as { name: string }).name, "Victoria");
  const s = rec.stats!;
  assert.equal(s.outcome, "completed");
  assert.equal(s.estimatedSavedS, 60);
  assert.equal(s.signalsCoordinated, 2);
  assert.ok(Math.abs(s.distanceM - 3400) < 30, `distance ${s.distanceM}`);
  const usual = Math.round(usualWaitS({ cycleS: config.signalCycleS, redS: config.signalRedS }));
  assert.deepEqual(
    s.signalSavings.map((x) => [x.signalId, x.passedOnGreen, x.covered, x.stoppedS, x.savedS]),
    [
      ["A", true, true, 0, usual],
      ["B", true, true, 0, usual],
    ],
  );
  assert.equal(s.calculatedSavedS, 2 * usual);
});

// ---------- the calculation itself ----------

const opts: TimeSavedOptions = { zoneM: 150, stoppedSpeedMps: 1.5, maxGpsGapS: 15, defaultTiming: { cycleS: 120, redS: 80 }, timings: { B: { cycleS: 180, redS: 150 } } };
const junction = (id: string, over: Partial<Junction> = {}): Junction => ({
  ...sig(id, 1000),
  state: "passed",
  verified: false,
  source: "gps",
  alertAt: 0,
  passedAt: 1,
  passedOnGreen: true,
  ...over,
});
/** Trace past the signal: approach, stand still for stopS, then drive off. */
function trace(stopS: number): TracePoint[] {
  const out: TracePoint[] = [];
  let t = 0;
  for (let a = 800; a < 1000; a += 25) out.push({ at: (t += 2_500), ...gps(a), lowConf: false });
  for (let s = 0; s < stopS; s += 2.5) out.push({ at: (t += 2_500), ...gps(1000), lowConf: false });
  for (let a = 1000; a <= 1200; a += 25) out.push({ at: (t += 2_500), ...gps(a), lowConf: false });
  return out;
}

test("time saved: usual red wait minus time actually stopped, only where the signal was held green", () => {
  assert.equal(Math.round(usualWaitS({ cycleS: 120, redS: 80 })), 27);
  const clear = calculateTimeSaved([junction("A")], trace(0), opts);
  assert.equal(clear.calculatedSavedS, 27);

  const queued = calculateTimeSaved([junction("A")], trace(10), opts);
  assert.equal(queued.signals[0].stoppedS, 10);
  assert.equal(queued.calculatedSavedS, 17);

  const red = calculateTimeSaved([junction("A", { passedOnGreen: false })], trace(40), opts);
  assert.deepEqual([red.signals[0].savedS, red.calculatedSavedS], [0, 0]);

  // A junction's own timing replaces the city default: 150² / (2 × 180) = 62.5 s.
  const own = calculateTimeSaved([junction("B")], trace(0), opts);
  assert.deepEqual([own.signals[0].timing, own.calculatedSavedS], ["junction", 63]);
});

test("time saved: not calculated without GPS at the signal; unpassed signals are left out", () => {
  const far = trace(0).map((p) => ({ ...p, lat: p.lat + 0.01 }));
  assert.equal(calculateTimeSaved([junction("A")], far, opts).calculatedSavedS, null);
  assert.equal(calculateTimeSaved([junction("A")], trace(0).map((p) => ({ ...p, lowConf: true })), opts).calculatedSavedS, null);
  const sparse = trace(0).filter((_, i) => i % 10 === 0); // fixes 25 s apart
  assert.equal(calculateTimeSaved([junction("A")], sparse, opts).calculatedSavedS, null);
  const notPassed = calculateTimeSaved([junction("A", { state: "priority_requested", passedAt: undefined })], trace(0), opts);
  assert.deepEqual(notPassed, { calculatedSavedS: null, signals: [] });
});

test("trip history over HTTP needs the driver's own session", async (t) => {
  const { httpServer, auth, trips } = createAliveServer({ db: openDb(":memory:"), log: () => {}, sms: null });
  await new Promise<void>((r) => httpServer.listen(0, r));
  t.after(() => new Promise<void>((r) => httpServer.close(() => r())));
  const base = `http://localhost:${(httpServer.address() as AddressInfo).port}`;

  const r = await auth.requestOtp("9876543210", "register");
  auth.verifyOtp(r.requestId, r.devCode);
  const d = await auth.register({ fullName: "Asha", mobile: "9876543210", hospitalId: "victoria", employeeId: "E1", pin: "1234" }, r.requestId);
  const { session } = await auth.login("E1", "1234");
  trips.begin({ tripId: "T9", driverId: d.driverId, startedAt: 0, start: null, hospital: null, route: null });
  trips.save({ tripId: "T9", driverId: d.driverId, junctions: [], alongM: 0, speedMps: 8, lastGpsAt: 0 }, 0);
  trips.end({ tripId: "T9", driverId: d.driverId, junctions: [], alongM: 0, speedMps: 8, lastGpsAt: 0 }, "cancelled", 5_000);
  trips.begin({ tripId: "OTHER", driverId: "drv_other", startedAt: 0, start: null, hospital: null, route: null });

  const get = (path: string, token?: string) => fetch(base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  assert.equal((await get("/api/trips/history")).status, 401);
  const list = (await (await get("/api/trips/history", session.token)).json()) as { trips: { tripId: string; stats: { outcome: string; calculatedSavedS: null } }[] };
  assert.deepEqual(
    list.trips.map((x) => [x.tripId, x.stats.outcome, x.stats.calculatedSavedS]),
    [["T9", "cancelled", null]],
  );
  assert.equal((await get("/api/trips/T9", session.token)).status, 200);
  assert.equal((await get("/api/trips/OTHER", session.token)).status, 404);
});
