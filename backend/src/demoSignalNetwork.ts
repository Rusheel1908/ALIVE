/**
 * The demo signal network: 5 simulated signal controllers, one per demo signal, that send a
 * heartbeat every few seconds and listen to their neighbours on the route over LoRa.
 *
 * When a controller goes quiet, its neighbours notice the missed heartbeats and report it to the
 * server. The server marks the signal suspected on the first report and confirmed failed once
 * enough neighbours have reported it (2, or 1 for a signal at the end of the route) and the
 * suspicion has lasted a timeout. A heartbeat heard in the meantime clears it (a false alarm).
 * A confirmed failure is passed to Dr Darwin Brain, and the green plan and LoRa relay are
 * replanned without that signal.
 *
 * A failed signal is put back only after checks pass: enough heartbeats in a row, heard by every
 * working neighbour, its own self-test, and no ambulance about to reach it.
 *
 * Everything is simulated on story time and computed up front from the settings, so the same
 * settings always give the same events.
 */
import type { DemoSignal } from "./demoRoute.js";
import { haversineM } from "./demoRoute.js";

export type NetworkSettings = {
  /** Every controller sends a heartbeat this often (story seconds). */
  heartbeatS: number;
  /** A neighbour reports a controller silent after this many missed heartbeats. */
  missedBeats: number;
  /** Reports from this many different neighbours are needed to confirm a failure (fewer if it has fewer neighbours). */
  reportsToConfirm: number;
  /** ...and the suspicion must have lasted this long. */
  suspectTimeoutS: number;
  /** A failed controller must send this many heartbeats in a row before it is put back. */
  checkBeats: number;
  /** A LoRa hop longer than this goes through the server instead. */
  loraRangeM: number;
  /** How long a report takes to reach the server over LoRa. */
  loraHopS: number;
  /** The result of the returning controller's self-test (false: it stays out of the plan). */
  selfTestOk: boolean;
};

export const defaultNetworkSettings: NetworkSettings = {
  heartbeatS: 5,
  missedBeats: 2,
  reportsToConfirm: 2,
  suspectTimeoutS: 15,
  checkBeats: 3,
  loraRangeM: 2000,
  loraHopS: 1,
  selfTestOk: true,
};

/** A controller that stops at downAtS and comes back at upAtS (null: stays down). */
export type ControllerFault = { signalId: string; downAtS: number; upAtS: number | null };

export type Health = "ok" | "suspected" | "failed" | "checking";
export type RelayHop = { from: string; to: string; via: "lora" | "server"; distanceM: number | null };

export type NetworkEvent = {
  atS: number;
  kind: "network" | "brain";
  text: string;
  signalId: string;
  health: Health;
  /** What it does to the signal as shown: suspected, out of the plan, being checked, back. */
  state?: "suspected" | "out" | "checking" | "normal" | "restored";
  /** The neighbour that sent the report. */
  reporter?: string;
  /** Set on brain events: the signals in the green plan and the relay that alerts them. */
  plan?: string[];
  relay?: RelayHop[];
};

const SERVER = "server";

/** The green plan without the signals that are out, and the relay that alerts them in order. */
export function relayPlan(signals: DemoSignal[], out: Set<string>, loraRangeM: number): { plan: string[]; relay: RelayHop[] } {
  const inPlan = signals.filter((s) => !out.has(s.id));
  const relay: RelayHop[] = inPlan.map((s, i) => {
    if (i === 0) return { from: SERVER, to: s.id, via: "server", distanceM: null };
    const prev = inPlan[i - 1];
    const d = Math.round(haversineM([prev.lat, prev.lng], [s.lat, s.lng]));
    return d <= loraRangeM ? { from: prev.id, to: s.id, via: "lora", distanceM: d } : { from: SERVER, to: s.id, via: "server", distanceM: null };
  });
  return { plan: inPlan.map((s) => s.id), relay };
}

const relayText = (relay: RelayHop[]) =>
  relay
    .filter((h) => h.from !== SERVER)
    .map((h) => `${h.from} → ${h.to} ${h.distanceM} m`)
    .join(", ");

/** Is the controller running at story time t? */
export function isUp(fault: ControllerFault | null, id: string, t: number): boolean {
  if (!fault || fault.signalId !== id) return true;
  return t < fault.downAtS || (fault.upAtS !== null && t >= fault.upAtS);
}

/** Controllers beat out of step with each other, so their heartbeats do not all land together. */
const phaseS = (i: number, n: number, s: NetworkSettings) => (i * s.heartbeatS) / n;

/** The time of the last heartbeat the controller sent at or before t, if any. */
export function lastHeartbeatS(signals: DemoSignal[], s: NetworkSettings, fault: ControllerFault | null, id: string, t: number): number | null {
  const i = signals.findIndex((x) => x.id === id);
  if (i < 0) return null;
  const p = phaseS(i, signals.length, s);
  const beatAtOrBefore = (x: number) => (x < p ? null : p + Math.floor((x - p) / s.heartbeatS + 1e-9) * s.heartbeatS);
  if (isUp(fault, id, t)) {
    const b = beatAtOrBefore(t);
    // Since coming back, only the beats after the restart count.
    if (b !== null && fault?.signalId === id && fault.upAtS !== null && t >= fault.upAtS && b < fault.upAtS) return beatAtOrBefore(fault.downAtS - 1e-9);
    return b;
  }
  return beatAtOrBefore(fault!.downAtS - 1e-9);
}

type Report = { atS: number; reporter: string; subject: string; heard: boolean };

/**
 * Plays the network from 0 to endS. ambulanceNear(id, t) says whether the ambulance is about to
 * reach (or is at) a signal, which holds back putting a failed signal back into the plan.
 */
export function simulateNetwork(
  signals: DemoSignal[],
  settings: NetworkSettings,
  fault: ControllerFault | null,
  endS: number,
  ambulanceNear: (id: string, t: number) => boolean = () => false,
): { events: NetworkEvent[]; failedAtS: number | null; restoredAtS: number | null } {
  const s = settings;
  const n = signals.length;
  const ids = signals.map((x) => x.id);
  const neighbours = ids.map((_, i) => [i - 1, i + 1].filter((j) => j >= 0 && j < n));
  const events: NetworkEvent[] = [];
  let failedAtS: number | null = null;
  let restoredAtS: number | null = null;
  if (!fault || !ids.includes(fault.signalId)) return { events, failedAtS, restoredAtS };

  const silentAfterS = s.missedBeats * s.heartbeatS;
  // lastHeard[j][i]: when j last heard i. Everyone has heard everyone at the start.
  const lastHeard = ids.map(() => ids.map(() => 0));
  const reportedSilent = ids.map(() => ids.map(() => false));
  const health: Health[] = ids.map(() => "ok");
  const reporters = ids.map(() => new Set<string>());
  const heardBy = ids.map(() => new Set<string>());
  const suspectedAt: number[] = ids.map(() => 0);
  const lastReportAt: number[] = ids.map(() => 0);
  const beatsBack: number[] = ids.map(() => 0);
  const selfTested: boolean[] = ids.map(() => false);
  const heldForAmbulance: boolean[] = ids.map(() => false);
  const out = new Set<string>();
  const queue: Report[] = [];

  const push = (e: Omit<NetworkEvent, "health"> & { health?: Health }, i: number) => events.push({ ...e, health: e.health ?? health[i] });
  const brain = (atS: number, i: number, text: string) => {
    const { plan, relay } = relayPlan(signals, out, s.loraRangeM);
    const bridge = relayText(relay);
    push({ atS, kind: "brain", signalId: ids[i], text: `${text} Green plan: ${plan.join(", ")}${bridge ? `; LoRa relay ${bridge}` : ""}.`, plan, relay }, i);
  };

  // All heartbeats up to the end, in time order (ties: route order).
  const beats: { t: number; i: number }[] = [];
  for (let i = 0; i < n; i++) for (let t = phaseS(i, n, s); t <= endS; t += s.heartbeatS) if (isUp(fault, ids[i], t)) beats.push({ t, i });
  beats.sort((a, b) => a.t - b.t || a.i - b.i);

  const dt = 0.25;
  let b = 0;
  for (let now = 0; now <= endS + 1e-9; now += dt) {
    // 1. Heartbeats: neighbours hear them; each controller checks its own neighbours as it beats.
    for (; b < beats.length && beats[b].t <= now + 1e-9; b++) {
      const { t, i } = beats[b];
      for (const j of neighbours[i]) {
        if (!isUp(fault, ids[j], t)) continue;
        lastHeard[j][i] = t;
        if (reportedSilent[j][i]) {
          reportedSilent[j][i] = false;
          queue.push({ atS: t + s.loraHopS, reporter: ids[j], subject: ids[i], heard: true });
        }
      }
      if (health[i] === "failed" || health[i] === "checking") {
        beatsBack[i]++;
        if (!selfTested[i]) selfTested[i] = true;
      }
      // A controller that has just restarted starts listening afresh.
      const listeningSince = fault.signalId === ids[i] && fault.upAtS !== null && t >= fault.upAtS ? fault.upAtS : 0;
      for (const k of neighbours[i]) {
        if (!reportedSilent[i][k] && t - Math.max(lastHeard[i][k], listeningSince) > silentAfterS) {
          reportedSilent[i][k] = true;
          queue.push({ atS: t + s.loraHopS, reporter: ids[i], subject: ids[k], heard: false });
        }
      }
    }

    // 2. Reports reach the server.
    queue.sort((a, c) => a.atS - c.atS || a.reporter.localeCompare(c.reporter));
    while (queue.length && queue[0].atS <= now + 1e-9) {
      const r = queue.shift()!;
      const i = ids.indexOf(r.subject);
      const quietS = Math.round(r.atS - s.loraHopS - lastHeard[ids.indexOf(r.reporter)][i]);
      if (!r.heard) {
        reporters[i].add(r.reporter);
        lastReportAt[i] = r.atS;
        if (health[i] === "ok") {
          health[i] = "suspected";
          suspectedAt[i] = r.atS;
          push({ atS: r.atS, kind: "network", signalId: r.subject, reporter: r.reporter, state: "suspected", text: `${r.reporter} reports ${r.subject} silent over LoRa (no heartbeat for ${quietS} s): ${r.subject} suspected` }, i);
        } else if (health[i] === "suspected") {
          push({ atS: r.atS, kind: "network", signalId: r.subject, reporter: r.reporter, text: `${r.reporter} also reports ${r.subject} silent (${reporters[i].size} reports)` }, i);
        } else if (health[i] === "checking") {
          health[i] = "failed";
          beatsBack[i] = 0;
          heardBy[i].clear();
          push({ atS: r.atS, kind: "network", signalId: r.subject, reporter: r.reporter, state: "out", text: `${r.reporter} reports ${r.subject} silent again during its checks: it stays out of the plan` }, i);
        }
      } else {
        heardBy[i].add(r.reporter);
        if (health[i] === "suspected") {
          health[i] = "ok";
          reporters[i].clear();
          push({ atS: r.atS, kind: "network", signalId: r.subject, reporter: r.reporter, state: "normal", text: `${r.reporter} hears ${r.subject} again before it was confirmed: false alarm, suspicion cleared` }, i);
        } else if (health[i] === "failed") {
          health[i] = "checking";
          push({ atS: r.atS, kind: "network", signalId: r.subject, reporter: r.reporter, state: "checking", text: `${r.reporter} hears ${r.subject} again: checking it before it goes back into the plan` }, i);
        }
      }
    }

    // 3. Confirm a suspicion: enough reports, and it has lasted the timeout.
    for (let i = 0; i < n; i++) {
      const need = Math.min(s.reportsToConfirm, neighbours[i].length);
      if (health[i] !== "suspected" || reporters[i].size < need || now + 1e-9 < suspectedAt[i] + s.suspectTimeoutS) continue;
      const atS = Math.max(suspectedAt[i] + s.suspectTimeoutS, lastReportAt[i]);
      health[i] = "failed";
      out.add(ids[i]);
      failedAtS ??= atS;
      push({ atS, kind: "network", signalId: ids[i], state: "out", text: `${ids[i]} confirmed failed: ${reporters[i].size} report(s) from ${[...reporters[i]].join(" and ")}, silent for over ${s.suspectTimeoutS} s since suspected` }, i);
      brain(atS, i, `Dr Darwin Brain told ${ids[i]} is out; replanned without it.`);
    }

    // 4. Put a failed signal back once its checks pass.
    for (let i = 0; i < n; i++) {
      if (health[i] !== "checking") continue;
      const working = neighbours[i].map((j) => ids[j]).filter((id) => isUp(fault, id, now));
      const heardByAll = working.every((id) => heardBy[i].has(id));
      if (beatsBack[i] < s.checkBeats || !heardByAll || !selfTested[i]) continue;
      if (!s.selfTestOk) {
        health[i] = "failed";
        selfTested[i] = false;
        push({ atS: now, kind: "network", signalId: ids[i], state: "out", text: `${ids[i]} failed its self-test: it stays out of the plan` }, i);
        continue;
      }
      if (ambulanceNear(ids[i], now)) {
        if (!heldForAmbulance[i]) push({ atS: now, kind: "network", signalId: ids[i], text: `${ids[i]} passed its checks, but an ambulance is about to reach it: it goes back after the ambulance` }, i);
        heldForAmbulance[i] = true;
        continue;
      }
      health[i] = "ok";
      out.delete(ids[i]);
      reporters[i].clear();
      restoredAtS ??= now;
      push({ atS: now, kind: "network", signalId: ids[i], state: "restored", text: `${ids[i]} checks passed: ${beatsBack[i]} heartbeats in a row, heard by ${working.join(" and ")}, self-test OK, no ambulance close` }, i);
      brain(now, i, `Dr Darwin Brain told ${ids[i]} is back.`);
    }
  }
  return { events, failedAtS, restoredAtS };
}
