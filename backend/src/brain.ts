/**
 * Client for Dr Darwin Brain (dr-darwin/brain), which plans the LoRa relay and estimates the
 * arrival time at each signal from road types and live GPS speed.
 *
 * The Brain only advises: every call is asynchronous with a short timeout, and when it is slow,
 * down or not configured (BRAIN_URL empty) the coordinator keeps its own simple logic
 * (fixed hop delay, distance ÷ last GPS speed).
 */
import type { RouteSummary, SignalSummary } from "./contract.js";

export type RelayHop = { to: string; from: string; via: "lora" | "server"; distanceM: number | null; inLoraRange: boolean | null; alertAtMs: number };
export type BrainPlan = { signals: (SignalSummary & { priorEtaS: number })[]; signalIdsMatch: boolean; relay: { hops: RelayHop[]; chains: number; longestLoraHopM: number; allAlertedMs: number } };
export type BrainEta = { signalId: string; distanceM: number; etaS: number; holdS: number; greenNow: boolean };

export interface Advisor {
  /** Ask for the relay plan of a new or changed route. */
  plan(tripId: string, route: RouteSummary, signals: SignalSummary[], now: number): Promise<BrainPlan | null>;
  /** Report a GPS fix; the next ETAs arrive in the background. */
  gps(tripId: string, distanceAlongM: number, speedMps: number | null, now: number): void;
  /** Latest Brain ETA (seconds) to a signal at time now, if recent enough to trust. */
  etaS(tripId: string, signalId: string, now: number): number | undefined;
  endTrip(tripId: string): void;
}

type Log = (line: string) => void;
type Fetch = typeof fetch;

/** ETAs older than this are not used (the coordinator falls back to its own estimate). */
const ETA_FRESH_MS = 5_000;

export class BrainClient implements Advisor {
  private etas = new Map<string, { at: number; bySignal: Map<string, number> }>();
  private inFlight = new Set<string>();
  private lastWarnAt = -Infinity;

  constructor(
    private url: string,
    private log: Log = () => {},
    private timeoutMs = 1_500,
    private fetchFn: Fetch = fetch,
  ) {}

  async plan(tripId: string, route: RouteSummary, signals: SignalSummary[], now: number): Promise<BrainPlan | null> {
    const plan = await this.post<BrainPlan>("/plan", { tripId, route: { geometry: route.geometry, distanceM: route.distanceM }, signals, at: now });
    if (plan) {
      const r = plan.relay;
      const far = r.hops.filter((h) => h.inLoraRange === false).length;
      this.log(
        `Dr Darwin Brain planned trip ${tripId}: ${signals.length} signal(s), ${r.chains} relay chain(s), longest LoRa hop ${r.longestLoraHopM} m` +
          (far ? `, ${far} out of LoRa range (server sends direct)` : "") +
          (plan.signalIdsMatch ? "" : ", signal list differs from the app's"),
      );
    }
    return plan;
  }

  gps(tripId: string, distanceAlongM: number, speedMps: number | null, now: number): void {
    if (this.inFlight.has(tripId)) return; // one request per trip at a time; GPS comes every second
    this.inFlight.add(tripId);
    void this.post<{ signals: BrainEta[] }>("/eta", { tripId, distanceAlongM, speed: speedMps, at: now })
      .then((r) => {
        if (r) this.etas.set(tripId, { at: now, bySignal: new Map(r.signals.map((s) => [s.signalId, s.etaS])) });
      })
      .finally(() => this.inFlight.delete(tripId));
  }

  etaS(tripId: string, signalId: string, now: number): number | undefined {
    const e = this.etas.get(tripId);
    if (!e || now - e.at > ETA_FRESH_MS) return undefined;
    const eta = e.bySignal.get(signalId);
    return eta === undefined ? undefined : Math.max(0, eta - (now - e.at) / 1000);
  }

  endTrip(tripId: string): void {
    this.etas.delete(tripId);
    void this.fetchFn(`${this.url}/trips/${encodeURIComponent(tripId)}`, { method: "DELETE", signal: AbortSignal.timeout(this.timeoutMs) }).catch(() => {});
  }

  private async post<T>(path: string, body: unknown): Promise<T | null> {
    try {
      const res = await this.fetchFn(`${this.url}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) {
        this.warn(`Dr Darwin Brain ${path} answered ${res.status}; using the server's own timing`);
        return null;
      }
      return (await res.json()) as T;
    } catch (e) {
      this.warn(`Dr Darwin Brain at ${this.url} not reachable (${(e as Error).message}); using the server's own timing`);
      return null;
    }
  }

  /** GPS arrives every second, so a down Brain is reported at most every 30 s. */
  private warn(line: string) {
    const t = Date.now();
    if (t - this.lastWarnAt < 30_000) return;
    this.lastWarnAt = t;
    this.log(line);
  }
}
