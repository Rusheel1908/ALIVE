/**
 * The control room's live demo commands: Signal 03 fail and restore, the phone's internet off
 * and on, and complete trip. Each one changes only what is still to come.
 */
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { io as connect } from "socket.io-client";
import { openDb } from "../src/db.js";
import { DemoEngine, frameAt, planScenario, type DemoEvent, type DemoFrame, type DemoStatus, type ScenarioId } from "../src/demoEngine.js";
import { loadDemoRoute } from "../src/demoRoute.js";
import { createAliveServer } from "../src/server.js";

const route = loadDemoRoute("data/demo-route.json");
const s03 = route.signals.find((s) => s.id === "S03")!;

/** An engine on a hand-driven clock, recording what it sends. */
function engineFor(scenario: ScenarioId, speed = 10) {
  let now = 0;
  const events: DemoEvent[] = [];
  const frames: DemoFrame[] = [];
  const engine = new DemoEngine(
    route,
    (event, payload) => {
      if (event === "demo:event") events.push(payload as DemoEvent);
      if (event === "demo:frame") frames.push(payload as DemoFrame);
    },
    { now: () => now, autoTick: false },
  );
  engine.start(scenario, { speed });
  const run = (ms: number) => {
    now += ms;
    engine.tick();
  };
  const toEnd = () => {
    while (engine.status()!.state !== "done") run(250);
  };
  return { engine, events, frames, run, toEnd };
}

test("live Signal 03 fail in With ALIVE: neighbours report it, it is confirmed out and the plan skips it; restore puts it back after checks", () => {
  const d = engineFor("with-alive");
  d.run(2_000); // 20 story s: well before S03
  const before = d.events.length;
  const res = d.engine.failSignal();
  assert.ok(!("error" in res), JSON.stringify(res));
  assert.deepEqual(d.events.slice(0, before), planScenario(route, "with-alive").events.slice(0, before), "the past is unchanged");

  d.run(6_000);
  const f = d.engine.frame()!;
  assert.equal(f.controllers.find((c) => c.id === "S03")!.up, false);
  assert.ok(d.events.some((e) => e.kind === "network" && e.signalId === "S03" && e.state === "suspected" && e.reporter));
  assert.ok(d.events.some((e) => e.kind === "network" && e.signalId === "S03" && e.state === "out"), "confirmed failed");
  assert.ok(!f.plan.includes("S03"), "replanned without S03");

  assert.ok(!("error" in d.engine.restoreSignal()));
  d.toEnd();
  assert.ok(d.events.some((e) => e.kind === "network" && e.signalId === "S03" && e.state === "restored"), "back after its checks");
  assert.equal(d.events.at(-1)!.kind, "arrived");
});

test("live Signal 03 fail: refused when it does not apply", () => {
  const w = engineFor("without-alive");
  assert.equal((w.engine.failSignal() as { error: string }).error, "no_alive_network");
  const d = engineFor("with-alive");
  assert.equal((d.engine.restoreSignal() as { error: string }).error, "not_failed");
  d.engine.failSignal();
  d.run(100);
  assert.equal((d.engine.failSignal() as { error: string }).error, "already_failed");
  const late = engineFor("with-alive");
  while (late.engine.frame()!.distanceAlongM <= s03.distanceAlongM) late.run(250);
  assert.equal((late.engine.failSignal() as { error: string }).error, "already_passed");
  assert.equal((new DemoEngine(route, () => {}, { autoTick: false }).failSignal() as { error: string }).error, "no_demo");
});

test("live net off and on in With ALIVE: estimated position with falling confidence, then GPS back and arrival times recalculated", () => {
  const d = engineFor("with-alive");
  d.run(5_000);
  assert.ok(!("error" in d.engine.setNetwork(false)));
  assert.equal(d.engine.frame()!.online, false, "offline at once, without the clock moving");
  assert.equal(d.events.filter((e) => e.kind === "link" && e.online === false).length, 1, "lost-internet event sent once");
  d.run(3_000);
  assert.equal(d.events.filter((e) => e.kind === "link" && e.online === false).length, 1, "and not again");
  const off = d.engine.frame()!;
  assert.equal(off.online, false);
  assert.equal(off.position, "estimated");
  assert.ok(off.estimate && off.confidence < 1 && off.positionAgeS > 0);
  assert.ok(d.events.some((e) => e.kind === "link" && e.online === false));
  assert.equal((d.engine.setNetwork(false) as { error: string }).error, "already_offline");

  assert.ok(!("error" in d.engine.setNetwork(true)));
  d.run(250);
  assert.equal(d.engine.frame()!.online, true);
  const back = d.events.find((e) => e.kind === "position" && e.etas);
  assert.ok(back && typeof back.errorM === "number", "estimate compared with the real position");
  assert.equal((d.engine.setNetwork(false) as { error: string }).error, "once_per_run");
  d.toEnd();
});

test("live net off with no net on: offline to the hospital, no reconnect", () => {
  const d = engineFor("with-alive");
  d.run(5_000);
  d.engine.setNetwork(false);
  d.toEnd();
  assert.ok(!d.events.some((e) => e.kind === "link" && e.online === true));
  assert.equal(d.events.at(-1)!.kind, "arrived");
});

test("complete trip: everything still to come happens at once; reset undoes the live changes", () => {
  const d = engineFor("with-alive");
  d.run(2_000);
  d.engine.failSignal();
  const status = d.engine.complete()!;
  assert.equal(status.state, "done");
  assert.equal(d.engine.frame()!.done, true);
  assert.equal(d.events.at(-1)!.kind, "arrived");

  const reset = d.engine.reset()!;
  assert.equal(reset.storyS, 0);
  assert.equal(reset.durationS, planScenario(route, "with-alive").durationS, "back to the plain With ALIVE run");
  assert.deepEqual(d.engine.frame(), frameAt(planScenario(route, "with-alive", { speed: 10 }), 0));
});

test("server: the control room sends the live commands", async (t) => {
  const alive = createAliveServer({ db: openDb(":memory:"), adminKey: "secret", demoRoutePath: "data/demo-route.json", sms: null, brainUrl: "" });
  await new Promise<void>((r) => alive.httpServer.listen(0, r));
  const base = `http://localhost:${(alive.httpServer.address() as AddressInfo).port}`;
  const room = connect(`${base}/control`, { auth: { adminKey: "secret" }, query: { role: "control" }, transports: ["websocket"], forceNew: true });
  t.after(() => {
    room.close();
    alive.io.close();
  });
  await new Promise((r) => room.once("connect", r));
  const ask = <T>(event: string, ...args: unknown[]) => new Promise<T>((r) => room.emit(event, ...args, r));

  assert.equal((await ask<{ error: string }>("demo:fail")).error, "no_demo");
  await ask("demo:start", { scenario: "with-alive", settings: { speed: 1 } });
  assert.equal((await ask<{ status: DemoStatus }>("demo:fail")).status.scenario, "with-alive");
  assert.equal((await ask<{ status: DemoStatus }>("demo:restore")).status.state, "running");
  assert.equal((await ask<{ error: string }>("demo:network", "off")).error, "bad_network");
  assert.ok(!("error" in (await ask<object>("demo:network", false))));
  assert.ok(!("error" in (await ask<object>("demo:network", true))));
  assert.equal((await ask<{ status: DemoStatus }>("demo:complete")).status.state, "done");
  assert.equal((await ask<{ error: string }>("demo:fail")).error, "finished");
  await ask("demo:stop");
});

test("a live change keeps what was sent as history and never sends the same event twice", () => {
  for (const [scenario, act] of [
    ["with-alive", (e: DemoEngine) => e.failSignal()],
    ["with-alive", (e: DemoEngine) => e.setNetwork(false)],
    ["internet-loss", (e: DemoEngine) => e.failSignal()],
    ["signal-failure", (e: DemoEngine) => e.setNetwork(false)],
  ] as const) {
    for (const atMs of [500, 2_500, 5_000, 9_000]) {
      const d = engineFor(scenario);
      d.run(atMs);
      const sent = d.events.map((e) => JSON.stringify(e));
      act(d.engine);
      d.toEnd();
      const all = d.events.map((e) => JSON.stringify(e));
      assert.deepEqual(all.slice(0, sent.length), sent, `${scenario} @${atMs}: history unchanged`);
      assert.equal(new Set(all).size, all.length, `${scenario} @${atMs}: nothing sent twice`);
      assert.ok(d.events.every((e, i) => i === 0 || e.atS >= d.events[i - 1].atS), `${scenario} @${atMs}: in story order`);
      assert.equal(d.events.at(-1)!.kind, "arrived");
    }
  }
});
