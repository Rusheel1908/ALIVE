import assert from "node:assert/strict";
import { test } from "node:test";
import { config } from "../src/config.js";
import type { GpsPayload, SignalStatusMessage, SignalSummary } from "../src/contract.js";
import { Coordinator } from "../src/coordinator.js";
import { Dedupe, handleEvent } from "../src/events.js";

const sig = (id: string, distanceAlongM: number): SignalSummary => ({ id, name: id, location: { lat: 12.97, lng: 77.59 }, distanceAlongM });
const gps = (distanceAlongM: number, speed: number | null = 10): GpsPayload => ({
  lat: 12.97,
  lng: 77.59,
  accuracy: 10,
  speed,
  heading: null,
  distanceAlongM,
  offRouteM: 0,
  lowConfidence: false,
});

function setup() {
  const sent: SignalStatusMessage[] = [];
  const c = new Coordinator((_d, m) => sent.push(m));
  const last = (id: string) => [...sent].reverse().find((m) => m.signalId === id);
  return { c, sent, last };
}

test("the alert reaches the first signal at once and hops down the route over LoRa", () => {
  const { c, last } = setup();
  c.startTrip("d1", "T1", [sig("B", 2000), sig("A", 1000), sig("C", 3000)], 0);
  assert.equal(last("A")?.state, "priority_requested");
  assert.equal(last("B"), undefined);
  c.tick(config.loraHopMs);
  assert.equal(last("B")?.state, "priority_requested");
  assert.equal(last("C"), undefined);
  c.tick(2 * config.loraHopMs);
  assert.equal(last("C")?.state, "priority_requested");
});

test("a signal turns green near the ambulance, then the controller confirms it", () => {
  const { c, last } = setup();
  c.startTrip("d1", "T1", [sig("A", 1000)], 0);
  c.gps("T1", gps(700), 1_000); // 300 m, 30 s away: too far
  assert.equal(last("A")?.state, "priority_requested");
  c.gps("T1", gps(880), 2_000); // 120 m away
  assert.deepEqual([last("A")?.state, last("A")?.verified], ["turning_green", false]);
  c.tick(2_000 + config.controllerConfirmMs);
  assert.deepEqual([last("A")?.state, last("A")?.verified], ["green_confirmed", true]);
});

test("passing on GPS is unverified until the camera confirms it", () => {
  const { c, last } = setup();
  c.startTrip("d1", "T1", [sig("A", 1000)], 0);
  c.gps("T1", gps(1000 + config.passMarginM + 1), 1_000);
  assert.deepEqual([last("A")?.state, last("A")?.verified, last("A")?.source], ["passed", false, "gps"]);
  assert.equal(c.cameraPassage("A", 2_000), true);
  assert.deepEqual([last("A")?.state, last("A")?.verified, last("A")?.source], ["passed", true, "camera"]);
});

test("low-confidence GPS never marks a signal passed", () => {
  const { c, last } = setup();
  c.startTrip("d1", "T1", [sig("A", 1000)], 0);
  c.gps("T1", { ...gps(1200), lowConfidence: true }, 1_000);
  assert.notEqual(last("A")?.state, "passed");
});

test("a green signal goes back to normal after 2× the expected arrival time", () => {
  const { c, last } = setup();
  c.startTrip("d1", "T1", [sig("A", 1000)], 0);
  c.gps("T1", gps(860, 10), 1_000); // 140 m at 10 m/s = 14 s, so hold 28 s
  assert.equal(last("A")?.state, "turning_green");
  c.tick(1_000 + 27_000);
  assert.equal(last("A")?.state, "green_confirmed");
  c.tick(1_000 + 28_000);
  assert.deepEqual([last("A")?.state, last("A")?.source], ["priority_requested", "timeout"]);

  // With no fresh GPS it stays normal, even after the cooldown (the estimate alone is not trusted).
  c.tick(1_000 + 28_000 + config.regreenCooldownS * 1000 + 1);
  assert.equal(last("A")?.state, "priority_requested");
  // Fresh GPS still before the signal: it may turn green again.
  c.gps("T1", gps(950, 5), 1_000 + 28_000 + config.regreenCooldownS * 1000 + 2);
  assert.equal(last("A")?.state, "turning_green");
});

test("without GPS the position is estimated forward, so signals still turn green", () => {
  const { c, last } = setup();
  c.startTrip("d1", "T1", [sig("A", 1000)], 0);
  c.gps("T1", gps(500, 10), 1_000); // 500 m away at 10 m/s
  c.tick(1_000 + 30_000); // about 300 m covered, now about 200 m / 20 s away
  assert.equal(last("A")?.state, "priority_requested");
  c.tick(1_000 + 36_000); // about 140 m away
  assert.equal(last("A")?.state, "turning_green");
});

test("a reroute keeps states of shared signals and alerts the new ones", () => {
  const { c, last, sent } = setup();
  c.startTrip("d1", "T1", [sig("A", 1000), sig("B", 2000)], 0);
  c.tick(config.loraHopMs);
  c.releaseSignals("T1", ["B"]);
  const before = sent.length;
  c.changeRoute("T1", [sig("A", 400), sig("N", 900)], 5_000);
  assert.equal(last("N")?.state, "priority_requested");
  assert.equal(sent.slice(before).filter((m) => m.signalId === "A").length, 0);
  assert.deepEqual(
    c.trips()[0].signals.map((s) => s.id),
    ["A", "N"],
  );
});

test("a new trip by the same driver ends the old one", () => {
  const { c } = setup();
  c.startTrip("d1", "T1", [sig("A", 1000)], 0);
  c.startTrip("d1", "T2", [sig("A", 1000)], 1);
  assert.deepEqual(
    c.trips().map((t) => t.tripId),
    ["T2"],
  );
});

test("events: repeats are applied once, bad or foreign events are acknowledged but ignored", () => {
  const { c } = setup();
  const deps = { coordinator: c, dedupe: new Dedupe(), log: () => {}, now: 0 };
  const evt = { eventId: "e1", type: "trip_started", driverId: "d1", tripId: "T1", at: 0, payload: { signals: [sig("A", 1000)], route: null } };
  assert.deepEqual(handleEvent(evt, "d1", deps), { ok: true });
  assert.deepEqual(handleEvent(evt, "d1", deps), { ok: true, duplicate: true });
  assert.equal(c.trips().length, 1);
  assert.equal(handleEvent({ ...evt, eventId: "e2" }, "someone-else", deps).ignored, "driver mismatch");
  assert.equal(handleEvent({ ...evt, eventId: "e3", type: "nope" }, "d1", deps).ignored, "unknown type nope");
  assert.equal(handleEvent({ eventId: "e4", type: "trip_cancelled", driverId: "d1", tripId: "T1", at: 0, payload: {} }, "d1", deps).ok, true);
  assert.equal(c.trips().length, 0);
});
