/**
 * The demo hardware model: what the ALIVE field hardware would be doing while a demo scenario
 * plays. It is used by the 3D hardware simulation view (frontend ?hardware).
 *
 * It is not a second engine. Everything is read from the demo engine's own plan (DemoPlan):
 * its legs (where the ambulance is), its events (signal states, network reports, replans) and
 * its fault (which controller is down). From those it derives, at any story time:
 *
 *   packets     LoRa heartbeats, green requests, acknowledgements, neighbour reports,
 *               ambulance-passed notices, plan updates, GPS fixes, camera images, Eye results
 *   links       LoRa hops between controllers with a link budget, and the server links
 *   cameras     wake, capture, upload, detection and sleep around each ambulance passage
 *   power       solar output, loads and battery charge, on a PVGIS irradiance profile
 *   outputs     what each junction's signal interface is driving
 *
 * Every function is pure: the same plan and story time always give the same result.
 *
 * All values are SIMULATED. Radio, camera and power parameters are ILLUSTRATIVE, not the
 * specifications of any real part, and no regulatory limit is implied. The solar irradiance is
 * PVGIS data (see data/solar-blr.json); the time-on-air formula is Semtech's (SX127x datasheet,
 * AN1200.13); the path loss is a log-distance model with an illustrative exponent.
 */
import { readFileSync } from "node:fs";
import type { DemoEvent, DemoPlan, SignalState } from "./demoEngine.js";
import { frameAt } from "./demoEngine.js";
import type { DemoRoute } from "./demoRoute.js";
import { haversineM } from "./demoRoute.js";
import { isUp, lastHeartbeatS, type Health, type RelayHop } from "./demoSignalNetwork.js";

// ---------------------------------------------------------------------------------------------
// LoRa: Semtech time on air and a deterministic path-loss model
// ---------------------------------------------------------------------------------------------

export type LoraParams = {
  spreadingFactor: number; // 6..12
  bandwidthHz: number;
  /** 1..4 for coding rate 4/5..4/8. */
  codingRate: number;
  preambleSymbols: number;
  explicitHeader: boolean;
  crc: boolean;
  /** Low data rate optimisation: "auto" turns it on when a symbol lasts 16 ms or more (Semtech's rule). */
  lowDataRateOptimize: boolean | "auto";
  frequencyMHz: number;
  txPowerDbm: number;
  antennaGainDbi: number;
  cableLossDb: number;
  noiseFigureDb: number;
  /** Log-distance path loss: exponent and reference distance. */
  pathLossExponent: number;
  referenceDistanceM: number;
};

/** ILLUSTRATIVE radio settings. Not a real product configuration; no regulatory limit implied. */
export const loraParams: LoraParams = {
  spreadingFactor: 9,
  bandwidthHz: 125_000,
  codingRate: 1,
  preambleSymbols: 8,
  explicitHeader: true,
  crc: true,
  lowDataRateOptimize: "auto",
  frequencyMHz: 866,
  txPowerDbm: 14,
  antennaGainDbi: 2,
  cableLossDb: 1,
  noiseFigureDb: 6,
  pathLossExponent: 2.9,
  referenceDistanceM: 1,
};

/** Demodulator SNR limit by spreading factor (Semtech SX127x datasheet table). */
export const SNR_LIMIT_DB: Record<number, number> = { 6: -5, 7: -7.5, 8: -10, 9: -12.5, 10: -15, 11: -17.5, 12: -20 };

export function symbolTimeMs(p: Pick<LoraParams, "spreadingFactor" | "bandwidthHz">): number {
  return (2 ** p.spreadingFactor / p.bandwidthHz) * 1000;
}

/**
 * Semtech LoRa time on air (SX127x datasheet, section 4.1.1.7; AN1200.13):
 *   Tsym      = 2^SF / BW
 *   Tpreamble = (nPreamble + 4.25) * Tsym
 *   nPayload  = 8 + max(ceil((8PL - 4SF + 28 + 16CRC - 20IH) / (4(SF - 2DE))) * (CR + 4), 0)
 *   ToA       = Tpreamble + nPayload * Tsym
 * IH = 1 for an implicit header, DE = 1 with low data rate optimisation.
 */
export function timeOnAirMs(payloadBytes: number, p: LoraParams = loraParams): { totalMs: number; preambleMs: number; payloadSymbols: number; symbolMs: number } {
  const tSym = symbolTimeMs(p);
  const de = (p.lowDataRateOptimize === "auto" ? tSym >= 16 : p.lowDataRateOptimize) ? 1 : 0;
  const ih = p.explicitHeader ? 0 : 1;
  const crc = p.crc ? 1 : 0;
  const sf = p.spreadingFactor;
  const num = 8 * payloadBytes - 4 * sf + 28 + 16 * crc - 20 * ih;
  const payloadSymbols = 8 + Math.max(Math.ceil(num / (4 * (sf - 2 * de))) * (p.codingRate + 4), 0);
  const preambleMs = (p.preambleSymbols + 4.25) * tSym;
  return { totalMs: preambleMs + payloadSymbols * tSym, preambleMs, payloadSymbols, symbolMs: tSym };
}

const C = 299_792_458;

/** Free-space path loss at a distance (Friis), dB. */
export function freeSpaceLossDb(distanceM: number, frequencyMHz: number): number {
  return 20 * Math.log10((4 * Math.PI * distanceM * frequencyMHz * 1e6) / C);
}

/** Log-distance path loss: free space to the reference distance, then 10·n·log10(d/d0). Deterministic: no random shadowing. */
export function pathLossDb(distanceM: number, p: LoraParams = loraParams): number {
  const d = Math.max(distanceM, p.referenceDistanceM);
  return freeSpaceLossDb(p.referenceDistanceM, p.frequencyMHz) + 10 * p.pathLossExponent * Math.log10(d / p.referenceDistanceM);
}

export type LinkBudget = { distanceM: number; pathLossDb: number; rssiDbm: number; noiseFloorDbm: number; snrDb: number; sensitivityDbm: number; marginDb: number };

/** RSSI, SNR and margin over a hop. Sensitivity = noise floor + the SF's SNR limit. */
export function linkBudget(distanceM: number, p: LoraParams = loraParams): LinkBudget {
  const pl = pathLossDb(distanceM, p);
  const rssi = p.txPowerDbm + 2 * p.antennaGainDbi - 2 * p.cableLossDb - pl;
  const noise = -174 + 10 * Math.log10(p.bandwidthHz) + p.noiseFigureDb;
  const sensitivity = noise + (SNR_LIMIT_DB[p.spreadingFactor] ?? -12.5);
  const r1 = (x: number) => Math.round(x * 10) / 10;
  return { distanceM: Math.round(distanceM), pathLossDb: r1(pl), rssiDbm: r1(rssi), noiseFloorDbm: r1(noise), snrDb: r1(rssi - noise), sensitivityDbm: r1(sensitivity), marginDb: r1(rssi - sensitivity) };
}

// ---------------------------------------------------------------------------------------------
// Packets
// ---------------------------------------------------------------------------------------------

export type PacketKind = "heartbeat" | "green-request" | "ack" | "neighbour-report" | "ambulance-passed" | "plan-update" | "gps" | "image" | "detection";
/** lora: controller to controller, direct. server: through the server (controller uplink). cellular: the phone. camera: junction camera to the Eye. */
export type PacketPath = "lora" | "server" | "cellular" | "camera";

export type Packet = {
  id: string;
  kind: PacketKind;
  /** "server", "ambulance", "eye", or a signal id. */
  from: string;
  to: string;
  atS: number;
  path: PacketPath;
  /** Sent but not received: the receiver (or the next hop) is down. */
  lost: boolean;
  bytes: number;
  /** LoRa time on air, for LoRa packets. */
  airtimeMs: number | null;
  text: string;
};

/** ILLUSTRATIVE payload sizes. */
export const PAYLOAD_BYTES: Record<PacketKind, number> = {
  heartbeat: 10,
  "green-request": 16,
  ack: 10,
  "neighbour-report": 14,
  "ambulance-passed": 12,
  "plan-update": 20,
  gps: 32,
  image: 0, // set from the camera settings
  detection: 64,
};

/** Packets that use the LoRa radio: between controllers and on the controllers' uplink to the server. */
const onLora = (path: PacketPath) => path === "lora" || path === "server";

// ---------------------------------------------------------------------------------------------
// Camera, power and signal output settings
// ---------------------------------------------------------------------------------------------

export type CameraParams = {
  /** Frames captured around each passage, their size and the camera's uplink rate. */
  frames: number;
  frameKB: number;
  uplinkKbps: number;
  /** Capture starts this long before the passage and ends this long after. */
  captureBeforeS: number;
  captureAfterS: number;
  /** How long Dr Darwin Eye takes to answer. */
  eyeLatencyS: number;
  /** Stays awake this long after the result, before sleeping. */
  holdS: number;
};

/** ILLUSTRATIVE. */
export const cameraParams: CameraParams = { frames: 3, frameKB: 180, uplinkKbps: 2000, captureBeforeS: 2, captureAfterS: 1, eyeLatencyS: 1.5, holdS: 5 };

export const uploadS = (c: CameraParams = cameraParams) => (c.frames * c.frameKB * 8) / c.uplinkKbps;

export type PowerParams = {
  panelWp: number;
  /** PV output = panelWp × G/1000 × performanceRatio. */
  performanceRatio: number;
  batteryWh: number;
  chargeEfficiency: number;
  startSocPct: number;
  loadsW: {
    controller: number;
    radioRx: number;
    radioTx: number;
    cameraSleep: number;
    cameraAwake: number;
    cameraCapture: number;
    signalInterface: number;
    powerManagement: number;
  };
  /** For the 24-hour simulation: ambulance passages per junction per day, and camera awake time per passage. */
  passagesPerDay: number;
  awakePerPassageS: number;
  /** The demo plays in this month, starting at this hour (local time). */
  demoMonth: number;
  demoStartHour: number;
};

/** ILLUSTRATIVE. Not the rating of any real panel, battery or board. */
export const powerParams: PowerParams = {
  panelWp: 100,
  performanceRatio: 0.75,
  batteryWh: 256,
  chargeEfficiency: 0.95,
  startSocPct: 70,
  loadsW: { controller: 0.25, radioRx: 0.04, radioTx: 0.45, cameraSleep: 0.05, cameraAwake: 2.4, cameraCapture: 3.5, signalInterface: 1.2, powerManagement: 0.15 },
  passagesPerDay: 12,
  awakePerPassageS: 75,
  demoMonth: 1,
  demoStartHour: 11,
};

/** The signal interface's usual fixed cycle (illustrative), offset per junction. */
export const SIGNAL_CYCLE = { redS: 45, greenS: 40, yellowS: 5, offsetS: 17 };

/** GPS fixes from the driver app, in story seconds. */
export const GPS_INTERVAL_S = 5;

// ---------------------------------------------------------------------------------------------
// Solar: PVGIS profile and the 24-hour power simulation
// ---------------------------------------------------------------------------------------------

export type SolarProfile = {
  source: string;
  url: string;
  fetchedAt: string;
  location: { latitude: number; longitude: number; elevation: number };
  timeFormat: string;
  quantity: string;
  monthsHourlyWm2: Record<string, number[]>;
};

export function loadSolarProfile(path: string): SolarProfile {
  return JSON.parse(readFileSync(path, "utf8")) as SolarProfile;
}

/** Irradiance at a clock hour (0..24), linear between the hourly midpoints PVGIS gives (00:30, 01:30, ...). */
export function irradianceAt(profile: SolarProfile, month: number, hour: number): number {
  const h = profile.monthsHourlyWm2[String(month)] ?? profile.monthsHourlyWm2["1"];
  const x = (((hour % 24) + 24) % 24) - 0.5;
  const i = Math.floor(x);
  const f = x - i;
  const at = (k: number) => h[((k % 24) + 24) % 24];
  return at(i) * (1 - f) + at(i + 1) * f;
}

export const solarW = (p: PowerParams, g: number) => (p.panelWp * g * p.performanceRatio) / 1000;

/** The always-on load: controller, radio listening, camera asleep, signal interface, power management. */
export const baseLoadW = (p: PowerParams) => p.loadsW.controller + p.loadsW.radioRx + p.loadsW.cameraSleep + p.loadsW.signalInterface + p.loadsW.powerManagement;

/** Average radio transmit power over a day: heartbeats every heartbeatS, each one LoRa packet. */
export const radioTxAvgW = (p: PowerParams, heartbeatS: number, lora: LoraParams = loraParams) =>
  (p.loadsW.radioTx * timeOnAirMs(PAYLOAD_BYTES.heartbeat, lora).totalMs) / 1000 / heartbeatS;

/** Average camera load above sleep over a day. */
export const cameraAvgW = (p: PowerParams) => ((p.loadsW.cameraAwake - p.loadsW.cameraSleep) * p.passagesPerDay * p.awakePerPassageS) / 86_400;

export type DayStep = { hour: number; irradianceWm2: number; solarW: number; loadW: number; socPct: number; curtailedW: number };
export type DaySimulation = { month: number; stepMin: number; steps: DayStep[]; solarWh: number; loadWh: number; curtailedWh: number; endSocPct: number; minSocPct: number };

/** One day at a junction in steps of stepMin, starting at midnight at startSocPct. Deterministic. */
export function simulateDay(profile: SolarProfile, p: PowerParams, month: number, heartbeatS: number, stepMin = 15): DaySimulation {
  const load = baseLoadW(p) + radioTxAvgW(p, heartbeatS) + cameraAvgW(p);
  const dtH = stepMin / 60;
  let soc = p.startSocPct;
  let solarWh = 0;
  let loadWh = 0;
  let curtailedWh = 0;
  let minSoc = soc;
  const steps: DayStep[] = [];
  for (let k = 0; k <= (24 * 60) / stepMin; k++) {
    const hour = k * dtH;
    const g = irradianceAt(profile, month, hour);
    const pv = solarW(p, g);
    let curtailed = 0;
    if (k > 0) {
      const inWh = pv * p.chargeEfficiency * dtH;
      const outWh = load * dtH;
      let next = soc + ((inWh - outWh) / p.batteryWh) * 100;
      if (next > 100) {
        curtailed = ((next - 100) / 100) * p.batteryWh / dtH;
        next = 100;
      }
      soc = Math.max(0, next);
      solarWh += pv * dtH;
      loadWh += outWh;
      curtailedWh += curtailed * dtH;
      minSoc = Math.min(minSoc, soc);
    }
    steps.push({ hour, irradianceWm2: round(g, 1), solarW: round(pv, 2), loadW: round(load, 3), socPct: round(soc, 2), curtailedW: round(curtailed, 2) });
  }
  return { month, stepMin, steps, solarWh: round(solarWh, 1), loadWh: round(loadWh, 1), curtailedWh: round(curtailedWh, 1), endSocPct: round(soc, 2), minSocPct: round(minSoc, 2) };
}

/** Battery charge at a clock hour, read from the day simulation. */
export function socAt(day: DaySimulation, hour: number): number {
  const h = Math.max(0, Math.min(24, hour));
  const x = h / (day.stepMin / 60);
  const i = Math.min(day.steps.length - 2, Math.floor(x));
  const f = x - i;
  return day.steps[i].socPct * (1 - f) + day.steps[i + 1].socPct * f;
}

const round = (x: number, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

// ---------------------------------------------------------------------------------------------
// Reading the plan
// ---------------------------------------------------------------------------------------------

const SERVER = "server";

/** When the ambulance reaches a distance along the route, and when it leaves a signal (after any wait). */
export function passageTimes(plan: DemoPlan): Map<string, { arriveS: number; passS: number }> {
  const out = new Map<string, { arriveS: number; passS: number }>();
  for (const s of plan.route.signals) {
    let arriveS = plan.durationS;
    for (const l of plan.legs) {
      if (l.kind === "drive" && s.distanceAlongM >= l.fromM && s.distanceAlongM <= l.toM) {
        arriveS = l.toM === l.fromM ? l.startS : l.startS + ((s.distanceAlongM - l.fromM) / (l.toM - l.fromM)) * (l.endS - l.startS);
        break;
      }
    }
    const wait = plan.legs.find((l) => l.kind === "wait" && l.signalId === s.id);
    out.set(s.id, { arriveS, passS: wait ? wait.endS : arriveS });
  }
  return out;
}

/** The relay in force at story time t: the last replan's, or the plan's first. */
export function relayAt(plan: DemoPlan, t: number): { plan: string[]; relay: RelayHop[] } {
  let r = plan.initialPlan;
  for (const e of plan.events) {
    if (e.atS > t) break;
    if (e.kind === "brain" && e.plan && e.relay) r = { plan: e.plan, relay: e.relay };
  }
  return r;
}

const alive = (plan: DemoPlan) => plan.scenario !== "without-alive";
const up = (plan: DemoPlan, id: string, t: number) => id === SERVER || id === "ambulance" || id === "eye" || isUp(plan.fault, id, t);
const offlineAt = (plan: DemoPlan, t: number) => plan.offline !== null && t >= plan.offline.fromS && t < plan.offline.toS;

/** Every packet sent in [fromS, toS], in time order. */
export function packetsBetween(plan: DemoPlan, fromS: number, toS: number, lora: LoraParams = loraParams, cam: CameraParams = cameraParams): Packet[] {
  if (!alive(plan)) return [];
  const a = Math.max(0, fromS);
  const b = Math.min(plan.durationS, toS);
  if (b < a) return [];
  const out: Packet[] = [];
  const ids = plan.route.signals.map((s) => s.id);
  const n = ids.length;
  const hb = plan.settings.heartbeatS;
  const toa = (kind: PacketKind, path: PacketPath) => (onLora(path) ? round(timeOnAirMs(PAYLOAD_BYTES[kind], lora).totalMs, 1) : null);
  const add = (kind: PacketKind, from: string, to: string, atS: number, path: PacketPath, text: string, bytes = PAYLOAD_BYTES[kind]) => {
    if (!up(plan, from, atS)) return;
    const lost = !up(plan, to, atS);
    out.push({ id: `${kind}:${from}>${to}@${atS.toFixed(2)}`, kind, from, to, atS: round(atS, 3), path, lost, bytes, airtimeMs: toa(kind, path), text: lost ? `${text} (lost: ${to} not answering)` : text });
  };
  const hopTo = (id: string, t: number) => relayAt(plan, t).relay.find((h) => h.to === id);

  // Heartbeats: each controller beats every heartbeatS, out of step (as in demoSignalNetwork.ts), heard by its route neighbours.
  for (let i = 0; i < n; i++) {
    const phase = (i * hb) / n;
    for (let k = Math.max(0, Math.ceil((a - phase) / hb - 1e-9)); phase + k * hb <= b + 1e-9; k++) {
      const t = phase + k * hb;
      for (const j of [i - 1, i + 1]) if (j >= 0 && j < n) add("heartbeat", ids[i], ids[j], t, "lora", `${ids[i]} heartbeat`);
    }
  }

  // GPS fixes from the driver app while it is online.
  for (let t = Math.ceil(a / GPS_INTERVAL_S) * GPS_INTERVAL_S; t <= b + 1e-9; t += GPS_INTERVAL_S) {
    if (!offlineAt(plan, t)) add("gps", "ambulance", SERVER, t, "cellular", "GPS fix from the driver app");
  }

  // From the engine's events.
  for (const e of plan.events) {
    if (e.atS < a || e.atS > b) continue;
    packetsForEvent(e, plan, add, hopTo);
  }

  // Ambulance passages: the controller tells the next junction and the server; its camera sends frames to the Eye.
  const times = passageTimes(plan);
  for (const id of ids) {
    const { passS } = times.get(id)!;
    if (passS >= a && passS <= b && up(plan, id, passS)) {
      const next = relayAt(plan, passS).relay.find((h) => h.from === id);
      if (next) add("ambulance-passed", id, next.to, passS, "lora", `${id} tells ${next.to}: ambulance passed`);
      add("ambulance-passed", id, SERVER, passS, "server", `${id}: ambulance passed`);
    }
    const imageS = passS + cam.captureAfterS;
    if (imageS >= a && imageS <= b && up(plan, id, passS)) add("image", id, "eye", imageS, "camera", `${id} camera: ${cam.frames} frames to Dr Darwin Eye`, cam.frames * cam.frameKB * 1024);
    const resultS = imageS + uploadS(cam) + cam.eyeLatencyS;
    if (resultS >= a && resultS <= b && up(plan, id, passS)) add("detection", "eye", SERVER, resultS, "server", `Dr Darwin Eye: ambulance confirmed at ${id} (SIMULATED)`);
  }

  out.sort((x, y) => x.atS - y.atS || x.id.localeCompare(y.id));
  return out;
}

type Add = (kind: PacketKind, from: string, to: string, atS: number, path: PacketPath, text: string) => void;

function packetsForEvent(e: DemoEvent, plan: DemoPlan, add: Add, hopTo: (id: string, t: number) => RelayHop | undefined) {
  const id = e.signalId;
  if (e.kind === "signal" && id) {
    const hop = hopTo(id, e.atS);
    const direct = hop?.via === "lora";
    const from = direct ? hop!.from : SERVER;
    if (e.state === "requested") add("green-request", from, id, e.atS, direct ? "lora" : "server", `green request for ${id}${direct ? ` relayed by ${from}` : " from the server"}`);
    if (e.state === "green") add("ack", id, from, e.atS, direct ? "lora" : "server", `${id} acknowledges: green held`);
    return;
  }
  if (e.kind === "network" && id && e.reporter) {
    add("neighbour-report", e.reporter, SERVER, e.atS, "server", e.text);
    return;
  }
  if (e.kind === "brain" && e.plan) {
    for (const s of e.plan) add("plan-update", SERVER, s, e.atS, "server", `new green plan: ${e.plan.join(", ")}`);
  }
}

// ---------------------------------------------------------------------------------------------
// The hardware frame
// ---------------------------------------------------------------------------------------------

export type CameraState = "off" | "sleep" | "awake" | "capturing" | "uploading" | "detecting" | "confirmed" | "unavailable";
export type Lamp = "red" | "yellow" | "green" | "flash-yellow";
export type OutputMode = "cycle" | "corridor-requested" | "corridor" | "held-red" | "failed";

/** The camera at a junction at story time t. */
export function cameraStateAt(plan: DemoPlan, id: string, t: number, cam: CameraParams = cameraParams): CameraState {
  if (!alive(plan)) return "off";
  if (!up(plan, id, t)) return "unavailable";
  const p = passageTimes(plan).get(id);
  if (!p) return "sleep";
  const wakeS = p.arriveS - plan.settings.requestLeadS;
  const captureS = p.passS - cam.captureBeforeS;
  const imageS = p.passS + cam.captureAfterS;
  const detectS = imageS + uploadS(cam);
  const resultS = detectS + cam.eyeLatencyS;
  const sleepS = Math.max(resultS + cam.holdS, p.passS + plan.settings.restoreAfterS);
  // A camera whose controller was down at the passage saw nothing.
  const saw = up(plan, id, p.passS);
  if (t < wakeS || t >= sleepS) return "sleep";
  if (t < captureS) return "awake";
  if (!saw) return t < p.passS ? "awake" : "sleep";
  if (t < imageS) return "capturing";
  if (t < detectS) return "uploading";
  if (t < resultS) return "detecting";
  return "confirmed";
}

/** What a junction's signal interface drives at story time t. */
export function signalOutputAt(plan: DemoPlan, index: number, id: string, state: SignalState, t: number): { lamp: Lamp; mode: OutputMode } {
  const cyc = SIGNAL_CYCLE;
  const period = cyc.redS + cyc.greenS + cyc.yellowS;
  const x = (((t + index * cyc.offsetS) % period) + period) % period;
  const cycleLamp: Lamp = x < cyc.redS ? "red" : x < cyc.redS + cyc.greenS ? "green" : "yellow";
  if (alive(plan) && !up(plan, id, t)) return { lamp: "flash-yellow", mode: "failed" };
  switch (state) {
    case "green":
      return { lamp: "green", mode: "corridor" };
    case "requested":
      return { lamp: cycleLamp, mode: "corridor-requested" };
    case "red":
      return { lamp: "red", mode: "held-red" };
    case "fault":
    case "out":
      return { lamp: "flash-yellow", mode: "failed" };
    default:
      return { lamp: cycleLamp, mode: "cycle" };
  }
}

export type HardwareLink = { id: string; from: string; to: string; kind: "lora" | "server"; distanceM: number | null; inRange: boolean; active: boolean; inRelay: boolean; budget: LinkBudget | null };

export type HardwareController = {
  id: string;
  name: string;
  up: boolean;
  health: Health;
  inPlan: boolean;
  signalState: SignalState;
  via: "server" | "lora" | null;
  lastHeartbeatS: number | null;
  radio: "tx" | "rx" | "off";
  camera: CameraState;
  output: { lamp: Lamp; mode: OutputMode };
  power: { solarW: number; loadW: number; socPct: number; cameraW: number; radioW: number };
};

export type HardwareFrame = {
  simulated: true;
  note: string;
  scenario: DemoPlan["scenario"] | null;
  aliveActive: boolean;
  storyS: number;
  durationS: number;
  clock: { month: number; hour: number; text: string };
  ambulance: { lat: number; lng: number; distanceAlongM: number; routeM: number; progress: number; speedKmh: number; remainingS: number; online: boolean; position: "gps" | "estimated"; confidence: number; waitingAt: string | null };
  server: { plan: string[]; relay: RelayHop[]; lastEvent: string | null; online: boolean };
  controllers: HardwareController[];
  links: HardwareLink[];
  /** Packets from a little before to a little after storyS, so the view can fly them smoothly. */
  packets: Packet[];
  eye: { activeJunction: string | null; lastDetection: { signalId: string; atS: number; ambulance: true; simulated: true } | null };
  solar: { irradianceWm2: number; solarW: number };
};

/** Packets this far before and after the frame's time go with it (story seconds). */
export const PACKET_WINDOW = { beforeS: 30, afterS: 6 };

const cameraW = (s: CameraState, p: PowerParams) =>
  s === "capturing" || s === "uploading" ? p.loadsW.cameraCapture : s === "awake" || s === "detecting" || s === "confirmed" ? p.loadsW.cameraAwake : s === "sleep" ? p.loadsW.cameraSleep : 0;

export type HardwareContext = { profile: SolarProfile; power?: PowerParams; lora?: LoraParams; camera?: CameraParams };

/** Everything the 3D view shows at story time storyS of the plan. */
export function hardwareFrame(plan: DemoPlan, storyS: number, ctx: HardwareContext): HardwareFrame {
  const pw = ctx.power ?? powerParams;
  const lora = ctx.lora ?? loraParams;
  const cam = ctx.camera ?? cameraParams;
  const t = Math.max(0, Math.min(plan.durationS, storyS));
  const f = frameAt(plan, t);
  const on = alive(plan);
  const signals = plan.route.signals;
  const { plan: inPlan, relay } = relayAt(plan, t);

  const hour = pw.demoStartHour + t / 3600;
  const g = irradianceAt(ctx.profile, pw.demoMonth, hour);
  const pv = solarW(pw, g);
  const day = simulateDay(ctx.profile, pw, pw.demoMonth, plan.settings.heartbeatS);
  const soc = socAt(day, hour);

  const packets = packetsBetween(plan, t - PACKET_WINDOW.beforeS, t + PACKET_WINDOW.afterS, lora, cam);
  // The radio is transmitting if it sent a LoRa packet in the last second of story time.
  const txRecently = (id: string) => packets.some((p) => p.from === id && onLora(p.path) && p.atS <= t && p.atS > t - 1);
  const txW = (id: string) => {
    const sent = packets.filter((p) => p.from === id && onLora(p.path) && p.atS <= t && p.atS > t - 10);
    return (pw.loadsW.radioTx * sent.reduce((s, p) => s + (p.airtimeMs ?? 0), 0)) / 1000 / 10;
  };

  const controllers: HardwareController[] = signals.map((s, i) => {
    const sf = f.signals.find((x) => x.id === s.id)!;
    const cf = f.controllers.find((x) => x.id === s.id)!;
    const camera = cameraStateAt(plan, s.id, t, cam);
    const camW = cameraW(camera, pw);
    const radioW = cf.up && on ? pw.loadsW.radioRx + txW(s.id) : 0;
    const loadW = cf.up ? pw.loadsW.controller + pw.loadsW.signalInterface + pw.loadsW.powerManagement + radioW + camW : pw.loadsW.powerManagement;
    return {
      id: s.id,
      name: s.name,
      up: cf.up,
      health: cf.health,
      inPlan: inPlan.includes(s.id),
      signalState: sf.state,
      via: sf.via,
      lastHeartbeatS: on ? cf.lastHeartbeatS : null,
      radio: !cf.up || !on ? "off" : txRecently(s.id) ? "tx" : "rx",
      camera,
      output: signalOutputAt(plan, i, s.id, sf.state, t),
      power: { solarW: round(pv, 2), loadW: round(loadW, 3), socPct: round(soc, 1), cameraW: round(camW, 2), radioW: round(radioW, 3) },
    };
  });

  const links: HardwareLink[] = [];
  const range = plan.settings.loraRangeM;
  const pair = (x: string, y: string) => {
    const sx = signals.find((s) => s.id === x)!;
    const sy = signals.find((s) => s.id === y)!;
    return Math.round(haversineM([sx.lat, sx.lng], [sy.lat, sy.lng]));
  };
  const inRelay = (x: string, y: string) => relay.some((h) => h.via === "lora" && ((h.from === x && h.to === y) || (h.from === y && h.to === x)));
  const loraLink = (x: string, y: string) => {
    const d = pair(x, y);
    links.push({ id: `lora:${x}-${y}`, from: x, to: y, kind: "lora", distanceM: d, inRange: d <= range, active: on && d <= range && up(plan, x, t) && up(plan, y, t), inRelay: inRelay(x, y), budget: linkBudget(d, lora) });
  };
  for (let i = 0; i + 1 < signals.length; i++) loraLink(signals[i].id, signals[i + 1].id);
  // Bridges the relay builds around a failed controller.
  for (const h of relay) if (h.via === "lora" && !links.some((l) => l.id === `lora:${h.from}-${h.to}`)) loraLink(h.from, h.to);
  for (const s of signals) links.push({ id: `server:${s.id}`, from: SERVER, to: s.id, kind: "server", distanceM: null, inRange: true, active: on && up(plan, s.id, t), inRelay: relay.some((h) => h.via === "server" && h.to === s.id), budget: null });

  const passes = passageTimes(plan);
  let lastDetection: HardwareFrame["eye"]["lastDetection"] = null;
  for (const s of signals) {
    const p = passes.get(s.id)!;
    const resultS = p.passS + cam.captureAfterS + uploadS(cam) + cam.eyeLatencyS;
    if (on && resultS <= t && up(plan, s.id, p.passS) && (!lastDetection || resultS > lastDetection.atS)) lastDetection = { signalId: s.id, atS: round(resultS, 2), ambulance: true, simulated: true };
  }
  const activeJunction = controllers.find((c) => c.camera === "uploading" || c.camera === "detecting")?.id ?? null;

  const leg = plan.legs.find((l) => t >= l.startS && t <= l.endS);
  const speedKmh = leg && leg.kind === "drive" && leg.endS > leg.startS ? ((leg.toM - leg.fromM) / (leg.endS - leg.startS)) * 3.6 : 0;
  const lastEvent = plan.events.filter((e) => e.atS <= t).at(-1)?.text ?? null;
  const hh = Math.floor(hour) % 24;
  const mm = Math.floor((hour - Math.floor(hour)) * 60);

  return {
    simulated: true,
    note: "SIMULATED hardware state, derived from the demo engine's plan. Radio, camera and power values are ILLUSTRATIVE; irradiance is PVGIS data.",
    scenario: plan.scenario,
    aliveActive: on,
    storyS: t,
    durationS: plan.durationS,
    clock: { month: pw.demoMonth, hour: round(hour, 4), text: `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}` },
    ambulance: {
      lat: f.lat,
      lng: f.lng,
      distanceAlongM: round(f.distanceAlongM, 1),
      routeM: plan.route.route.distanceM,
      progress: round(f.distanceAlongM / plan.route.route.distanceM, 4),
      speedKmh: round(speedKmh, 1),
      remainingS: round(plan.durationS - t, 1),
      online: f.online,
      position: f.position,
      confidence: f.confidence,
      waitingAt: f.waitingAt,
    },
    server: { plan: inPlan, relay, lastEvent, online: f.online },
    controllers,
    links,
    packets,
    eye: { activeJunction, lastDetection },
    solar: { irradianceWm2: round(g, 1), solarW: round(pv, 2) },
  };
}

/** The static model the view shows in its inspectors: parameters, time-on-air table, hop budgets, the 24-hour day. */
export function hardwareModel(route: DemoRoute, profile: SolarProfile, heartbeatS: number, loraRangeM: number, month = powerParams.demoMonth) {
  const sfs = [7, 8, 9, 10, 11, 12];
  const kinds: PacketKind[] = ["heartbeat", "green-request", "ack", "neighbour-report", "ambulance-passed", "plan-update"];
  const signals = route.signals;
  const hops = signals.slice(1).map((s, i) => {
    const prev = signals[i];
    const d = haversineM([prev.lat, prev.lng], [s.lat, s.lng]);
    return { from: prev.id, to: s.id, inRange: d <= loraRangeM, ...linkBudget(d) };
  });
  return {
    simulated: true,
    lora: { params: loraParams, label: "ILLUSTRATIVE", rangeRuleM: loraRangeM, rangeRule: `A hop longer than ${loraRangeM} m goes through the server (demo network rule).` },
    timeOnAir: kinds.map((k) => ({ kind: k, bytes: PAYLOAD_BYTES[k], bySf: sfs.map((sf) => ({ sf, ms: round(timeOnAirMs(PAYLOAD_BYTES[k], { ...loraParams, spreadingFactor: sf }).totalMs, 1) })) })),
    hops,
    camera: { params: cameraParams, uploadS: round(uploadS(), 2), label: "ILLUSTRATIVE" },
    power: { params: powerParams, label: "ILLUSTRATIVE", baseLoadW: round(baseLoadW(powerParams), 3), radioTxAvgW: round(radioTxAvgW(powerParams, heartbeatS), 4), cameraAvgW: round(cameraAvgW(powerParams), 4) },
    solar: { source: profile.source, url: profile.url, fetchedAt: profile.fetchedAt, location: profile.location, quantity: profile.quantity },
    day: simulateDay(profile, powerParams, month, heartbeatS),
    signalCycle: SIGNAL_CYCLE,
    assumptions: [
      "All values are SIMULATED. Radio, camera, power and signal-cycle settings are ILLUSTRATIVE, not the specifications of real parts.",
      "No regulatory limit is implied by the radio settings.",
      "Time on air: Semtech SX127x formula. Path loss: log-distance, free space to 1 m then exponent " + loraParams.pathLossExponent + ", no random shadowing.",
      "The demo network's own rule decides direct LoRa versus the server: hops up to " + loraRangeM + " m are direct.",
      "Irradiance: PVGIS average daily profile for the month (all-sky average, not a forecast).",
      "Camera detections in the demo are SIMULATED; the real Eye is only used by an explicit check.",
    ],
  };
}

/** The hardware with no scenario running: controllers idle, no packets. */
export function idleHardwareFrame(plan: DemoPlan, ctx: HardwareContext): HardwareFrame {
  const f = hardwareFrame(plan, 0, ctx);
  return {
    ...f,
    scenario: null,
    packets: [],
    controllers: f.controllers.map((c) => ({ ...c, radio: "rx", camera: "sleep", lastHeartbeatS: null })),
    server: { ...f.server, lastEvent: null },
  };
}
