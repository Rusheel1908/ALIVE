/**
 * The demo engine: plays one scenario over the shared demo route (data/demo-route.json) as a
 * simulated trip, compressed into presentation time, and reports frames and events.
 *
 * It is separate from the live coordinator: no driver, no trip, no signal is touched. Everything
 * it reports is simulated, the signals are demo points, and all timings are illustrative.
 *
 * A scenario is planned up front from story time (the journey as it would happen, in seconds):
 *   legs        where the ambulance is (driving between two distances, or waiting at a signal)
 *   events      what happens and when (signal states, link lost / back, arrival)
 * frameAt(plan, t) reads both at any story time, so the engine only has to advance a clock.
 */
import type { DemoRoute, LatLngTuple } from "./demoRoute.js";
import { haversineM } from "./demoRoute.js";

export type ScenarioId = "without-alive" | "with-alive" | "signal-failure" | "internet-loss";

export type SignalState =
  | "normal" // running its usual cycle; nothing asked of it
  | "red" // the ambulance is stopped at it
  | "requested" // ALIVE has asked it for a green
  | "green" // held green for the ambulance
  | "fault" // asked for a green, never confirmed
  | "passed" // the ambulance is through (without ALIVE, or after a fault)
  | "restored"; // ALIVE has handed it back to its usual cycle

export type Via = "server" | "lora";

/** Illustrative, configurable. Defaults below; any of them can be overridden when starting. */
export type DemoSettings = {
  /** Story seconds per presentation second. Default: withAlive.journeyS / withAlive.presentationS. */
  speed: number;
  /** ALIVE asks a signal for a green this many story seconds before the ambulance reaches it. */
  requestLeadS: number;
  /** ...and the signal is green this many seconds before. */
  greenLeadS: number;
  /** ...and back to its usual cycle this many seconds after the ambulance has passed. */
  restoreAfterS: number;
  /** signal-failure: the signal that never confirms, how long ALIVE waits before raising it, and how long the ambulance then waits there. */
  failedSignalId: string;
  confirmTimeoutS: number;
  failureWaitS: number;
  /** internet-loss: the stretch of route (metres along) where the phone has no internet. */
  offlineFromM: number;
  offlineToM: number;
};

export type Leg =
  | { kind: "drive"; fromM: number; toM: number; startS: number; endS: number }
  | { kind: "wait"; atM: number; signalId: string; startS: number; endS: number };

export type DemoEventKind = "start" | "signal" | "link" | "arrived";
export type DemoEvent = { atS: number; kind: DemoEventKind; text: string; signalId?: string; state?: SignalState; via?: Via; online?: boolean };

export type DemoPlan = { scenario: ScenarioId; settings: DemoSettings; durationS: number; legs: Leg[]; events: DemoEvent[]; route: DemoRoute };

export type DemoFrame = {
  scenario: ScenarioId;
  storyS: number;
  durationS: number;
  distanceAlongM: number;
  lat: number;
  lng: number;
  /** The signal the ambulance is stopped at, if any. */
  waitingAt: string | null;
  online: boolean;
  /** Where the position comes from: GPS through the server, or estimated while the phone is offline. */
  position: "gps" | "estimated";
  signals: { id: string; state: SignalState; via: Via | null }[];
  done: boolean;
  simulated: true;
};

export const SCENARIOS: { id: ScenarioId; title: string; summary: string }[] = [
  { id: "without-alive", title: "Without ALIVE", summary: "The ambulance stops at every red signal." },
  { id: "with-alive", title: "With ALIVE", summary: "Each signal is asked for a green ahead of the ambulance and handed back after it." },
  { id: "signal-failure", title: "Signal 03 failure", summary: "One signal never confirms its green; the driver and control room are warned and the ambulance crosses with caution." },
  { id: "internet-loss", title: "Driver loses internet", summary: "The phone goes offline mid-route; signals carry on over the LoRa relay with the estimated position." },
];

export const isScenarioId = (x: unknown): x is ScenarioId => SCENARIOS.some((s) => s.id === x);

export function defaultSettings(route: DemoRoute): DemoSettings {
  const along = (id: string) => route.signals.find((s) => s.id === id)?.distanceAlongM;
  const mid = (a: string, b: string, fallback: number) => {
    const x = along(a);
    const y = along(b);
    return x !== undefined && y !== undefined ? Math.round((x + y) / 2) : fallback;
  };
  const D = route.route.distanceM;
  return {
    speed: route.timings.withAlive.journeyS / route.timings.withAlive.presentationS,
    requestLeadS: 60,
    greenLeadS: 20,
    restoreAfterS: 10,
    failedSignalId: "S03",
    confirmTimeoutS: 15,
    failureWaitS: route.timings.withoutAlive.waitsS.S03 ?? 120,
    offlineFromM: mid("S02", "S03", D * 0.4),
    offlineToM: mid("S04", "S05", D * 0.85),
  };
}

/** Plans a scenario: where the ambulance is and what happens, in story seconds. */
export function planScenario(route: DemoRoute, scenario: ScenarioId, overrides: Partial<DemoSettings> = {}): DemoPlan {
  const settings = { ...defaultSettings(route), ...overrides };
  const D = route.route.distanceM;
  const signals = route.signals;
  const t = route.timings;
  const alive = scenario !== "without-alive";

  // Where the ambulance waits, and its driving speed. Without ALIVE it waits at every signal;
  // with ALIVE only at a signal that failed.
  const waits = new Map<string, number>();
  if (!alive) for (const s of signals) waits.set(s.id, t.withoutAlive.waitsS[s.id] ?? 0);
  if (scenario === "signal-failure") waits.set(settings.failedSignalId, settings.failureWaitS);
  const speedMps = D / (alive ? t.withAlive.journeyS : t.withoutAlive.driveS);

  const legs: Leg[] = [];
  let atM = 0;
  let atS = 0;
  const driveTo = (toM: number) => {
    if (toM <= atM) return;
    const endS = atS + (toM - atM) / speedMps;
    legs.push({ kind: "drive", fromM: atM, toM, startS: atS, endS });
    atM = toM;
    atS = endS;
  };
  const arriveS = new Map<string, number>();
  const leaveS = new Map<string, number>();
  for (const s of signals) {
    driveTo(s.distanceAlongM);
    arriveS.set(s.id, atS);
    const w = waits.get(s.id) ?? 0;
    if (w > 0) {
      legs.push({ kind: "wait", atM, signalId: s.id, startS: atS, endS: atS + w });
      atS += w;
    }
    leaveS.set(s.id, atS);
  }
  driveTo(D);
  const durationS = atS;

  const plan: DemoPlan = { scenario, settings, durationS, legs, events: [], route };
  const events = plan.events;
  const online = (s: number) => {
    if (scenario !== "internet-loss") return true;
    const m = positionAt(plan, s).distanceAlongM;
    return m < settings.offlineFromM || m >= settings.offlineToM;
  };
  const via = (s: number): Via => (online(s) ? "server" : "lora");
  const at = (s: number) => Math.max(0, Math.min(durationS, s));

  events.push({ atS: 0, kind: "start", text: `${SCENARIOS.find((x) => x.id === scenario)!.title}: leaving ${route.start.name} for ${route.destination.name}` });

  for (const s of signals) {
    const arrive = arriveS.get(s.id)!;
    const leave = leaveS.get(s.id)!;
    const sig = (atS: number, state: SignalState, text: string, v?: Via) => events.push({ atS: at(atS), kind: "signal", signalId: s.id, state, text: `${s.id} ${s.name}: ${text}`, ...(v ? { via: v } : {}) });

    if (!alive) {
      sig(arrive, "red", `red, ambulance waits ${Math.round(leave - arrive)} s`);
      sig(leave, "passed", "green at last, ambulance through");
      continue;
    }
    const reqS = at(arrive - settings.requestLeadS);
    const v = via(reqS);
    sig(reqS, "requested", `green requested ${v === "lora" ? "over the LoRa relay (phone offline, estimated position)" : "by the server"}`, v);
    if (scenario === "signal-failure" && s.id === settings.failedSignalId) {
      sig(Math.min(reqS + settings.confirmTimeoutS, arrive), "fault", "no confirmation; driver and control room warned, ambulance will stop and cross with caution", v);
      sig(leave, "passed", "ambulance crossed with caution");
      continue;
    }
    sig(Math.max(reqS, arrive - settings.greenLeadS), "green", "held green for the ambulance", v);
    sig(leave + settings.restoreAfterS, "restored", "back to its usual cycle", via(at(leave + settings.restoreAfterS)));
  }

  if (scenario === "internet-loss") {
    const timeAt = (m: number) => timeAtDistance(plan, m);
    events.push({ atS: timeAt(settings.offlineFromM), kind: "link", online: false, text: "phone lost its internet: the app keeps its events, signals continue over the LoRa relay with the estimated position" });
    events.push({ atS: timeAt(settings.offlineToM), kind: "link", online: true, text: "phone back online: the app sends the events it kept, GPS position again" });
  }

  const totalS = Math.round(durationS);
  events.push({ atS: durationS, kind: "arrived", text: `arrived at ${route.destination.name} after ${Math.floor(totalS / 60)} min ${totalS % 60} s (illustrative)` });
  // Stable sort: events at the same moment keep the order they were planned in.
  events.sort((a, b) => a.atS - b.atS);
  return plan;
}

function timeAtDistance(plan: DemoPlan, m: number): number {
  for (const l of plan.legs) if (l.kind === "drive" && m >= l.fromM && m <= l.toM) return l.startS + ((m - l.fromM) / (l.toM - l.fromM)) * (l.endS - l.startS);
  return m <= 0 ? 0 : plan.durationS;
}

function positionAt(plan: DemoPlan, s: number): { distanceAlongM: number; waitingAt: string | null } {
  for (const l of plan.legs) {
    if (s < l.startS || s > l.endS) continue;
    if (l.kind === "wait") return { distanceAlongM: l.atM, waitingAt: s < l.endS ? l.signalId : null };
    return { distanceAlongM: l.fromM + ((s - l.startS) / (l.endS - l.startS)) * (l.toM - l.fromM), waitingAt: null };
  }
  return { distanceAlongM: s <= 0 ? 0 : plan.route.route.distanceM, waitingAt: null };
}

const lineLengthM = (line: LatLngTuple[]) => line.reduce((m, p, i) => (i ? m + haversineM(line[i - 1], p) : 0), 0);

/** The point a distance along the route geometry. */
export function pointAlong(line: LatLngTuple[], m: number): LatLngTuple {
  let walked = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const seg = haversineM(line[i], line[i + 1]);
    if (walked + seg >= m && seg > 0) {
      const f = (m - walked) / seg;
      return [line[i][0] + f * (line[i + 1][0] - line[i][0]), line[i][1] + f * (line[i + 1][1] - line[i][1])];
    }
    walked += seg;
  }
  return line[line.length - 1];
}

/** The state of the whole demo at a story time. */
export function frameAt(plan: DemoPlan, storyS: number): DemoFrame {
  const s = Math.max(0, Math.min(plan.durationS, storyS));
  const pos = positionAt(plan, s);
  // OSRM's distance and the geometry's own length differ by a few metres; scale to the geometry.
  const geo = plan.route.route.geometry;
  const [lat, lng] = pointAlong(geo, pos.distanceAlongM * (lineLengthM(geo) / plan.route.route.distanceM));
  const past = plan.events.filter((e) => e.atS <= s);
  const signals = plan.route.signals.map((sig) => {
    const last = past.filter((e) => e.signalId === sig.id).at(-1);
    return { id: sig.id, state: last?.state ?? ("normal" as SignalState), via: last?.via ?? null };
  });
  const link = past.filter((e) => e.kind === "link").at(-1);
  const online = link?.online ?? true;
  return {
    scenario: plan.scenario,
    storyS: s,
    durationS: plan.durationS,
    distanceAlongM: pos.distanceAlongM,
    lat,
    lng,
    waitingAt: pos.waitingAt,
    online,
    position: online ? "gps" : "estimated",
    signals,
    done: s >= plan.durationS,
    simulated: true,
  };
}

export type DemoStatus = { scenario: ScenarioId; state: "running" | "paused" | "done"; storyS: number; durationS: number; presentationS: number; speed: number };

/**
 * Runs one scenario at a time on a clock. emit("demo:frame", frame) on every tick and
 * emit("demo:event", event) as each planned event comes due; emit("demo:status", status) on
 * start, pause, resume, stop and finish (null after stop).
 */
export class DemoEngine {
  private plan: DemoPlan | null = null;
  private storyS = 0;
  private lastAt = 0;
  private paused = false;
  private nextEvent = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private route: DemoRoute,
    private emit: (event: "demo:frame" | "demo:event" | "demo:status", payload: unknown) => void,
    private opts: { now?: () => number; tickMs?: number; log?: (text: string) => void; autoTick?: boolean } = {},
  ) {}

  private now() {
    return (this.opts.now ?? Date.now)();
  }

  scenarios() {
    return SCENARIOS.map((s) => {
      const p = planScenario(this.route, s.id);
      return { ...s, storyS: Math.round(p.durationS), presentationS: Math.round(p.durationS / p.settings.speed) };
    });
  }

  start(scenario: ScenarioId, overrides: Partial<DemoSettings> = {}): DemoStatus {
    this.stopTimer();
    this.plan = planScenario(this.route, scenario, overrides);
    this.storyS = 0;
    this.nextEvent = 0;
    this.paused = false;
    this.lastAt = this.now();
    this.opts.log?.(`demo started: ${scenario} (simulated, illustrative timings)`);
    if (this.opts.autoTick !== false) this.timer = setInterval(() => this.tick(), this.opts.tickMs ?? 250);
    this.emit("demo:status", this.status());
    this.tick();
    return this.status()!;
  }

  pause() {
    if (!this.plan || this.paused || this.done()) return this.status();
    this.tick();
    this.paused = true;
    this.emit("demo:status", this.status());
    return this.status();
  }

  resume() {
    if (!this.plan || !this.paused) return this.status();
    this.paused = false;
    this.lastAt = this.now();
    this.emit("demo:status", this.status());
    return this.status();
  }

  stop() {
    this.stopTimer();
    if (this.plan) this.opts.log?.(`demo stopped: ${this.plan.scenario}`);
    this.plan = null;
    this.emit("demo:status", null);
    return null;
  }

  status(): DemoStatus | null {
    const p = this.plan;
    if (!p) return null;
    return {
      scenario: p.scenario,
      state: this.done() ? "done" : this.paused ? "paused" : "running",
      storyS: this.storyS,
      durationS: p.durationS,
      presentationS: p.durationS / p.settings.speed,
      speed: p.settings.speed,
    };
  }

  frame(): DemoFrame | null {
    return this.plan ? frameAt(this.plan, this.storyS) : null;
  }

  /** Advances the story clock to now and reports what happened. Called by the timer (or tests). */
  tick() {
    const p = this.plan;
    if (!p || this.paused) return;
    const now = this.now();
    this.storyS = Math.min(p.durationS, this.storyS + ((now - this.lastAt) / 1000) * p.settings.speed);
    this.lastAt = now;
    while (this.nextEvent < p.events.length && p.events[this.nextEvent].atS <= this.storyS) this.emit("demo:event", p.events[this.nextEvent++]);
    this.emit("demo:frame", frameAt(p, this.storyS));
    if (this.done()) {
      this.stopTimer();
      this.opts.log?.(`demo finished: ${p.scenario}`);
      this.emit("demo:status", this.status());
    }
  }

  private done() {
    return !!this.plan && this.storyS >= this.plan.durationS;
  }

  private stopTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
