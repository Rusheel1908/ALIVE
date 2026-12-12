/**
 * The demo scenarios end to end: the simulated signal network (Signal 03 failure), position
 * confidence (driver loses internet), and that every scenario gives the same result on every run
 * and after a reset.
 */
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { io as connect } from "socket.io-client";
import { openDb } from "../src/db.js";
import { confidenceAt, DemoEngine, frameAt, planScenario, SCENARIOS, type DemoEvent, type DemoFrame, type DemoStatus, type ScenarioId } from "../src/demoEngine.js";
import { loadDemoRoute } from "../src/demoRoute.js";
import { defaultNetworkSettings, relayPlan, simulateNetwork, type NetworkSettings } from "../src/demoSignalNetwork.js";
import { createAliveServer, demoOverrides } from "../src/server.js";

const PATH = "data/demo-route.json";
const route = loadDemoRoute(PATH);
const signals = route.signals;
const ALL = SCENARIOS.map((s) => s.id);
const net: NetworkSettings = defaultNetworkSettings;

// ---------- signal network ----------

test("network: a quiet controller is suspected on the first report and confirmed after 2 reports plus the timeout", () => {
  const r = simulateNetwork(signals, net, { signalId: "S03", downAtS: 90, upAtS: null }, 300);
  const s03 = r.events.filter((e) => e.signalId === "S03");
  const first = s03[0];
  assert.equal(first.state, "suspected");
  assert.ok(first.reporter === "S02" || first.reporter === "S04");
  // Silent for more than 2 missed heartbeats before anyone reports it.
  assert.ok(first.atS - 90 > net.missedBeats * net.heartbeatS - net.heartbeatS);
  const reports = s03.filter((e) => e.kind === "network" && e.reporter);
  assert.deepEqual(new Set(reports.map((e) => e.reporter)), new Set(["S02", "S04"]));
  const confirmed = s03.find((e) => e.state === "out")!;
  assert.ok(confirmed.atS >= first.atS + net.suspectTimeoutS);
  assert.equal(r.failedAtS, confirmed.atS);
  // The Brain is told at once, and the relay bridges S02 to S04.
  const brain = s03.find((e) => e.kind === "brain")!;
  assert.equal(brain.atS, confirmed.atS);
  assert.deepEqual(brain.plan, ["S01", "S02", "S04", "S05"]);
  assert.ok(brain.relay!.some((h) => h.from === "S02" && h.to === "S04"));
  assert.equal(r.restoredAtS, null, "never back: stays out");
  assert.ok(!r.events.some((e) => e.signalId !== "S03"), "nobody else is suspected");
});

test("network: in the middle of the route both neighbours must report; at the end of the route one is enough", () => {
  const r = simulateNetwork(signals, net, { signalId: "S03", downAtS: 90, upAtS: null }, 300);
  const reports = r.events.filter((e) => e.reporter);
  assert.equal(reports.length, 2);
  assert.ok(r.failedAtS! >= Math.max(...reports.map((e) => e.atS)), "not before the second report");
  // Asking for more reports than there are neighbours is capped at the neighbours.
  assert.equal(simulateNetwork(signals, { ...net, reportsToConfirm: 3 }, { signalId: "S03", downAtS: 90, upAtS: null }, 300).failedAtS, r.failedAtS);
  const end = simulateNetwork(signals, net, { signalId: "S05", downAtS: 90, upAtS: null }, 300);
  assert.deepEqual([...new Set(end.events.filter((e) => e.reporter).map((e) => e.reporter))], ["S04"]);
  assert.ok(end.failedAtS !== null, "S05 has one neighbour, so its report confirms it");
});

test("network: a heartbeat heard before confirmation clears the suspicion (false alarm)", () => {
  const r = simulateNetwork(signals, net, { signalId: "S03", downAtS: 90, upAtS: 110 }, 300);
  const states = r.events.map((e) => e.state);
  assert.equal(states[0], "suspected");
  assert.ok(states.includes("normal"));
  assert.ok(!states.includes("out"));
  assert.equal(r.failedAtS, null);
  assert.ok(!r.events.some((e) => e.kind === "brain"), "the Brain is not bothered by a false alarm");
  assert.match(r.events.find((e) => e.state === "normal")!.text, /false alarm/);
});

test("network: back only after the checks pass: enough heartbeats, heard by both neighbours, self-test OK, no ambulance close", () => {
  const r = simulateNetwork(signals, net, { signalId: "S03", downAtS: 90, upAtS: 200 }, 400);
  const checking = r.events.find((e) => e.state === "checking")!;
  const back = r.events.find((e) => e.kind === "network" && e.state === "restored")!;
  assert.ok(checking.atS > 200);
  assert.ok(back.atS >= 200 + (net.checkBeats - 1) * net.heartbeatS, "waits for the heartbeats in a row");
  assert.match(back.text, /heard by S02 and S04/);
  assert.equal(r.restoredAtS, back.atS);
  assert.deepEqual(r.events.filter((e) => e.kind === "brain").at(-1)!.plan, ["S01", "S02", "S03", "S04", "S05"]);

  const failedSelfTest = simulateNetwork(signals, { ...net, selfTestOk: false }, { signalId: "S03", downAtS: 90, upAtS: 200 }, 400);
  assert.equal(failedSelfTest.restoredAtS, null);
  assert.match(failedSelfTest.events.at(-1)!.text, /self-test/);

  const ambulance = simulateNetwork(signals, net, { signalId: "S03", downAtS: 90, upAtS: 200 }, 400, (id, t) => id === "S03" && t < 300);
  assert.ok(ambulance.restoredAtS! >= 300);
  assert.equal(ambulance.events.filter((e) => /about to reach it/.test(e.text)).length, 1, "said once");
});

test("network: a relay hop longer than LoRa range goes through the server", () => {
  const { relay } = relayPlan(signals, new Set(["S03"]), 1000);
  const bridge = relay.find((h) => h.to === "S04")!;
  assert.deepEqual([bridge.from, bridge.via], ["server", "server"]);
  assert.equal(relay[0].from, "server");
});

test("frames: controllers' heartbeats and health follow the network", () => {
  const p = planScenario(route, "signal-failure");
  const at = (s: number) => frameAt(p, s).controllers.find((c) => c.id === "S03")!;
  assert.deepEqual([at(50).up, at(50).health], [true, "ok"]);
  assert.ok(at(50).lastHeartbeatS! <= 50 && at(50).lastHeartbeatS! > 50 - net.heartbeatS);
  const quiet = at(150);
  assert.deepEqual([quiet.up, quiet.health], [false, "failed"]);
  assert.ok(quiet.lastHeartbeatS! < p.settings.failAtS);
  assert.deepEqual(frameAt(p, 150).plan, ["S01", "S02", "S04", "S05"]);
  assert.deepEqual([at(p.durationS).up, at(p.durationS).health], [true, "ok"]);
  assert.ok(at(p.durationS).lastHeartbeatS! > p.settings.recoverAtS);
  // Without a failure everyone is fine all the way.
  const calm = planScenario(route, "with-alive");
  for (let s = 0; s <= calm.durationS; s += 30) assert.ok(frameAt(calm, s).controllers.every((c) => c.up && c.health === "ok"));
});

// ---------- position confidence ----------

test("confidence: full while GPS is fresh, then falls with the age of the last fix to 0", () => {
  const s = { gpsFreshS: 2, confidenceZeroS: 90 };
  assert.equal(confidenceAt(s, 0), 1);
  assert.equal(confidenceAt(s, 2), 1);
  assert.equal(confidenceAt(s, 90), 0);
  assert.equal(confidenceAt(s, 500), 0);
  let prev = 1;
  for (let age = 0; age <= 100; age += 0.5) {
    const c = confidenceAt(s, age);
    assert.ok(c <= prev);
    prev = c;
  }
});

test("internet loss: no new green below the confidence threshold; on reconnect the estimate is compared and arrival times recalculated", () => {
  const p = planScenario(route, "internet-loss");
  const off = p.offline!;
  // Every green asked while offline was asked with enough confidence.
  for (const e of p.events.filter((x) => x.state === "requested" && x.atS >= off.fromS && x.atS < off.toS)) {
    assert.equal(e.via, "lora");
    assert.ok(e.confidence! >= p.settings.minConfidence, `${e.signalId} asked at ${e.confidence}`);
  }
  const withheld = p.events.find((e) => e.state === "withheld")!;
  assert.equal(withheld.signalId, "S04");
  assert.ok(withheld.confidence! < p.settings.minConfidence);
  assert.ok(frameAt(p, withheld.atS).confidence < p.settings.minConfidence);
  // Its green is asked once the phone is back, before the ambulance reaches it.
  const asked = p.events.find((e) => e.signalId === "S04" && e.state === "requested")!;
  assert.ok(asked.atS >= off.toS);
  assert.equal(asked.via, "server");
  const green = p.events.find((e) => e.signalId === "S04" && e.state === "green")!;
  const s04 = route.signals.find((s) => s.id === "S04")!;
  assert.ok(frameAt(p, green.atS).distanceAlongM < s04.distanceAlongM);

  const recalc = p.events.find((e) => e.kind === "position" && e.etas)!;
  assert.equal(recalc.atS, off.toS);
  assert.ok(recalc.errorM! > 0, "the estimate ran ahead of the slower ambulance");
  const real = frameAt(p, off.toS - 1e-6);
  assert.ok(Math.abs(real.estimate!.distanceAlongM - real.distanceAlongM - recalc.errorM!) < 2);
  assert.deepEqual(recalc.etas!.map((e) => e.signalId), ["S04", "S05"]);
  assert.ok(recalc.etas!.every((e) => e.etaS > 0));
  assert.ok(p.events.some((e) => e.kind === "position" && e.confidence === p.settings.minConfidence), "the drop below the threshold is reported");

  // A more forgiving threshold asks S04 over LoRa instead.
  const lenient = planScenario(route, "internet-loss", { minConfidence: 0.1 });
  assert.equal(lenient.events.find((e) => e.signalId === "S04" && e.state === "requested")!.via, "lora");
  assert.ok(!lenient.events.some((e) => e.state === "withheld"));
});

// ---------- same result every run, reset gives a clean start ----------

/** Plays a whole scenario on a fake clock, ticking at the given presentation steps (ms). */
function play(scenario: ScenarioId, steps: number[], engine?: DemoEngine) {
  let now = 0;
  const seen: { event: string; payload: unknown }[] = [];
  const e = engine ?? new DemoEngine(route, (event, payload) => seen.push({ event, payload }), { now: () => now, autoTick: false });
  e.start(scenario, { speed: 100 });
  for (let i = 0; e.status()!.state !== "done"; i++) {
    now += steps[i % steps.length];
    e.tick();
  }
  return {
    events: seen.filter((x) => x.event === "demo:event").map((x) => x.payload as DemoEvent),
    last: seen.filter((x) => x.event === "demo:frame").at(-1)!.payload as DemoFrame,
  };
}

test("every scenario plans the same way every time", () => {
  for (const id of ALL) assert.deepEqual(planScenario(route, id), planScenario(route, id), id);
});

test("every scenario plays out the same events, whatever the tick timing", () => {
  for (const id of ALL) {
    const even = play(id, [250]);
    const uneven = play(id, [40, 900, 3, 333, 1500]);
    assert.deepEqual(uneven.events, even.events, id);
    assert.deepEqual(even.events, planScenario(route, id).events, id);
    assert.deepEqual(uneven.last, even.last, id);
    assert.equal(even.last.done, true);
  }
});

test("reset: the same scenario starts again clean and plays out exactly as a fresh run", () => {
  for (const id of ALL) {
    let now = 0;
    const seen: { event: string; payload: unknown }[] = [];
    const engine = new DemoEngine(route, (event, payload) => seen.push({ event, payload }), { now: () => now, autoTick: false });
    engine.start(id, { speed: 100 });
    now += 3_000; // part way: for Signal 03 failure, S03 is out by now
    engine.tick();
    engine.pause();
    const halfway = engine.frame()!;
    if (id === "signal-failure") assert.equal(halfway.controllers.find((c) => c.id === "S03")!.health, "failed");

    seen.length = 0;
    const status = engine.reset()!;
    assert.deepEqual([status.state, status.storyS, status.scenario, status.speed], ["running", 0, id, 100], "running again from 0 at the same speed");
    const clean = engine.frame()!;
    assert.deepEqual(clean, frameAt(planScenario(route, id, { speed: 100 }), 0));
    assert.ok(clean.controllers.every((c) => c.up && c.health === "ok"));
    assert.ok(clean.signals.every((s) => s.state === "normal" || s.state === "requested"));
    assert.equal(clean.plan.length, route.signals.length);
    assert.deepEqual([clean.online, clean.confidence, clean.estimate], [true, 1, null]);

    for (let i = 0; engine.status()!.state !== "done"; i++) {
      now += 250;
      engine.tick();
    }
    const events = seen.filter((x) => x.event === "demo:event").map((x) => x.payload);
    assert.deepEqual(events, play(id, [250]).events, `${id}: after a reset, the same as a fresh run`);
  }
});

test("speed: changes from now on, without changing what happens", () => {
  let now = 0;
  const seen: DemoEvent[] = [];
  const engine = new DemoEngine(route, (event, payload) => event === "demo:event" && seen.push(payload as DemoEvent), { now: () => now, autoTick: false });
  engine.start("internet-loss", { speed: 10 });
  now = 1_000;
  engine.tick();
  assert.equal(engine.status()!.storyS, 10);
  engine.setSpeed(100);
  now = 2_000;
  engine.tick();
  assert.equal(engine.status()!.storyS, 110);
  assert.equal(engine.status()!.speed, 100);
  assert.equal(engine.setSpeed(-1)!.speed, 100, "a bad speed is ignored");
  while (engine.status()!.state !== "done") {
    now += 1_000;
    engine.tick();
  }
  assert.deepEqual(seen, planScenario(route, "internet-loss").events);
});

// ---------- server ----------

test("server: control room resets and changes speed; settings from it are checked", async (t) => {
  const alive = createAliveServer({ db: openDb(":memory:"), adminKey: "secret", demoRoutePath: PATH, sms: null, brainUrl: "" });
  await new Promise<void>((r) => alive.httpServer.listen(0, r));
  const base = `http://localhost:${(alive.httpServer.address() as AddressInfo).port}`;
  const room = connect(`${base}/control`, { auth: { adminKey: "secret" }, query: { role: "control" }, transports: ["websocket"], forceNew: true });
  t.after(() => {
    room.close();
    alive.io.close();
  });
  await new Promise((r) => room.once("connect", r));
  const ask = <T>(event: string, ...args: unknown[]) => new Promise<T>((r) => room.emit(event, ...args, r));

  assert.equal((await ask<{ status: null }>("demo:reset")).status, null, "nothing to reset");
  await ask("demo:start", { scenario: "signal-failure", settings: { speed: 1 } });
  const sped = await ask<{ status: DemoStatus }>("demo:speed", 500);
  assert.equal(sped.status.speed, 500);
  assert.equal((await ask<{ error: string }>("demo:speed", "fast")).error, "bad_speed");
  await new Promise((r) => setTimeout(r, 300));
  const reset = await ask<{ status: DemoStatus }>("demo:reset");
  assert.equal(reset.status.scenario, "signal-failure");
  assert.ok(reset.status.storyS < 50, "back to the start");
  assert.equal(reset.status.speed, 500, "keeps the speed");
  await ask("demo:stop");

  assert.deepEqual(demoOverrides({ speed: 0, minConfidence: 2, recoverAtS: -1, failAtS: -5, heartbeatS: 0, selfTestOk: false, failedSignalId: "S9", loraRangeM: 800, bogus: 1 }), {
    recoverAtS: -1,
    selfTestOk: false,
    loraRangeM: 800,
  });
});

test("server: a confirmed failure in the demo is sent to Dr Darwin Brain without S03", async (t) => {
  const plans: { tripId: string; signals: { id: string }[] }[] = [];
  const brain = createServer((req: IncomingMessage, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.url === "/plan") plans.push(JSON.parse(body));
      res.writeHead(500).end();
    });
  });
  await new Promise<void>((r) => brain.listen(0, r));
  const brainUrl = `http://localhost:${(brain.address() as AddressInfo).port}`;
  const alive = createAliveServer({ db: openDb(":memory:"), adminKey: "secret", demoRoutePath: PATH, sms: null, brainUrl });
  await new Promise<void>((r) => alive.httpServer.listen(0, r));
  const base = `http://localhost:${(alive.httpServer.address() as AddressInfo).port}`;
  const room = connect(`${base}/control`, { auth: { adminKey: "secret" }, query: { role: "control" }, transports: ["websocket"], forceNew: true });
  t.after(() => {
    room.close();
    alive.io.close();
    brain.close();
  });
  await new Promise((r) => room.once("connect", r));
  const done = new Promise((r) => room.on("demo:event", (e: DemoEvent) => e.kind === "arrived" && r(e)));
  room.emit("demo:start", { scenario: "signal-failure", settings: { speed: 5000 } });
  await done;
  for (let i = 0; i < 50 && plans.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(
    plans.map((p) => p.signals.map((s) => s.id)),
    [
      ["S01", "S02", "S04", "S05"],
      ["S01", "S02", "S03", "S04", "S05"],
    ],
  );
  assert.equal(plans[0].tripId, "demo-signal-failure");
  // The Brain answering an error does not stop the demo: it is advice only.
  assert.ok(alive.liveLog.recent().some((e) => /demo: S03 confirmed failed/.test(e.text)));
});
