import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { io as connect } from "socket.io-client";
import { openDb } from "../src/db.js";
import { DemoEngine, planScenario, type DemoStatus } from "../src/demoEngine.js";
import { loadDemoRoute } from "../src/demoRoute.js";
import {
  cameraParams,
  cameraStateAt,
  freeSpaceLossDb,
  hardwareFrame,
  hardwareModel,
  type HardwareFrame,
  linkBudget,
  loadSolarProfile,
  loraParams,
  packetsBetween,
  passageTimes,
  pathLossDb,
  powerParams,
  simulateDay,
  socAt,
  timeOnAirMs,
  uploadS,
} from "../src/demoHardware.js";

import { createAliveServer } from "../src/server.js";

const route = loadDemoRoute("data/demo-route.json");
const profile = loadSolarProfile("data/solar-blr.json");
const ctx = { profile };
const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol;

// ---------- LoRa ----------

test("time on air: Semtech formula, worked by hand", () => {
  // SF7, 125 kHz, CR 4/5, 8 preamble, explicit header, CRC, 10 bytes:
  // Tsym 1.024 ms; preamble 12.25 Tsym; payload 8 + ceil(96/28)*5 = 28 symbols; 40.25 Tsym = 41.216 ms.
  assert.ok(near(timeOnAirMs(10, { ...loraParams, spreadingFactor: 7 }).totalMs, 41.216));
  // SF9, 12 bytes: Tsym 4.096 ms; payload 8 + ceil(104/36)*5 = 23 symbols; 35.25 Tsym = 144.384 ms.
  const sf9 = timeOnAirMs(12, { ...loraParams, spreadingFactor: 9 });
  assert.equal(sf9.payloadSymbols, 23);
  assert.ok(near(sf9.totalMs, 144.384));
  // SF12 symbols are 32.768 ms, so low data rate optimisation turns on (DE = 1): payload 8 + ceil(64/40)*5 = 18.
  const sf12 = timeOnAirMs(10, { ...loraParams, spreadingFactor: 12 });
  assert.equal(sf12.payloadSymbols, 18);
  assert.ok(near(sf12.totalMs, (12.25 + 18) * 32.768));
  // Implicit header and no CRC shorten it; a longer payload never makes it shorter.
  assert.ok(timeOnAirMs(10, { ...loraParams, explicitHeader: false, crc: false }).totalMs < timeOnAirMs(10).totalMs);
  for (let b = 1; b < 60; b++) assert.ok(timeOnAirMs(b + 1).totalMs >= timeOnAirMs(b).totalMs);
});

test("path loss: free space at the reference distance, rising with distance, deterministic", () => {
  assert.ok(near(pathLossDb(1), freeSpaceLossDb(1, loraParams.frequencyMHz)));
  // 10·n dB per decade.
  assert.ok(near(pathLossDb(1000) - pathLossDb(100), 10 * loraParams.pathLossExponent, 1e-9));
  let last = -Infinity;
  for (let d = 10; d <= 5000; d += 10) {
    const pl = pathLossDb(d);
    assert.ok(pl > last);
    last = pl;
  }
  assert.deepEqual(linkBudget(950), linkBudget(950));
  const b = linkBudget(950);
  assert.ok(near(b.snrDb, b.rssiDbm - b.noiseFloorDbm, 0.11));
  assert.ok(near(b.marginDb, b.rssiDbm - b.sensitivityDbm, 0.11));
});

test("the hops on the demo route: all within the 2 km rule, budgets from the real distances", () => {
  const m = hardwareModel(route, profile, 5, 2000);
  assert.deepEqual(
    m.hops.map((h) => [h.from, h.to, h.distanceM, h.inRange]),
    [
      ["S01", "S02", 633, true],
      ["S02", "S03", 950, true],
      ["S03", "S04", 537, true],
      ["S04", "S05", 328, true],
    ],
  );
  // Shorter hop, more margin.
  assert.ok(m.hops[3].marginDb > m.hops[1].marginDb);
});

// ---------- packets ----------

test("packet routing: the first signal through the server, the rest direct over LoRa", () => {
  const p = planScenario(route, "with-alive");
  const all = packetsBetween(p, 0, p.durationS);
  const req = all.filter((x) => x.kind === "green-request");
  assert.deepEqual(
    req.map((x) => [x.from, x.to, x.path]),
    [
      ["server", "S01", "server"],
      ["S01", "S02", "lora"],
      ["S02", "S03", "lora"],
      ["S03", "S04", "lora"],
      ["S04", "S05", "lora"],
    ],
  );
  const acks = all.filter((x) => x.kind === "ack");
  assert.deepEqual(acks.map((x) => [x.from, x.to]), [["S01", "server"], ["S02", "S01"], ["S03", "S02"], ["S04", "S03"], ["S05", "S04"]]);
  assert.ok(all.every((x) => !x.lost));
  // LoRa packets carry their time on air; GPS and camera packets do not.
  for (const x of all) assert.equal(x.airtimeMs === null, x.path === "cellular" || x.path === "camera");
  // Heartbeats: every 5 s from each controller, heard by its route neighbours.
  const s03 = all.filter((x) => x.kind === "heartbeat" && x.from === "S03");
  assert.deepEqual([...new Set(s03.map((x) => x.to))].sort(), ["S02", "S04"]);
  assert.ok(s03.length >= 2 * Math.floor(p.durationS / 5));
  // GPS every 5 s while online, into the server.
  assert.ok(all.filter((x) => x.kind === "gps").every((x) => x.from === "ambulance" && x.to === "server"));
});

test("without ALIVE there is no ALIVE traffic, camera or corridor", () => {
  const p = planScenario(route, "without-alive");
  assert.equal(packetsBetween(p, 0, p.durationS).length, 0);
  const f = hardwareFrame(p, p.durationS / 2, ctx);
  assert.equal(f.aliveActive, false);
  assert.ok(f.controllers.every((c) => c.camera === "off" && c.radio === "off" && c.output.mode !== "corridor"));
});

test("internet loss: no GPS packets while the phone is offline", () => {
  const p = planScenario(route, "internet-loss");
  const off = p.offline!;
  const gps = packetsBetween(p, 0, p.durationS).filter((x) => x.kind === "gps");
  assert.ok(gps.length > 0);
  assert.ok(gps.every((x) => x.atS < off.fromS || x.atS >= off.toS));
});

// ---------- camera ----------

test("camera timing: sleep, wake ahead of the ambulance, capture, upload, detect, confirm, sleep", () => {
  const p = planScenario(route, "with-alive");
  const { arriveS, passS } = passageTimes(p).get("S02")!;
  const c = cameraParams;
  const wake = arriveS - p.settings.requestLeadS;
  const result = passS + c.captureAfterS + uploadS() + c.eyeLatencyS;
  const at = (t: number) => cameraStateAt(p, "S02", t);
  assert.equal(at(wake - 1), "sleep");
  assert.equal(at(wake + 1), "awake");
  assert.equal(at(passS - c.captureBeforeS + 0.1), "capturing");
  assert.equal(at(passS + c.captureAfterS + 0.1), "uploading");
  assert.equal(at(passS + c.captureAfterS + uploadS() + 0.1), "detecting");
  assert.equal(at(result + 0.1), "confirmed");
  assert.equal(at(Math.max(result + c.holdS, passS + p.settings.restoreAfterS) + 0.1), "sleep");
  // The frames go to the Eye and the result comes back to the server, in that order.
  const flow = packetsBetween(p, passS - 1, result + 1).filter((x) => (x.kind === "image" && x.from === "S02") || x.kind === "detection");
  assert.deepEqual(flow.map((x) => [x.kind, x.from, x.to]), [["image", "S02", "eye"], ["detection", "eye", "server"]]);
  assert.ok(flow.every((x) => x.text.includes("frames") || x.text.includes("SIMULATED")));
});

// ---------- solar ----------

test("solar: PVGIS profile, energy balance over 24 hours, deterministic", () => {
  assert.match(profile.source, /PVGIS/);
  for (const m of [1, 4, 7, 10]) {
    const d = simulateDay(profile, powerParams, m, 5);
    assert.equal(d.steps.length, 97);
    // Dark at night, producing at midday.
    assert.equal(d.steps[8].solarW, 0); // 02:00
    assert.ok(d.steps[48].solarW > 20); // 12:00
    // Start + charged - used - curtailed = end.
    const end = powerParams.startSocPct + ((d.solarWh * powerParams.chargeEfficiency - d.loadWh - d.curtailedWh * 1) / powerParams.batteryWh) * 100;
    assert.ok(near(end, d.endSocPct, 0.5), `month ${m}: ${end} vs ${d.endSocPct}`);
    assert.ok(d.steps.every((s) => s.socPct >= 0 && s.socPct <= 100));
    // The battery drains overnight.
    assert.ok(d.steps[24].socPct < d.steps[0].socPct);
    assert.ok(near(socAt(d, 0), powerParams.startSocPct));
    assert.deepEqual(simulateDay(profile, powerParams, m, 5), d);
  }
});

// ---------- determinism, reset, Signal 03 ----------

test("determinism: the same plan and time give the same hardware frame; a re-planned scenario (reset) starts identically", () => {
  for (const s of ["with-alive", "signal-failure", "internet-loss"] as const) {
    const a = planScenario(route, s);
    const b = planScenario(route, s);
    for (const t of [0, 47.5, 133, 260, a.durationS]) assert.deepEqual(hardwareFrame(a, t, ctx), hardwareFrame(b, t, ctx));
    assert.deepEqual(hardwareFrame(a, 0, ctx), hardwareFrame(planScenario(route, s), 0, ctx));
  }
});

test("Signal 03 failure: dark controller, no heartbeats, camera unavailable, packets to it lost, the others keep working", () => {
  const p = planScenario(route, "signal-failure");
  const down = p.fault!;
  const t = down.downAtS + 60;
  const f = hardwareFrame(p, t, ctx);
  const s03 = f.controllers.find((c) => c.id === "S03")!;
  assert.equal(s03.up, false);
  assert.equal(s03.radio, "off");
  assert.equal(s03.camera, "unavailable");
  assert.equal(s03.output.mode, "failed");
  for (const c of f.controllers.filter((c) => c.id !== "S03")) {
    assert.equal(c.up, true);
    assert.notEqual(c.radio, "off");
    assert.notEqual(c.output.mode, "failed");
  }
  // Its LoRa links go inactive; the relay bridges S02 to S04 directly.
  const lora = f.links.filter((l) => l.kind === "lora");
  assert.ok(lora.filter((l) => l.from === "S03" || l.to === "S03").every((l) => !l.active));
  const bridge = lora.find((l) => l.from === "S02" && l.to === "S04")!;
  assert.ok(bridge.active && bridge.inRelay && bridge.inRange);
  assert.equal(f.links.find((l) => l.id === "server:S03")!.active, false);

  const during = packetsBetween(p, down.downAtS + 1e-3, down.upAtS! - 1e-3);
  assert.equal(during.filter((x) => x.from === "S03").length, 0, "no heartbeats from S03 while it is down");
  const toS03 = during.filter((x) => x.to === "S03");
  assert.ok(toS03.length > 0 && toS03.every((x) => x.lost));
  assert.ok(during.filter((x) => x.to !== "S03").every((x) => !x.lost));
  // Its neighbours report it.
  assert.ok(during.some((x) => x.kind === "neighbour-report" && x.from === "S02"));
  assert.ok(during.some((x) => x.kind === "neighbour-report" && x.from === "S04"));
  // No camera frames from S03: it was down when the ambulance passed.
  assert.equal(packetsBetween(p, 0, p.durationS).filter((x) => x.kind === "image" && x.from === "S03").length, 0);
});

test("Signal 03 restored: back up, heartbeats again, links active", () => {
  const p = planScenario(route, "signal-failure");
  const back = p.fault!.upAtS!;
  const f = hardwareFrame(p, back + 1, ctx);
  const s03 = f.controllers.find((c) => c.id === "S03")!;
  assert.equal(s03.up, true);
  assert.notEqual(s03.output.mode, "failed");
  assert.ok(packetsBetween(p, back, back + 10).some((x) => x.kind === "heartbeat" && x.from === "S03" && !x.lost));
  assert.ok(f.links.filter((l) => l.kind === "lora" && (l.from === "S03" || l.to === "S03") && l.to !== "S04").every((l) => l.active));
});

test("every hardware frame is marked simulated and With ALIVE stays 420 s", () => {
  const p = planScenario(route, "with-alive");
  assert.ok(near(p.durationS, 420, 0.5));
  const f = hardwareFrame(p, 100, ctx);
  assert.equal(f.simulated, true);
  assert.match(f.note, /SIMULATED/);
  assert.match(f.note, /ILLUSTRATIVE/);
});

// ---------- driven by the real engine and server ----------

test("live fail and restore through the engine: the hardware follows the engine's plan, and reset starts clean", () => {
  let now = 0;
  const engine = new DemoEngine(route, () => {}, { now: () => now, autoTick: false });
  engine.start("with-alive", { speed: 10 });
  const run = (ms: number) => {
    now += ms;
    engine.tick();
  };
  const first = hardwareFrame(engine.currentPlan()!, 0, ctx);
  run(2_000);
  assert.ok(!("error" in engine.failSignal()));
  run(4_000);
  const storyS = engine.status()!.storyS;
  const down = hardwareFrame(engine.currentPlan()!, storyS, ctx);
  assert.equal(down.controllers.find((c) => c.id === "S03")!.up, false);
  assert.equal(down.controllers.find((c) => c.id === "S03")!.camera, "unavailable");
  assert.ok(down.controllers.filter((c) => c.id !== "S03").every((c) => c.up));
  assert.ok(!("error" in engine.restoreSignal()));
  run(500);
  assert.equal(hardwareFrame(engine.currentPlan()!, engine.status()!.storyS, ctx).controllers.find((c) => c.id === "S03")!.up, true);
  engine.reset();
  assert.deepEqual(hardwareFrame(engine.currentPlan()!, 0, ctx), first);
  engine.stop();
});

test("server: the hardware model endpoint, and hardware frames to the control channel with the demo", async (t) => {
  const alive = createAliveServer({ db: openDb(":memory:"), adminKey: "secret", demoRoutePath: "data/demo-route.json", sms: null, brainUrl: "", eyeUrl: "http://127.0.0.1:9" });
  await new Promise<void>((r) => alive.httpServer.listen(0, r));
  const base = `http://localhost:${(alive.httpServer.address() as AddressInfo).port}`;
  const room = connect(`${base}/control`, { auth: { adminKey: "secret" }, query: { role: "control" }, transports: ["websocket"], forceNew: true });
  t.after(() => {
    room.close();
    alive.io.close();
  });
  const frames: (HardwareFrame | null)[] = [];
  room.on("hardware:frame", (f: HardwareFrame | null) => frames.push(f));
  await new Promise((r) => room.once("connect", r));

  const model = (await (await fetch(`${base}/api/hardware/model`)).json()) as { simulated: boolean; hops: unknown[]; day: { steps: unknown[] }; frame: HardwareFrame };
  assert.equal(model.simulated, true);
  assert.equal(model.hops.length, 4);
  assert.equal(model.day.steps.length, 97);
  assert.equal(model.frame.scenario, null, "idle before any scenario");
  const eye = (await (await fetch(`${base}/api/hardware/eye-health`)).json()) as { reachable: boolean; ok: boolean };
  assert.deepEqual([eye.reachable, eye.ok], [false, false]);
  // The 3D view's origin is allowed, the driver app's still is.
  for (const origin of ["http://localhost:5181", "http://localhost:5173"]) {
    const r = await fetch(`${base}/api/hardware/model`, { headers: { origin } });
    assert.equal(r.headers.get("access-control-allow-origin"), origin);
  }

  const ask = <T>(event: string, ...args: unknown[]) => new Promise<T>((r) => room.emit(event, ...args, r));
  await ask<{ status: DemoStatus }>("demo:start", { scenario: "signal-failure" });
  await new Promise((r) => setTimeout(r, 600));
  const last = frames.at(-1)!;
  assert.equal(last.scenario, "signal-failure");
  assert.equal(last.controllers.length, 5);
  await ask("demo:stop");
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(frames.at(-1), null);
});
