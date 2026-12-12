/**
 * Junction coordination for live trips (simulation).
 *
 * On trip start the server alerts the first signal; the alert then hops from signal to signal
 * over simulated LoRa (one hop every loraHopMs), so every signal on the route ends up in
 * "priority_requested". Each signal turns green when the ambulance is greenLeadS seconds or
 * greenLeadM metres away, and its controller confirms green a moment later. If the ambulance
 * has not passed after 2× the expected arrival time, the signal goes back to normal by itself.
 *
 * Position comes from the app's GPS (distance along the route). When GPS stops arriving the
 * position is estimated forward from the last speed, so signals keep working without the network.
 * Passing a signal is decided only from real GPS or the camera, never from the estimate.
 *
 * Everything runs from tick(now), so tests can drive the clock.
 *
 * Every change to a live trip is handed to the store (if given), so after a server restart the
 * trips are restored with restore() and carry on where they were. All times are wall-clock ms.
 */
import { config } from "./config.js";
import type { GpsPayload, RouteSummary, SignalState, SignalStatusMessage, SignalSummary } from "./contract.js";
import type { Log } from "./liveLog.js";
import { BrainClient, type Advisor, type BrainPlan } from "./brain.js";

export type Junction = SignalSummary & {
  state: SignalState;
  verified: boolean;
  source: string;
  /** When the LoRa alert reaches this signal. */
  alertAt: number;
  confirmAt?: number;
  holdUntil?: number;
  cooldownUntil?: number;
  /** Set when a green timed out: it may turn green again only after fresh GPS. */
  timedOutAt?: number;
  /** First time the ambulance was seen past this signal, and whether it was held green then. */
  passedAt?: number;
  passedOnGreen?: boolean;
  /** First time the controller confirmed green for this ambulance. */
  greenConfirmedAt?: number;
  /** When the alert was queued, and how it reaches the signal (Dr Darwin Brain's relay plan). */
  queuedAt?: number;
  relayVia?: "lora" | "server";
};

export type Run = {
  tripId: string;
  driverId: string;
  junctions: Junction[];
  /** Distance along the route at the last GPS fix. */
  alongM: number;
  speedMps: number;
  lastGpsAt: number;
};

export type Emit = (driverId: string, msg: SignalStatusMessage) => void;

/** Where live trips are kept between restarts (see trips.ts). */
export interface RunStore {
  save(run: Run, now: number): void;
  end(run: Run, reason: string, now: number): void;
}

const ACTIVE: SignalState[] = ["turning_green", "green_confirmed"];

export class Coordinator {
  private runs = new Map<string, Run>();

  constructor(
    private emit: Emit,
    private log: Log = () => {},
    private store?: RunStore,
    /** Dr Darwin Brain; on by default when BRAIN_URL is set. */
    private advisor: Advisor | null = config.brainUrl ? new BrainClient(config.brainUrl, (line) => log(line, "network")) : null,
  ) {}

  /** Puts back the live trips saved before a restart. */
  restore(runs: Run[]): void {
    for (const run of runs) this.runs.set(run.tripId, run);
  }

  has(tripId: string): boolean {
    return this.runs.has(tripId);
  }

  // ---------- trip lifecycle ----------

  startTrip(driverId: string, tripId: string, signals: SignalSummary[], now: number, route?: RouteSummary | null): void {
    if (this.runs.has(tripId)) return;
    for (const r of this.runs.values()) {
      if (r.driverId === driverId) this.endTrip(r.tripId, "replaced by a new trip", now);
    }
    const run: Run = { tripId, driverId, junctions: [], alongM: 0, speedMps: config.defaultSpeedMps, lastGpsAt: now };
    run.junctions = this.newJunctions(signals, now);
    this.runs.set(tripId, run);
    this.askBrain(tripId, route, signals, now);
    this.log(`trip ${tripId} started by ${driverId}: ${run.junctions.length} signal(s), alerting the first`, "trip", { tripId, driverId });
    this.save(run, now);
    this.tick(now);
  }

  /** New route during a trip: signals on both routes keep their state, new ones are alerted. */
  changeRoute(tripId: string, signals: SignalSummary[], now: number, route?: RouteSummary | null): void {
    const run = this.runs.get(tripId);
    if (!run) return;
    this.askBrain(tripId, route, signals, now);
    const old = new Map(run.junctions.map((j) => [j.id, j]));
    const fresh = this.newJunctions(signals.filter((s) => !old.has(s.id)), now);
    const freshById = new Map(fresh.map((j) => [j.id, j]));
    const onNewRoute = new Set(signals.map((s) => s.id));
    // Signals already passed stay on the trip (they count towards its time saved); the rest are dropped.
    const passedBefore = run.junctions.filter((j) => j.state === "passed" && !onNewRoute.has(j.id));
    run.junctions = [
      ...passedBefore,
      ...signals
        .map((s) => {
          const kept = old.get(s.id);
          return kept ? { ...kept, distanceAlongM: s.distanceAlongM } : freshById.get(s.id)!;
        })
        .sort((a, b) => a.distanceAlongM - b.distanceAlongM),
    ];
    // The app measures distance along the new route from where the ambulance is now.
    run.alongM = 0;
    run.lastGpsAt = now;
    this.log(`trip ${tripId} rerouted: ${run.junctions.length} signal(s), ${fresh.length} new`, "trip", { tripId });
    this.save(run, now);
    this.tick(now);
  }

  releaseSignals(tripId: string, signalIds: string[], now = Date.now()): void {
    const run = this.runs.get(tripId);
    if (!run) return;
    const ids = new Set(signalIds);
    // Signals already passed stay on the trip: they count towards its time saved.
    run.junctions = run.junctions.filter((j) => j.state === "passed" || !ids.has(j.id));
    if (ids.size) this.log(`trip ${tripId}: released ${[...ids].join(", ")} back to normal`, "trip", { tripId });
    this.save(run, now);
  }

  /** Ends a live trip. Returns its final state, or undefined if it was not live. */
  endTrip(tripId: string, reason: string, now = Date.now()): Run | undefined {
    const run = this.runs.get(tripId);
    if (!run) return undefined;
    this.runs.delete(tripId);
    this.advisor?.endTrip(tripId);
    this.log(`trip ${tripId} ended (${reason}); all its signals back to normal`, "trip", { tripId });
    this.store?.end(run, reason, now);
    return run;
  }

  // ---------- inputs ----------

  gps(tripId: string, p: GpsPayload, now: number): void {
    const run = this.runs.get(tripId);
    if (!run) return;
    run.alongM = p.distanceAlongM;
    run.lastGpsAt = now;
    if (p.speed !== null && p.speed > 0.5) run.speedMps = p.speed;
    this.advisor?.gps(tripId, p.distanceAlongM, p.speed, now);
    if (!p.lowConfidence) {
      for (const j of run.junctions) {
        if (j.state !== "passed" && run.alongM > j.distanceAlongM + config.passMarginM) this.set(run, j, "passed", false, "gps", now);
      }
    }
    this.save(run, now);
    this.tick(now);
  }

  /** The app saw on its GPS that it passed a signal. */
  passedByApp(tripId: string, signalId: string, now: number): void {
    const run = this.runs.get(tripId);
    const j = run?.junctions.find((x) => x.id === signalId);
    if (run && j && j.state !== "passed") this.set(run, j, "passed", false, "gps", now);
  }

  /** The camera at a signal saw the ambulance go through. Returns false if no trip expects it. */
  cameraPassage(signalId: string, now: number, tripId?: string): boolean {
    const candidates = [...this.runs.values()].filter((r) => !tripId || r.tripId === tripId);
    const find = (ok: (j: Junction) => boolean) => {
      for (const run of candidates) {
        const j = run.junctions.find((x) => x.id === signalId && ok(x));
        if (j) return { run, j };
      }
      return null;
    };
    // Prefer a signal holding green for an ambulance, then one already passed on GPS alone.
    const hit = find((j) => ACTIVE.includes(j.state)) ?? find((j) => j.state === "passed" && !j.verified) ?? find((j) => j.state !== "passed");
    if (!hit) return false;
    this.set(hit.run, hit.j, "passed", true, "camera", now);
    return true;
  }

  // ---------- timers ----------

  tick(now: number): void {
    for (const run of this.runs.values()) {
      const along = this.estimatedAlong(run, now);
      for (const j of run.junctions) {
        if (j.state === "passed") continue;

        if (j.state === "waiting" && now >= j.alertAt) {
          this.set(run, j, "priority_requested", false, j.relayVia ?? "lora", now);
        }

        const mayGreen = (j.cooldownUntil ?? 0) <= now && (j.timedOutAt === undefined || run.lastGpsAt > j.timedOutAt);
        if (j.state === "priority_requested" && mayGreen) {
          const distM = j.distanceAlongM - along;
          const etaS = this.advisor?.etaS(run.tripId, j.id, now) ?? distM / run.speedMps;
          if (distM <= config.greenLeadM || etaS <= config.greenLeadS) {
            j.confirmAt = now + config.controllerConfirmMs;
            j.holdUntil = now + 2 * Math.max(etaS, config.minHoldS) * 1000;
            this.set(run, j, "turning_green", false, "controller", now);
          }
        }

        if (j.state === "turning_green" && now >= (j.confirmAt ?? Infinity)) {
          this.set(run, j, "green_confirmed", true, "controller", now);
        }

        if (ACTIVE.includes(j.state) && now >= (j.holdUntil ?? Infinity)) {
          j.cooldownUntil = now + config.regreenCooldownS * 1000;
          j.timedOutAt = now;
          this.log(`trip ${run.tripId}: ${j.name} timed out (ambulance did not arrive), back to normal`, "signal", { tripId: run.tripId, signalId: j.id });
          this.set(run, j, "priority_requested", false, "timeout", now);
        }
      }
    }
  }

  // ---------- reading ----------

  /** Current non-waiting states of a driver's trip, sent again when the app reconnects. */
  snapshot(driverId: string, now: number): SignalStatusMessage[] {
    const out: SignalStatusMessage[] = [];
    for (const run of this.runs.values()) {
      if (run.driverId !== driverId) continue;
      for (const j of run.junctions) {
        if (j.state !== "waiting") out.push(this.message(run, j, now));
      }
    }
    return out;
  }

  trips() {
    return [...this.runs.values()].map((r) => ({
      tripId: r.tripId,
      driverId: r.driverId,
      alongM: Math.round(r.alongM),
      speedMps: r.speedMps,
      lastGpsAt: r.lastGpsAt,
      signals: r.junctions.map((j) => ({ id: j.id, name: j.name, distanceAlongM: Math.round(j.distanceAlongM), state: j.state, verified: j.verified, source: j.source })),
    }));
  }

  // ---------- internals ----------

  private newJunctions(signals: SignalSummary[], now: number): Junction[] {
    return [...signals]
      .sort((a, b) => a.distanceAlongM - b.distanceAlongM)
      .map((s, i) => ({
        id: s.id,
        name: s.name,
        location: s.location,
        distanceAlongM: s.distanceAlongM,
        state: "waiting" as const,
        verified: false,
        source: "none",
        alertAt: now + i * config.loraHopMs,
        queuedAt: now,
      }));
  }

  /** Ask Dr Darwin Brain for the relay plan; until it answers, the fixed hop schedule runs. */
  private askBrain(tripId: string, route: RouteSummary | null | undefined, signals: SignalSummary[], now: number) {
    if (!this.advisor || !route || route.geometry.length < 2) return;
    void this.advisor.plan(tripId, route, signals, now).then((plan) => plan && this.applyRelay(tripId, plan));
  }

  /** Uses the Brain's relay plan for signals not alerted yet; the next tick sends them. */
  applyRelay(tripId: string, plan: BrainPlan): void {
    const run = this.runs.get(tripId);
    if (!run) return;
    const hops = new Map(plan.relay.hops.map((h) => [h.to, h]));
    for (const j of run.junctions) {
      const h = hops.get(j.id);
      if (!h || j.state !== "waiting") continue;
      j.alertAt = (j.queuedAt ?? j.alertAt) + h.alertAtMs;
      j.relayVia = h.via;
    }
  }

  private estimatedAlong(run: Run, now: number): number {
    const quietS = Math.min((now - run.lastGpsAt) / 1000, config.deadReckonMaxS);
    return run.alongM + Math.max(0, quietS) * run.speedMps;
  }

  private save(run: Run, now: number) {
    this.store?.save(run, now);
  }

  private set(run: Run, j: Junction, state: SignalState, verified: boolean, source: string, now: number) {
    if (state === "passed" && j.passedAt === undefined) {
      j.passedAt = now;
      j.passedOnGreen = ACTIVE.includes(j.state);
    }
    if (state === "green_confirmed" && verified && j.greenConfirmedAt === undefined) j.greenConfirmedAt = now;
    j.state = state;
    j.verified = verified;
    j.source = source;
    this.log(`trip ${run.tripId}: ${j.name} → ${state}${verified ? " (verified)" : ""} [${source}]`, "signal", { tripId: run.tripId, signalId: j.id });
    this.emit(run.driverId, this.message(run, j, now));
    this.save(run, now);
  }

  private message(run: Run, j: Junction, at: number): SignalStatusMessage {
    return { tripId: run.tripId, signalId: j.id, state: j.state, verified: j.verified, source: j.source, at };
  }
}
