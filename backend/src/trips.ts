/**
 * Trips in the database.
 *
 * Live trips: the coordinator hands over every change (RunStore), so after a restart
 * liveRuns() gives them back and they carry on. Trips not updated for liveTripMaxAgeH are
 * closed as abandoned instead.
 *
 * Finished trips: the server's own record (duration, distance and signals from what it saw,
 * plus the calculated time saved from the GPS trace) for the driver's trip history.
 */
import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { config } from "./config.js";
import type { GpsPayload } from "./contract.js";
import type { Run, RunStore } from "./coordinator.js";
import type { Log } from "./liveLog.js";
import { calculateTimeSaved, haversine, type SignalSaving, type SignalTiming, type TracePoint } from "./timeSaved.js";

export type TripStatus = "live" | "completed" | "cancelled" | "abandoned";

export type ServerTripStats = {
  durationS: number;
  /** From the GPS trace the server received (gaps while offline are not counted). */
  distanceM: number;
  signalsCoordinated: number;
  signalsConfirmed: number;
  /** The app's own estimate, as it reported it; null if it did not. */
  estimatedSavedS: number | null;
  /** Measured by the server (see timeSaved.ts); null when the GPS trace is not enough. */
  calculatedSavedS: number | null;
  signalSavings: SignalSaving[];
  completedAt: number;
  outcome: "completed" | "cancelled";
};

export type ServerTrip = {
  tripId: string;
  driverId: string;
  status: TripStatus;
  startedAt: number;
  endedAt: number | null;
  arrivedAt: number | null;
  start: unknown;
  hospital: unknown;
  route: unknown;
  signals: { id: string; name: string; location: { lat: number; lng: number }; distanceAlongM: number; state: string; verified: boolean; passedOnGreen: boolean }[];
  stats: ServerTripStats | null;
};

type TripRow = {
  trip_id: string;
  driver_id: string;
  status: TripStatus;
  started_at: number;
  ended_at: number | null;
  arrived_at: number | null;
  start_json: string | null;
  hospital_json: string | null;
  route_json: string | null;
  run_json: string;
  app_stats_json: string | null;
  stats_json: string | null;
  updated_at: number;
};

export type TripOptions = Pick<
  typeof config,
  "liveTripMaxAgeH" | "signalCycleS" | "signalRedS" | "signalTimingsPath" | "signalZoneM" | "stoppedSpeedMps" | "maxGpsGapS"
>;

const parse = <T>(json: string | null): T | null => {
  if (!json) return null;
  try {
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
};

export function loadSignalTimings(path: string, log: Log): Record<string, SignalTiming> {
  if (!path) return {};
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, Partial<SignalTiming>>;
    const out: Record<string, SignalTiming> = {};
    for (const [id, t] of Object.entries(raw)) {
      if (Number(t?.cycleS) > 0 && Number(t?.redS) >= 0) out[id] = { cycleS: Number(t.cycleS), redS: Number(t.redS) };
    }
    log(`signal timings: ${Object.keys(out).length} junction(s) from ${path}`, "system");
    return out;
  } catch (e) {
    log(`signal timings: could not read ${path} (${(e as Error).message}); using the city default for every junction`, "system");
    return {};
  }
}

export class TripService implements RunStore {
  private timings: Record<string, SignalTiming>;

  constructor(
    private db: DatabaseSync,
    private log: Log = () => {},
    private opts: TripOptions = config,
  ) {
    this.timings = loadSignalTimings(opts.signalTimingsPath, log);
  }

  // ---------- recording a trip ----------

  /** True if the server has ever seen this trip (live or finished). */
  known(tripId: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM trips WHERE trip_id = ?").get(tripId));
  }

  begin(t: { tripId: string; driverId: string; startedAt: number; start: unknown; hospital: unknown; route: unknown }): void {
    this.db
      .prepare(
        `INSERT INTO trips (trip_id, driver_id, status, started_at, start_json, hospital_json, route_json, run_json, updated_at)
         VALUES (?, ?, 'live', ?, ?, ?, ?, '{}', ?)`,
      )
      .run(t.tripId, t.driverId, t.startedAt, JSON.stringify(t.start ?? null), JSON.stringify(t.hospital ?? null), JSON.stringify(t.route ?? null), t.startedAt);
  }

  setRoute(tripId: string, hospital: unknown, route: unknown): void {
    this.db.prepare("UPDATE trips SET hospital_json = ?, route_json = ? WHERE trip_id = ? AND status = 'live'").run(JSON.stringify(hospital ?? null), JSON.stringify(route ?? null), tripId);
  }

  arrived(tripId: string, at: number): void {
    this.db.prepare("UPDATE trips SET arrived_at = COALESCE(arrived_at, ?) WHERE trip_id = ?").run(at, tripId);
  }

  addPoint(tripId: string, p: GpsPayload, at: number): void {
    this.db
      .prepare("INSERT INTO trip_points (trip_id, at, lat, lng, accuracy, speed, low_conf) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(tripId, at, p.lat, p.lng, Number.isFinite(p.accuracy) ? p.accuracy : null, p.speed, p.lowConfidence ? 1 : 0);
  }

  /** The stats the app reported when it finished the trip (kept next to the server's own). */
  setAppStats(tripId: string, stats: Record<string, unknown>): void {
    this.db.prepare("UPDATE trips SET app_stats_json = ? WHERE trip_id = ?").run(JSON.stringify(stats), tripId);
  }

  // ---------- RunStore ----------

  save(run: Run, now: number): void {
    this.db
      .prepare(
        `INSERT INTO trips (trip_id, driver_id, status, started_at, run_json, updated_at) VALUES (?, ?, 'live', ?, ?, ?)
         ON CONFLICT (trip_id) DO UPDATE SET run_json = excluded.run_json, updated_at = excluded.updated_at WHERE trips.status = 'live'`,
      )
      .run(run.tripId, run.driverId, now, JSON.stringify(run), now);
  }

  end(run: Run, reason: string, now: number): void {
    const status: TripStatus = reason === "completed" ? "completed" : reason === "abandoned" ? "abandoned" : "cancelled";
    const row = this.row(run.tripId);
    if (!row || row.status !== "live") return;
    const stats = this.stats(row, run, now, status);
    this.db
      .prepare("UPDATE trips SET status = ?, ended_at = ?, run_json = ?, stats_json = ?, updated_at = ? WHERE trip_id = ?")
      .run(status, now, JSON.stringify(run), JSON.stringify(stats), now, run.tripId);
    const saved = stats.calculatedSavedS === null ? "not enough GPS to calculate time saved" : `calculated time saved ${stats.calculatedSavedS} s`;
    this.log(`trip ${run.tripId} recorded as ${status}: ${stats.durationS} s, ${stats.distanceM} m, ${saved}`, "trip", { tripId: run.tripId });
  }

  // ---------- restart ----------

  /** Live trips to restore after a restart. Stale ones are closed as abandoned. */
  liveRuns(now: number): Run[] {
    const rows = this.db.prepare("SELECT * FROM trips WHERE status = 'live'").all() as TripRow[];
    const out: Run[] = [];
    for (const row of rows) {
      const run = parse<Run>(row.run_json);
      const valid = run && Array.isArray(run.junctions) && typeof run.tripId === "string";
      if (!valid || now - row.updated_at > this.opts.liveTripMaxAgeH * 3_600_000) {
        this.end(valid ? run : { tripId: row.trip_id, driverId: row.driver_id, junctions: [], alongM: 0, speedMps: 0, lastGpsAt: row.updated_at }, "abandoned", row.updated_at);
        continue;
      }
      out.push(run);
    }
    return out;
  }

  // ---------- reading ----------

  /** A driver's finished trips, newest first. */
  history(driverId: string, limit = 100): ServerTrip[] {
    const rows = this.db
      .prepare("SELECT * FROM trips WHERE driver_id = ? AND status <> 'live' ORDER BY started_at DESC LIMIT ?")
      .all(driverId, Math.max(1, Math.min(500, Math.floor(limit) || 100))) as TripRow[];
    return rows.map((r) => this.toTrip(r));
  }

  get(tripId: string): ServerTrip | null {
    const row = this.row(tripId);
    return row ? this.toTrip(row) : null;
  }

  // ---------- internals ----------

  private row(tripId: string): TripRow | undefined {
    return this.db.prepare("SELECT * FROM trips WHERE trip_id = ?").get(tripId) as TripRow | undefined;
  }

  private trace(tripId: string): TracePoint[] {
    const rows = this.db.prepare("SELECT at, lat, lng, speed, low_conf FROM trip_points WHERE trip_id = ? ORDER BY at").all(tripId) as {
      at: number;
      lat: number;
      lng: number;
      speed: number | null;
      low_conf: number;
    }[];
    return rows.map((r) => ({ at: r.at, lat: r.lat, lng: r.lng, speed: r.speed, lowConf: r.low_conf === 1 }));
  }

  private stats(row: TripRow, run: Run, endedAt: number, status: TripStatus): ServerTripStats {
    const trace = this.trace(row.trip_id);
    let distanceM = 0;
    const good = trace.filter((p) => !p.lowConf);
    for (let i = 1; i < good.length; i++) {
      const step = haversine(good[i - 1], good[i]);
      if (step > 3 && step < 500) distanceM += step;
    }
    const saved = calculateTimeSaved(run.junctions, trace, {
      zoneM: this.opts.signalZoneM,
      stoppedSpeedMps: this.opts.stoppedSpeedMps,
      maxGpsGapS: this.opts.maxGpsGapS,
      defaultTiming: { cycleS: this.opts.signalCycleS, redS: this.opts.signalRedS },
      timings: this.timings,
    });
    const app = parse<Record<string, unknown>>(row.app_stats_json);
    return {
      durationS: Math.max(0, Math.round((endedAt - row.started_at) / 1000)),
      distanceM: Math.round(distanceM),
      signalsCoordinated: run.junctions.filter((j) => j.state !== "waiting").length,
      signalsConfirmed: run.junctions.filter((j) => j.greenConfirmedAt !== undefined).length,
      estimatedSavedS: typeof app?.estimatedSavedS === "number" ? app.estimatedSavedS : null,
      calculatedSavedS: saved.calculatedSavedS,
      signalSavings: saved.signals,
      completedAt: endedAt,
      outcome: status === "completed" ? "completed" : "cancelled",
    };
  }

  private toTrip(r: TripRow): ServerTrip {
    const run = parse<Run>(r.run_json);
    return {
      tripId: r.trip_id,
      driverId: r.driver_id,
      status: r.status,
      startedAt: r.started_at,
      endedAt: r.ended_at,
      arrivedAt: r.arrived_at,
      start: parse(r.start_json),
      hospital: parse(r.hospital_json),
      route: parse(r.route_json),
      signals: (run?.junctions ?? []).map((j) => ({
        id: j.id,
        name: j.name,
        location: j.location,
        distanceAlongM: j.distanceAlongM,
        state: j.state,
        verified: j.verified,
        passedOnGreen: j.passedOnGreen === true,
      })),
      stats: parse<ServerTripStats>(r.stats_json),
    };
  }
}
