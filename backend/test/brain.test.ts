import assert from "node:assert/strict";
import { test } from "node:test";
import { BrainClient, type Advisor, type BrainPlan } from "../src/brain.js";
import { config } from "../src/config.js";
import type { RouteSummary, SignalStatusMessage, SignalSummary } from "../src/contract.js";
import { Coordinator } from "../src/coordinator.js";
import { parseRoute } from "../src/events.js";

const sig = (id: string, distanceAlongM: number): SignalSummary => ({ id, name: id, location: { lat: 12.97, lng: 77.59 }, distanceAlongM });
const route: RouteSummary = { distanceM: 3000, durationS: 400, provider: "test", geometry: [[12.97, 77.59], [12.99, 77.6]] };
const plan = (hops: [string, "lora" | "server", number][]): BrainPlan => ({
  signals: [],
  signalIdsMatch: true,
  relay: { hops: hops.map(([to, via, alertAtMs]) => ({ to, from: "x", via, distanceM: 500, inLoraRange: via === "lora", alertAtMs })), chains: 1, longestLoraHopM: 500, allAlertedMs: 0 },
});

class FakeBrain implements Advisor {
  plans: string[] = [];
  gpsCalls = 0;
  eta = new Map<string, number>();
  nextPlan: BrainPlan | null = null;
  ended: string[] = [];
  async plan(tripId: string) {
    this.plans.push(tripId);
    return this.nextPlan;
  }
  gps() {
    this.gpsCalls++;
  }
  etaS(_t: string, signalId: string) {
    return this.eta.get(signalId);
  }
  endTrip(tripId: string) {
    this.ended.push(tripId);
  }
}

function setup(brain: Advisor | null) {
  const sent: SignalStatusMessage[] = [];
  const c = new Coordinator((_d, m) => sent.push(m), () => {}, undefined, brain);
  const last = (id: string) => [...sent].reverse().find((m) => m.signalId === id);
  return { c, last };
}
const gps = (distanceAlongM: number, speed = 10) => ({ lat: 0, lng: 0, accuracy: 5, speed, heading: null, distanceAlongM, offRouteM: 0, lowConfidence: false });

test("the Brain's relay plan replaces the fixed hop schedule", async () => {
  const brain = new FakeBrain();
  // C is out of LoRa range of B, so the server alerts it directly at once.
  brain.nextPlan = plan([["A", "server", 0], ["B", "lora", 400], ["C", "server", 0]]);
  const { c, last } = setup(brain);
  c.startTrip("d1", "T1", [sig("A", 1000), sig("B", 2000), sig("C", 5000)], 0, route);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(brain.plans, ["T1"]);
  c.tick(1);
  assert.equal(last("C")?.state, "priority_requested");
  assert.equal(last("C")?.source, "server");
  assert.equal(last("B"), undefined);
  c.tick(400);
  assert.equal(last("B")?.source, "lora");
});

test("without a route the Brain is not asked and the fixed schedule runs", () => {
  const brain = new FakeBrain();
  const { c, last } = setup(brain);
  c.startTrip("d1", "T1", [sig("A", 1000), sig("B", 2000)], 0, null);
  assert.equal(brain.plans.length, 0);
  c.tick(config.loraHopMs);
  assert.equal(last("B")?.state, "priority_requested");
});

test("the Brain's ETA decides when a signal turns green", () => {
  const brain = new FakeBrain();
  const { c, last } = setup(brain);
  c.startTrip("d1", "T1", [sig("A", 1000)], 0, null);
  // 600 m away at 50 m/s would be 12 s by the server's own estimate (green), but the Brain
  // knows the road is slow: 40 s, so not yet.
  brain.eta.set("A", 40);
  c.gps("T1", gps(400, 50), 1_000);
  assert.equal(last("A")?.state, "priority_requested");
  assert.equal(brain.gpsCalls, 1);
  brain.eta.set("A", 12);
  c.tick(2_000);
  assert.equal(last("A")?.state, "turning_green");
});

test("ending a trip tells the Brain", () => {
  const brain = new FakeBrain();
  const { c } = setup(brain);
  c.startTrip("d1", "T1", [sig("A", 1000)], 0, route);
  c.endTrip("T1", "completed");
  assert.deepEqual(brain.ended, ["T1"]);
});

test("BrainClient keeps fresh ETAs only, and a down Brain returns null", async () => {
  let answer: unknown = { signals: [{ signalId: "A", etaS: 30 }] };
  const fakeFetch = (async () => {
    if (answer instanceof Error) throw answer;
    return new Response(JSON.stringify(answer), { status: 200 });
  }) as typeof fetch;
  const b = new BrainClient("http://brain", () => {}, 1_000, fakeFetch);
  b.gps("T1", 0, 10, 10_000);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(b.etaS("T1", "A", 12_000), 28);
  assert.equal(b.etaS("T1", "A", 20_000), undefined);
  answer = new Error("down");
  assert.equal(await b.plan("T1", route, [], 0), null);
});

test("parseRoute accepts the app's route and rejects junk", () => {
  assert.equal(parseRoute(null), null);
  assert.equal(parseRoute({ geometry: [[1, 2]] }), null);
  assert.deepEqual(parseRoute({ geometry: [[1, 2], [3, 4]], distanceM: 10 })?.geometry, [[1, 2], [3, 4]]);
});
