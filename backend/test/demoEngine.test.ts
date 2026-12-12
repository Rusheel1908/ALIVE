import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { io as connect } from "socket.io-client";
import { openDb } from "../src/db.js";
import { DemoEngine, frameAt, planScenario, type DemoEvent, type DemoFrame, type DemoStatus } from "../src/demoEngine.js";
import { loadDemoRoute, projectOnLine } from "../src/demoRoute.js";
import { createAliveServer } from "../src/server.js";

const PATH = "data/demo-route.json";
const route = loadDemoRoute(PATH);
const near = (a: number, b: number, tol = 0.5) => Math.abs(a - b) <= tol;
const signalEvents = (events: DemoEvent[], id: string) => events.filter((e) => e.signalId === id).map((e) => e.state);

test("without ALIVE: 20 min, red wait at every signal", () => {
  const p = planScenario(route, "without-alive");
  assert.ok(near(p.durationS, 20 * 60));
  for (const s of route.signals) {
    assert.deepEqual(signalEvents(p.events, s.id), ["red", "passed"]);
    const wait = p.legs.find((l) => l.kind === "wait" && l.signalId === s.id)!;
    assert.ok(near(wait.endS - wait.startS, route.timings.withoutAlive.waitsS[s.id], 1e-6));
    const mid = frameAt(p, (wait.startS + wait.endS) / 2);
    assert.equal(mid.waitingAt, s.id);
    assert.equal(mid.signals.find((x) => x.id === s.id)!.state, "red");
  }
  assert.equal(p.events.at(-1)!.kind, "arrived");
});

test("with ALIVE: 6.5 min shown in 30 s, every signal green before the ambulance reaches it", () => {
  const p = planScenario(route, "with-alive");
  assert.ok(near(p.durationS, route.timings.withAlive.journeyS));
  assert.ok(near(p.durationS / p.settings.speed, route.timings.withAlive.presentationS));
  assert.equal(p.legs.filter((l) => l.kind === "wait").length, 0);
  for (const s of route.signals) {
    assert.deepEqual(signalEvents(p.events, s.id), ["requested", "green", "restored"]);
    const reach = p.events.find((e) => e.signalId === s.id && e.state === "green")!.atS + p.settings.greenLeadS;
    const f = frameAt(p, reach);
    assert.ok(near(f.distanceAlongM, s.distanceAlongM, 1), `${s.id} reached at ${f.distanceAlongM}`);
    assert.equal(f.signals.find((x) => x.id === s.id)!.state, "green");
    assert.ok(p.events.filter((e) => e.signalId === s.id).every((e) => e.via === "server"));
  }
});

test("Signal 03 failure: S03 never confirms, the ambulance stops there; the others are green", () => {
  const p = planScenario(route, "signal-failure");
  assert.deepEqual(signalEvents(p.events, "S03"), ["requested", "fault", "passed"]);
  for (const id of ["S01", "S02", "S04", "S05"]) assert.deepEqual(signalEvents(p.events, id), ["requested", "green", "restored"]);
  const waits = p.legs.filter((l) => l.kind === "wait");
  assert.deepEqual(waits.map((l) => l.kind === "wait" && l.signalId), ["S03"]);
  assert.ok(near(p.durationS, route.timings.withAlive.journeyS + p.settings.failureWaitS));
  // The fault is raised before the ambulance gets there, so the driver is warned in time.
  const fault = p.events.find((e) => e.state === "fault")!;
  assert.ok(fault.atS < waits[0].startS);

  const other = planScenario(route, "signal-failure", { failedSignalId: "S05", failureWaitS: 30 });
  assert.deepEqual(signalEvents(other.events, "S05"), ["requested", "fault", "passed"]);
  assert.deepEqual(signalEvents(other.events, "S03"), ["requested", "green", "restored"]);
});

test("driver loses internet: signals carry on over LoRa with the estimated position, then the link comes back", () => {
  const p = planScenario(route, "internet-loss");
  assert.ok(near(p.durationS, route.timings.withAlive.journeyS));
  const link = p.events.filter((e) => e.kind === "link");
  assert.deepEqual(link.map((e) => e.online), [false, true]);
  const offline = frameAt(p, (link[0].atS + link[1].atS) / 2);
  assert.deepEqual([offline.online, offline.position], [false, "estimated"]);
  assert.deepEqual([frameAt(p, link[1].atS + 1).online, frameAt(p, link[1].atS + 1).position], [true, "gps"]);
  assert.ok(p.events.some((e) => e.via === "lora"), "at least one green requested over LoRa");
  assert.ok(p.events.some((e) => e.via === "server"));
  for (const s of route.signals) assert.deepEqual(signalEvents(p.events, s.id), ["requested", "green", "restored"]);
});

test("frames follow the route geometry from start to destination", () => {
  for (const id of ["without-alive", "with-alive", "signal-failure", "internet-loss"] as const) {
    const p = planScenario(route, id);
    const geo = route.route.geometry;
    const first = frameAt(p, 0);
    const last = frameAt(p, p.durationS);
    assert.deepEqual([first.lat, first.lng], geo[0]);
    assert.ok(near(last.lat, geo.at(-1)![0], 1e-6) && near(last.lng, geo.at(-1)![1], 1e-6));
    assert.equal(last.done, true);
    let prev = -1;
    for (let s = 0; s <= p.durationS; s += p.durationS / 50) {
      const f = frameAt(p, s);
      assert.ok(f.distanceAlongM >= prev, "never goes backwards");
      prev = f.distanceAlongM;
      assert.ok(projectOnLine([f.lat, f.lng], geo).offset < 1, "on the route");
      assert.equal(f.simulated, true);
    }
  }
});

test("engine: plays on a clock, emits events in order, pauses and resumes, finishes", () => {
  let now = 0;
  const seen: { event: string; payload: unknown }[] = [];
  const engine = new DemoEngine(route, (event, payload) => seen.push({ event, payload }), { now: () => now, autoTick: false });
  const of = <T>(e: string) => seen.filter((x) => x.event === e).map((x) => x.payload as T);

  engine.start("with-alive");
  assert.equal(engine.status()!.state, "running");
  // Only what is due at story time 0: the start, and S01's request (S01 is under a minute away).
  assert.deepEqual(of<DemoEvent>("demo:event").map((e) => [e.kind, e.atS]), [["start", 0], ["signal", 0]]);

  now = 10_000; // 10 s of presentation at 13x: 130 s of story
  engine.tick();
  assert.ok(near(engine.status()!.storyS, 130));
  engine.pause();
  now = 60_000;
  engine.tick();
  assert.ok(near(engine.status()!.storyS, 130), "paused");
  assert.equal(engine.status()!.state, "paused");
  engine.resume();
  now = 80_000; // another 20 s: past the 30 s presentation
  engine.tick();

  const status = of<DemoStatus | null>("demo:status").at(-1)!;
  assert.equal(status.state, "done");
  const events = of<DemoEvent>("demo:event");
  assert.deepEqual(events, planScenario(route, "with-alive").events);
  assert.equal(of<DemoFrame>("demo:frame").at(-1)!.done, true);

  engine.stop();
  assert.equal(engine.status(), null);
  assert.equal(of<DemoStatus | null>("demo:status").at(-1), null);
});

test("server: scenario list is public; the control room runs a scenario and receives it", async (t) => {
  const alive = createAliveServer({ db: openDb(":memory:"), adminKey: "secret", demoRoutePath: PATH, sms: null });
  await new Promise<void>((r) => alive.httpServer.listen(0, r));
  const base = `http://localhost:${(alive.httpServer.address() as AddressInfo).port}`;
  const room = connect(`${base}/control`, { auth: { adminKey: "secret" }, query: { role: "control" }, transports: ["websocket"], forceNew: true });
  t.after(() => {
    room.close();
    alive.io.close();
  });

  const list = (await (await fetch(`${base}/api/demo/scenarios`)).json()) as { id: string; storyS: number; presentationS: number }[];
  assert.deepEqual(list.map((s) => s.id), ["without-alive", "with-alive", "signal-failure", "internet-loss"]);
  assert.deepEqual(list.map((s) => s.storyS), [1200, 390, 510, 390]);
  assert.equal(list[1].presentationS, 30);

  await new Promise((r) => room.once("connect", r));
  const bad = await new Promise<{ error?: string }>((r) => room.emit("demo:start", { scenario: "nope" }, r));
  assert.equal(bad.error, "unknown_scenario");

  const arrived = new Promise<DemoEvent>((r) => room.on("demo:event", (e: DemoEvent) => e.kind === "arrived" && r(e)));
  const started = await new Promise<{ status: DemoStatus }>((r) => room.emit("demo:start", { scenario: "signal-failure", settings: { speed: 2000, bogus: 1 } }, r));
  assert.equal(started.status.scenario, "signal-failure");
  assert.equal(started.status.speed, 2000);
  assert.match((await arrived).text, /Sagar Hospitals/);

  const stopped = await new Promise<{ status: null }>((r) => room.emit("demo:stop", r));
  assert.equal(stopped.status, null);
});
