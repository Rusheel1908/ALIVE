/**
 * The demo engine: plays one scenario over the shared demo route (data/demo-route.json) as a
 * simulated trip, compressed into presentation time, and reports frames and events.
 *
 * It is separate from the live coordinator: no driver, no trip, no signal is touched. Everything
 * it reports is simulated, the signals are demo points, and all timings are illustrative.
 *
 * A scenario is planned up front from story time (the journey as it would happen, in seconds):
 *   legs        where the ambulance is (driving between two distances, or waiting at a signal)
 *   events      what happens and when (signal states, the signal network, link lost / back, arrival)
 * frameAt(plan, t) reads both at any story time, so the engine only has to advance a clock, and
 * the same scenario and settings always play out the same way.
 *
 * Signal 03 failure uses the simulated signal network (demoSignalNetwork.ts): the controller goes
 * quiet, its neighbours report it, the server suspects then confirms it, Dr Darwin Brain replans
 * without it, and it is put back only after its checks pass.
 *
 * Driver loses internet: while the phone is offline the position is estimated from the last GPS
 * fix, with a confidence that drops as that fix gets older. Below a threshold no new green is
 * requested. When the phone is back, the estimate is compared with the real position and the
 * arrival times are recalculated.
 */
import type { DemoRoute, DemoSignal, LatLngTuple } from "./demoRoute.js";
import { haversineM } from "./demoRoute.js";
import {
  defaultNetworkSettings,
  isUp,
  lastHeartbeatS,
  relayPlan,
  simulateNetwork,
  type ControllerFault,
  type Health,
  type NetworkSettings,
  type RelayHop,
} from "./demoSignalNetwork.js";

export type ScenarioId = "without-alive" | "with-alive" | "signal-failure" | "internet-loss";

export type SignalState =
  | "normal" // running its usual cycle; nothing asked of it
  | "red" // the ambulance is stopped at it
  | "requested" // ALIVE has asked it for a green
  | "green" // held green for the ambulance
  | "fault" // asked for a green, never confirmed
  | "passed" // the ambulance is through (without ALIVE, or after a fault)
  | "restored" // ALIVE has handed it back to its usual cycle (or put it back in the plan)
  | "suspected" // its neighbours report it silent; not confirmed yet
  | "out" // confirmed failed: out of the green plan
  | "checking" // heard again; being checked before it goes back into the plan
  | "withheld"; // no green asked: the estimated position is too uncertain

export type Via = "server" | "lora";

/** Illustrative, configurable. Defaults below; any of them can be overridden when starting. */
export type DemoSettings = NetworkSettings & {
  /** Story seconds per presentation second. Default: withAlive.journeyS / withAlive.presentationS. */
  speed: number;
  /** ALIVE asks a signal for a green this many story seconds before the ambulance reaches it. */
  requestLeadS: number;
  /** ...and the signal is green this many seconds before. */
  greenLeadS: number;
  /** ...and back to its usual cycle this many seconds after the ambulance has passed. */
  restoreAfterS: number;
  /**
   * signal-failure: the signal whose controller fails, when it goes quiet and comes back (story s,
   * negative: never), how long ALIVE waits for a green confirmation before raising a fault (used
   * when the failure is not confirmed in time), and how long the ambulance waits there.
   */
  failedSignalId: string;
  failAtS: number;
  recoverAtS: number;
  confirmTimeoutS: number;
  failureWaitS: number;
  /** internet-loss: the stretch of route (metres along) where the phone has no internet, and how much slower the ambulance really is there. */
  offlineFromM: number;
  offlineToM: number;
  offlineSpeedFactor: number;
  /** Position confidence: full while the last GPS fix is under gpsFreshS old, falling to 0 at confidenceZeroS. */
  gpsFreshS: number;
  confidenceZeroS: number;
  /** No new green is requested below this confidence (0 to 1). */
  minConfidence: number;
  /**
   * Signal failure and internet loss in an ALIVE scenario that is not theirs: set by the
   * control room's live commands (DemoEngine.failSignal, setNetwork). Unset: only in the
   * signal-failure and internet-loss scenarios.
   */
  failure?: boolean;
  internetLoss?: boolean;
};

export type Leg =
  | { kind: "drive"; fromM: number; toM: number; startS: number; endS: number }
  | { kind: "wait"; atM: number; signalId: string; startS: number; endS: number };

export type DemoEventKind = "start" | "signal" | "link" | "network" | "brain" | "position" | "arrived";
export type DemoEvent = {
  atS: number;
  kind: DemoEventKind;
  text: string;
  signalId?: string;
  state?: SignalState;
  via?: Via;
  online?: boolean;
  /** network: the controller's health, and the neighbour that reported it. */
  health?: Health;
  reporter?: string;
  /** brain: the green plan and the relay after replanning. */
  plan?: string[];
  relay?: RelayHop[];
  /** position: confidence when a green was asked or withheld; the estimate's error and new arrival times on reconnect. */
  confidence?: number;
  errorM?: number;
  etas?: { signalId: string; etaS: number }[];
};

/** While the phone is offline: the last GPS fix the estimate starts from, and when the phone is back. */
export type OfflineWindow = { fromS: number; toS: number; fromM: number; speedMps: number };

export type DemoPlan = {
  scenario: ScenarioId;
  settings: DemoSettings;
  durationS: number;
  legs: Leg[];
  events: DemoEvent[];
  route: DemoRoute;
  fault: ControllerFault | null;
  offline: OfflineWindow | null;
  /** The green plan and relay before anything fails. */
  initialPlan: { plan: string[]; relay: RelayHop[] };
};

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
  /** Age of the last GPS fix, the confidence in the position (0 to 1), and the estimate while offline. */
  positionAgeS: number;
  confidence: number;
  estimate: { distanceAlongM: number; lat: number; lng: number } | null;
  signals: { id: string; state: SignalState; via: Via | null }[];
  /** The simulated controllers: running or not, their health as the server sees it, last heartbeat. */
  controllers: { id: string; up: boolean; health: Health; lastHeartbeatS: number | null }[];
  /** The signals in the green plan, and the relay that alerts them. */
  plan: string[];
  relay: RelayHop[];
  done: boolean;
  simulated: true;
};

export const SCENARIOS: { id: ScenarioId; title: string; summary: string }[] = [
  { id: "without-alive", title: "Without ALIVE", summary: "The ambulance stops at every red signal." },
  { id: "with-alive", title: "With ALIVE", summary: "Each signal is asked for a green ahead of the ambulance and handed back after it." },
  {
    id: "signal-failure",
    title: "Signal 03 failure",
    summary: "Signal 03's controller goes quiet; its neighbours report it, the server confirms it, the plan is rebuilt without it, and it returns only after its checks pass.",
  },
  {
    id: "internet-loss",
    title: "Driver loses internet",
    summary: "The phone goes offline mid-route; the estimated position loses confidence, new greens wait for GPS, and arrival times are recalculated on reconnect.",
  },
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
  const failureWaitS = route.timings.withoutAlive.waitsS.S03 ?? 120;
  const s03 = along("S03") ?? D * 0.6;
  const s04 = along("S04");
  return {
    ...defaultNetworkSettings,
    speed: route.timings.withAlive.journeyS / route.timings.withAlive.presentationS,
    requestLeadS: 60,
    greenLeadS: 20,
    restoreAfterS: 10,
    failedSignalId: "S03",
    failAtS: 90,
    // Back 20 s after the ambulance has crossed Signal 03.
    recoverAtS: Math.round((s03 / D) * route.timings.withAlive.journeyS + failureWaitS + 20),
    confirmTimeoutS: 15,
    failureWaitS,
    offlineFromM: mid("S02", "S03", D * 0.4),
    // Back 200 m before Signal 04, so its green can still be asked in time.
    offlineToM: s04 !== undefined ? s04 - 200 : D * 0.8,
    offlineSpeedFactor: 0.8,
    gpsFreshS: 2,
    confidenceZeroS: 90,
    minConfidence: 0.5,
  };
}

const networkOf = (s: DemoSettings): NetworkSettings => ({
  heartbeatS: s.heartbeatS,
  missedBeats: s.missedBeats,
  reportsToConfirm: s.reportsToConfirm,
  suspectTimeoutS: s.suspectTimeoutS,
  checkBeats: s.checkBeats,
  loraRangeM: s.loraRangeM,
  loraHopS: s.loraHopS,
  selfTestOk: s.selfTestOk,
});

/** Confidence in the estimated position when the last GPS fix is ageS old. */
export function confidenceAt(s: Pick<DemoSettings, "gpsFreshS" | "confidenceZeroS">, ageS: number): number {
  if (ageS <= s.gpsFreshS) return 1;
  return Math.max(0, Math.min(1, 1 - (ageS - s.gpsFreshS) / Math.max(1e-9, s.confidenceZeroS - s.gpsFreshS)));
}

const pct = (c: number) => `${Math.round(c * 100)}%`;

/** Plans a scenario: where the ambulance is and what happens, in story seconds. */
export function planScenario(route: DemoRoute, scenario: ScenarioId, overrides: Partial<DemoSettings> = {}): DemoPlan {
  const settings = { ...defaultSettings(route), ...overrides };
  const D = route.route.distanceM;
  const signals = route.signals;
  const t = route.timings;
  const alive = scenario !== "without-alive";
  const failing = alive && (settings.failure ?? scenario === "signal-failure");
  const losing = alive && (settings.internetLoss ?? scenario === "internet-loss");

  // Where the ambulance waits, and its driving speed. Without ALIVE it waits at every signal;
  // with ALIVE only at a signal that failed. While the phone is offline it is slower than its
  // last GPS speed, so the estimate drifts ahead of it.
  const waits = new Map<string, number>();
  if (!alive) for (const s of signals) waits.set(s.id, t.withoutAlive.waitsS[s.id] ?? 0);
  if (failing) waits.set(settings.failedSignalId, settings.failureWaitS);
  const speedMps = D / (alive ? t.withAlive.journeyS : t.withoutAlive.driveS);
  const slow = losing && settings.offlineFromM < settings.offlineToM ? [settings.offlineFromM, settings.offlineToM] : null;
  const speedAt = (m: number) => (slow && m >= slow[0] && m < slow[1] ? speedMps * settings.offlineSpeedFactor : speedMps);

  const legs: Leg[] = [];
  let atM = 0;
  let atS = 0;
  const driveTo = (toM: number) => {
    while (atM < toM) {
      const nextM = Math.min(toM, ...(slow ?? []).filter((b) => b > atM));
      const endS = atS + (nextM - atM) / speedAt(atM);
      legs.push({ kind: "drive", fromM: atM, toM: nextM, startS: atS, endS });
      atM = nextM;
      atS = endS;
    }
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

  const plan: DemoPlan = {
    scenario,
    settings,
    durationS,
    legs,
    events: [],
    route,
    fault: null,
    offline: null,
    initialPlan: relayPlan(signals, new Set(), settings.loraRangeM),
  };
  const events = plan.events;
  const online = (s: number) => {
    if (!slow) return true;
    const m = positionAt(plan, s).distanceAlongM;
    return m < settings.offlineFromM || m >= settings.offlineToM;
  };
  const via = (s: number): Via => (online(s) ? "server" : "lora");
  const at = (s: number) => Math.max(0, Math.min(durationS, s));

  events.push({ atS: 0, kind: "start", text: `${SCENARIOS.find((x) => x.id === scenario)!.title}: leaving ${route.start.name} for ${route.destination.name}` });

  // Signal 03 failure: the signal network decides when the failure is confirmed and when it is back.
  let failedAtS: number | null = null;
  if (failing) {
    plan.fault = { signalId: settings.failedSignalId, downAtS: settings.failAtS, upAtS: settings.recoverAtS >= 0 ? settings.recoverAtS : null };
    const near = (id: string, s: number) => {
      const a = arriveS.get(id);
      const l = leaveS.get(id);
      return a !== undefined && l !== undefined && s >= a - settings.requestLeadS && s <= l + settings.restoreAfterS;
    };
    const net = simulateNetwork(signals, networkOf(settings), plan.fault, durationS, near);
    failedAtS = net.failedAtS;
    for (const e of net.events) events.push({ ...e, atS: at(e.atS) });
  }

  // Driver loses internet: the estimate runs on from the last GPS fix at the last GPS speed.
  if (slow) {
    plan.offline = { fromS: timeAtDistance(plan, settings.offlineFromM), toS: timeAtDistance(plan, settings.offlineToM), fromM: settings.offlineFromM, speedMps };
  }
  const off = plan.offline;
  const confidence = (s: number) => (off && s >= off.fromS && s < off.toS ? confidenceAt(settings, s - off.fromS) : 1);

  // Link and position events first, so a green asked at the moment the phone is back is listed after it.
  if (off) {
    events.push({ atS: off.fromS, kind: "link", online: false, text: "phone lost its internet: the app keeps its events, the position is estimated from the last GPS fix, signals continue over the LoRa relay" });
    const lowS = off.fromS + settings.gpsFreshS + (1 - settings.minConfidence) * (settings.confidenceZeroS - settings.gpsFreshS);
    if (lowS < off.toS) {
      events.push({ atS: lowS, kind: "position", confidence: settings.minConfidence, text: `position confidence below ${pct(settings.minConfidence)} (last GPS fix ${Math.round(lowS - off.fromS)} s old): no new greens until GPS is back` });
    }
  }
  // Back online before the hospital (a live "net off" with no "net on" stays offline to the end).
  if (off && settings.offlineToM < D) {
    events.push({ atS: off.toS, kind: "link", online: true, text: "phone back online: the app sends the events it kept, GPS position again" });
    const predictedM = Math.min(D, off.fromM + off.speedMps * (off.toS - off.fromS));
    const actualM = settings.offlineToM;
    const errorM = Math.round(predictedM - actualM);
    const etas = signals.filter((s) => s.distanceAlongM > actualM).map((s) => ({ signalId: s.id, etaS: Math.round((s.distanceAlongM - actualM) / speedMps) }));
    events.push({
      atS: off.toS,
      kind: "position",
      confidence: 1,
      errorM,
      etas,
      text:
        `GPS back after ${Math.round(off.toS - off.fromS)} s: the estimate was ${Math.abs(errorM)} m ${errorM >= 0 ? "ahead of" : "behind"} the real position ` +
        `(${Math.round(predictedM)} m vs ${Math.round(actualM)} m along). Arrival times recalculated: ${etas.map((e) => `${e.signalId} in ${e.etaS} s`).join(", ") || "no signals left"}`,
    });
  }

  for (const s of signals) {
    const arrive = arriveS.get(s.id)!;
    const leave = leaveS.get(s.id)!;
    const sig = (atS: number, state: SignalState, text: string, v?: Via, extra: Partial<DemoEvent> = {}) =>
      events.push({ atS: at(atS), kind: "signal", signalId: s.id, state, text: `${s.id} ${s.name}: ${text}`, ...(v ? { via: v } : {}), ...extra });
    const greenAndRestore = (greenS: number, v: Via) => {
      sig(greenS, "green", "held green for the ambulance", v);
      sig(leave + settings.restoreAfterS, "restored", "back to its usual cycle", via(at(leave + settings.restoreAfterS)));
    };

    if (!alive) {
      sig(arrive, "red", `red, ambulance waits ${Math.round(leave - arrive)} s`);
      sig(leave, "passed", "green at last, ambulance through");
      continue;
    }
    const reqS = at(arrive - settings.requestLeadS);

    if (failing && s.id === settings.failedSignalId) {
      if (failedAtS !== null && failedAtS <= reqS) {
        // Known to be out before its green was due: nothing is asked of it.
        sig(reqS, "out", "out of the green plan, no green asked; driver warned to stop and cross with caution");
      } else {
        // Not confirmed in time: its green is asked for and never confirmed.
        const v = via(reqS);
        sig(reqS, "requested", "green requested by the server", v);
        sig(Math.min(reqS + settings.confirmTimeoutS, arrive), "fault", "no confirmation; driver and control room warned, ambulance will stop and cross with caution", v);
      }
      sig(leave, "passed", "ambulance crossed with caution");
      continue;
    }

    if (off && !online(reqS)) {
      // Offline when its green is due: asked from the estimate, if the estimate is still trusted.
      const predictedArriveS = off.fromS + (s.distanceAlongM - off.fromM) / off.speedMps;
      const askS = at(Math.max(off.fromS, predictedArriveS - settings.requestLeadS));
      const c = confidence(askS);
      if (askS < off.toS && c >= settings.minConfidence) {
        sig(askS, "requested", `green requested over the LoRa relay from the estimated position (confidence ${pct(c)})`, "lora", { confidence: c });
        greenAndRestore(Math.min(Math.max(askS, predictedArriveS - settings.greenLeadS), arrive), "lora");
        continue;
      }
      if (askS < off.toS) {
        sig(askS, "withheld", `no new green: the last GPS fix is ${Math.round(askS - off.fromS)} s old (confidence ${pct(c)}, needs ${pct(settings.minConfidence)})`, undefined, { confidence: c });
      }
      if (off.toS < arrive) {
        const ask = at(Math.max(off.toS, reqS));
        sig(ask, "requested", "green requested by the server from the recalculated arrival time", "server");
        greenAndRestore(Math.max(ask, arrive - settings.greenLeadS), "server");
      } else {
        sig(leave, "passed", "ambulance crossed with caution, no green (position too uncertain)");
      }
      continue;
    }

    const v = via(reqS);
    sig(reqS, "requested", `green requested ${v === "lora" ? "over the LoRa relay (phone offline, estimated position)" : "by the server"}`, v);
    greenAndRestore(Math.max(reqS, arrive - settings.greenLeadS), v);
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
  const scale = lineLengthM(geo) / plan.route.route.distanceM;
  const [lat, lng] = pointAlong(geo, pos.distanceAlongM * scale);
  const past = plan.events.filter((e) => e.atS <= s);
  const signals = plan.route.signals.map((sig) => {
    const last = past.filter((e) => e.signalId === sig.id && e.state).at(-1);
    return { id: sig.id, state: last?.state ?? ("normal" as SignalState), via: last?.via ?? null };
  });
  const net = networkOf(plan.settings);
  const controllers = plan.route.signals.map((sig: DemoSignal) => ({
    id: sig.id,
    up: isUp(plan.fault, sig.id, s),
    health: past.filter((e) => (e.kind === "network" || e.kind === "brain") && e.signalId === sig.id && e.health).at(-1)?.health ?? ("ok" as Health),
    lastHeartbeatS: lastHeartbeatS(plan.route.signals, net, plan.fault, sig.id, s),
  }));
  const brain = past.filter((e) => e.kind === "brain").at(-1);
  const link = past.filter((e) => e.kind === "link").at(-1);
  const online = link?.online ?? true;
  const off = plan.offline;
  const offline = !online && off !== null;
  const positionAgeS = offline ? Math.max(0, s - off.fromS) : 0;
  let estimate: DemoFrame["estimate"] = null;
  if (offline) {
    const m = Math.min(plan.route.route.distanceM, off.fromM + off.speedMps * positionAgeS);
    const [elat, elng] = pointAlong(geo, m * scale);
    estimate = { distanceAlongM: m, lat: elat, lng: elng };
  }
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
    positionAgeS,
    confidence: offline ? confidenceAt(plan.settings, positionAgeS) : 1,
    estimate,
    signals,
    controllers,
    plan: brain?.plan ?? plan.initialPlan.plan,
    relay: brain?.relay ?? plan.initialPlan.relay,
    done: s >= plan.durationS,
    simulated: true,
  };
}

export type DemoStatus = { scenario: ScenarioId; state: "running" | "paused" | "done"; storyS: number; durationS: number; presentationS: number; speed: number };

/** Why a live command was refused (the control room shows it). */
export type LiveRefusal =
  | "no_demo" // nothing running
  | "finished" // the scenario has already finished
  | "no_alive_network" // without ALIVE there is no signal network or app to act on
  | "already_failed" // the signal is already down
  | "not_failed" // nothing to restore
  | "already_passed" // the ambulance is past the signal, so its failure changes nothing
  | "once_per_run" // one failure / one connection loss per run; Reset to try again
  | "already_offline"
  | "already_online";

export type LiveResult = { status: DemoStatus | null } | { error: LiveRefusal; status: DemoStatus | null };

/** A signal fails or comes back a moment after now, so its controller is plainly up or down at now. */
const LIVE_LEAD_S = 0.01;
/** Story seconds within which a live change's event counts as happening now. */
const NOW_S = 1e-6;

/**
 * Runs one scenario at a time on a simulated clock. emit("demo:frame", frame) on every tick and
 * emit("demo:event", event) as each planned event comes due; emit("demo:status", status) on
 * start, pause, resume, speed change, reset, stop and finish (null after stop).
 */
export class DemoEngine {
  private plan: DemoPlan | null = null;
  /** The settings the scenario was started with (reset goes back to them), and the live changes since. */
  private startOverrides: Partial<DemoSettings> = {};
  private liveOverrides: Partial<DemoSettings> = {};
  private storyS = 0;
  private lastAt = 0;
  private paused = false;
  private speed = 1;
  private nextEvent = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private route: DemoRoute,
    private emit: (event: "demo:frame" | "demo:event" | "demo:status", payload: unknown) => void,
    private opts: { now?: () => number; tickMs?: number; log?: (text: string) => void; autoTick?: boolean; onEvent?: (e: DemoEvent, plan: DemoPlan) => void } = {},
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
    this.plan = planScenario(this.route, scenario, overrides);
    this.startOverrides = overrides;
    this.liveOverrides = {};
    this.speed = this.plan.settings.speed;
    this.opts.log?.(`demo started: ${scenario} (simulated, illustrative timings)`);
    return this.run();
  }

  /** Plays the same scenario again from the start, with the same settings and a clean state (live changes undone). */
  reset(): DemoStatus | null {
    if (!this.plan) return null;
    this.plan = planScenario(this.route, this.plan.scenario, this.startOverrides);
    this.liveOverrides = {};
    this.opts.log?.(`demo reset: ${this.plan.scenario}`);
    return this.run();
  }

  // ---------- live commands from the control room ----------
  // Each one plans the rest of the run again from now with changed settings. The plan is worked
  // out from story time, and every change starts after now, so what has already happened stays
  // as it was; only what is still to come changes.

  /** The failed signal's controller (Signal 03 by default) goes quiet now. */
  failSignal(): LiveResult {
    return this.live((p, f) => {
      const id = p.settings.failedSignalId;
      const sig = p.route.signals.find((s) => s.id === id);
      if (p.fault && !isUp(p.fault, id, this.storyS)) return "already_failed";
      if (p.fault && p.fault.downAtS <= this.storyS) return "once_per_run";
      if (!sig || f.distanceAlongM >= sig.distanceAlongM) return "already_passed";
      this.opts.log?.(`demo live: ${id} controller fails`);
      return { failure: true, failAtS: this.storyS + LIVE_LEAD_S, recoverAtS: -1 };
    });
  }

  /** The failed signal's controller comes back now; it rejoins the plan once its checks pass. */
  restoreSignal(): LiveResult {
    return this.live((p) => {
      const id = p.settings.failedSignalId;
      if (!p.fault || isUp(p.fault, id, this.storyS)) return "not_failed";
      this.opts.log?.(`demo live: ${id} controller back, checks start`);
      return { recoverAtS: this.storyS + LIVE_LEAD_S };
    });
  }

  /** The phone loses (false) or gets back (true) its internet now. */
  setNetwork(online: boolean): LiveResult {
    return this.live((p, f) => {
      const D = p.route.route.distanceM;
      if (!online) {
        if (!f.online) return "already_offline";
        if (p.offline && p.offline.fromS <= this.storyS) return "once_per_run";
        this.opts.log?.("demo live: phone loses its internet");
        // Offline from here until "net on" (or the hospital).
        return { internetLoss: true, offlineFromM: f.distanceAlongM, offlineToM: D };
      }
      if (f.online || !p.offline) return "already_online";
      this.opts.log?.("demo live: phone back online");
      return { offlineToM: Math.min(D, Math.max(f.distanceAlongM, p.settings.offlineFromM + 0.01)) };
    });
  }

  /** Ends the trip now: everything still to come happens at once and the ambulance is at the hospital. */
  complete(): DemoStatus | null {
    const p = this.plan;
    if (!p || this.done()) return this.status();
    this.opts.log?.(`demo completed early: ${p.scenario}`);
    this.paused = false;
    this.lastAt = this.now();
    this.advance(p.durationS);
    return this.status();
  }

  private live(change: (p: DemoPlan, f: DemoFrame) => Partial<DemoSettings> | LiveRefusal): LiveResult {
    const p = this.plan;
    if (!p) return { error: "no_demo", status: null };
    if (p.scenario === "without-alive") return { error: "no_alive_network", status: this.status() };
    this.tick();
    if (this.done()) return { error: "finished", status: this.status() };
    const c = change(p, frameAt(p, this.storyS));
    if (typeof c === "string") return { error: c, status: this.status() };
    this.liveOverrides = { ...this.liveOverrides, ...c };
    const next = planScenario(this.route, p.scenario, { ...this.startOverrides, ...this.liveOverrides });
    // What has been sent stays as it was. From the new plan come only events not already sent,
    // from now on: one due now (rounding can put it a hair either side) happens now, and an
    // event the new plan would have put in the past (history rewritten) is left out.
    const past = p.events.slice(0, this.nextEvent);
    const sent = new Set(past.map((e) => JSON.stringify(e)));
    const now = this.storyS;
    const ahead = next.events.filter((e) => e.atS >= now - NOW_S && !sent.has(JSON.stringify(e))).map((e) => (e.atS <= now + NOW_S ? { ...e, atS: now } : e));
    next.events = [...past, ...ahead];
    this.plan = next;
    this.nextEvent = past.length;
    while (this.nextEvent < next.events.length && next.events[this.nextEvent].atS <= now) {
      const e = next.events[this.nextEvent++];
      this.emit("demo:event", e);
      this.opts.onEvent?.(e, next);
    }
    this.emit("demo:status", this.status());
    this.emit("demo:frame", frameAt(next, this.storyS));
    return { status: this.status() };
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

  /** Story seconds per presentation second, from now on. */
  setSpeed(speed: number) {
    if (!this.plan || !(speed > 0) || !Number.isFinite(speed)) return this.status();
    this.tick();
    this.speed = speed;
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
      presentationS: p.durationS / this.speed,
      speed: this.speed,
    };
  }

  frame(): DemoFrame | null {
    return this.plan ? frameAt(this.plan, this.storyS) : null;
  }

  /** The plan being played (read-only use: the hardware view derives its state from it). */
  currentPlan(): DemoPlan | null {
    return this.plan;
  }

  /** Advances the story clock to now and reports what happened. Called by the timer (or tests). */
  tick() {
    const p = this.plan;
    if (!p || this.paused) return;
    this.advance(Math.min(p.durationS, this.storyS + ((this.now() - this.lastAt) / 1000) * this.speed));
  }

  private advance(toS: number) {
    const p = this.plan!;
    this.storyS = toS;
    this.lastAt = this.now();
    while (this.nextEvent < p.events.length && p.events[this.nextEvent].atS <= this.storyS) {
      const e = p.events[this.nextEvent++];
      this.emit("demo:event", e);
      this.opts.onEvent?.(e, p);
    }
    this.emit("demo:frame", frameAt(p, this.storyS));
    if (this.done()) {
      this.stopTimer();
      this.opts.log?.(`demo finished: ${p.scenario}`);
      this.emit("demo:status", this.status());
    }
  }

  /** Starts the current plan from story time 0. */
  private run(): DemoStatus {
    this.stopTimer();
    this.storyS = 0;
    this.nextEvent = 0;
    this.paused = false;
    this.lastAt = this.now();
    if (this.opts.autoTick !== false) this.timer = setInterval(() => this.tick(), this.opts.tickMs ?? 250);
    this.emit("demo:status", this.status());
    this.tick();
    return this.status()!;
  }

  private done() {
    return !!this.plan && this.storyS >= this.plan.durationS;
  }

  private stopTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
