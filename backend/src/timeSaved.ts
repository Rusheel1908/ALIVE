/**
 * Calculated time saved for a finished trip, from what the server measured.
 *
 * For every signal the ambulance passed, the GPS trace near the signal shows how long it was
 * actually stopped there. Without ALIVE it would have met a red light at a random point in the
 * cycle and waited red² / (2 × cycle) on average (the junction's own timing if known, else the
 * city default).
 *
 *   passed while held green:  saved = usual wait − time actually stopped (never below 0)
 *   passed without a green:   saved = 0 (ALIVE did not help at that signal)
 *
 * A signal only counts when the trace covers it (at least two GPS points near it with no long
 * gap). If no passed signal is covered, the calculated figure is null: not enough data.
 */
import type { LatLng } from "./contract.js";
import type { Junction } from "./coordinator.js";

export type TracePoint = { at: number; lat: number; lng: number; speed: number | null; lowConf: boolean };
export type SignalTiming = { cycleS: number; redS: number };

export type TimeSavedOptions = {
  zoneM: number;
  stoppedSpeedMps: number;
  maxGpsGapS: number;
  defaultTiming: SignalTiming;
  timings: Record<string, SignalTiming>;
};

export type SignalSaving = {
  signalId: string;
  name: string;
  passedOnGreen: boolean;
  /** false when the GPS trace does not cover this signal: it is left out of the total. */
  covered: boolean;
  stoppedS: number;
  usualWaitS: number;
  savedS: number;
  timing: "junction" | "city_default";
};

export type TimeSaved = { calculatedSavedS: number | null; signals: SignalSaving[] };

const R = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversine(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Average red wait for a vehicle arriving at a random moment in the cycle. */
export const usualWaitS = (t: SignalTiming) => (t.cycleS > 0 ? Math.min(t.redS, t.cycleS) ** 2 / (2 * t.cycleS) : 0);

export function calculateTimeSaved(junctions: Junction[], trace: TracePoint[], opts: TimeSavedOptions): TimeSaved {
  const points = trace.filter((p) => !p.lowConf).sort((a, b) => a.at - b.at);
  const signals: SignalSaving[] = [];

  for (const j of junctions) {
    if (j.passedAt === undefined && j.state !== "passed") continue;
    const own = opts.timings[j.id];
    const timing = own ?? opts.defaultTiming;
    const usual = usualWaitS(timing);

    let stoppedS = 0;
    let coveredPairs = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      const gapS = (b.at - a.at) / 1000;
      if (gapS <= 0 || gapS > opts.maxGpsGapS) continue;
      if (haversine(a, j.location) > opts.zoneM || haversine(b, j.location) > opts.zoneM) continue;
      coveredPairs++;
      // Speed from the phone when it has one, else from the distance between the two fixes.
      const moved = haversine(a, b) / gapS;
      const speed = Math.min(a.speed ?? moved, b.speed ?? moved);
      if (speed < opts.stoppedSpeedMps) stoppedS += gapS;
    }

    const passedOnGreen = j.passedOnGreen === true;
    const covered = coveredPairs > 0;
    signals.push({
      signalId: j.id,
      name: j.name,
      passedOnGreen,
      covered,
      stoppedS: Math.round(stoppedS),
      usualWaitS: Math.round(usual),
      savedS: covered && passedOnGreen ? Math.round(Math.max(0, usual - stoppedS)) : 0,
      timing: own ? "junction" : "city_default",
    });
  }

  const counted = signals.filter((s) => s.covered);
  return { calculatedSavedS: counted.length ? counted.reduce((sum, s) => sum + s.savedS, 0) : null, signals };
}
