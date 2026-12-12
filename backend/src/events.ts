import { config } from "./config.js";
import { ALIVE_EVENT_TYPES, type AliveEvent, type EventAck, type GpsPayload, type RouteSummary, type SignalSummary } from "./contract.js";
import type { Coordinator, Log } from "./coordinator.js";

/** Remembers event ids for a while so events re-sent after a reconnect are applied once. */
export class Dedupe {
  private seen = new Map<string, number>();

  /** Returns true the first time an id is seen. */
  first(id: string, now: number): boolean {
    if (this.seen.size > 10_000) this.prune(now);
    const at = this.seen.get(id);
    if (at !== undefined && now - at < config.dedupeTtlMs) return false;
    this.seen.set(id, now);
    return true;
  }

  private prune(now: number) {
    for (const [id, at] of this.seen) if (now - at >= config.dedupeTtlMs) this.seen.delete(id);
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;

export function parseEvent(raw: unknown): AliveEvent | string {
  if (!isObj(raw)) return "not an object";
  const { eventId, type, driverId, tripId, at, payload } = raw;
  if (!isStr(eventId)) return "missing eventId";
  if (!ALIVE_EVENT_TYPES.includes(type as AliveEvent["type"])) return `unknown type ${String(type)}`;
  if (!isStr(driverId)) return "missing driverId";
  if (tripId !== null && !isStr(tripId)) return "bad tripId";
  if (!isNum(at)) return "bad at";
  if (!isObj(payload)) return "missing payload";
  return { eventId, type: type as AliveEvent["type"], driverId, tripId: tripId as string | null, at, payload };
}

function parseSignals(v: unknown): SignalSummary[] | null {
  if (!Array.isArray(v)) return null;
  const out: SignalSummary[] = [];
  for (const s of v) {
    if (!isObj(s) || !isStr(s.id) || !isNum(s.distanceAlongM) || !isObj(s.location)) return null;
    const { lat, lng } = s.location;
    if (!isNum(lat) || !isNum(lng)) return null;
    out.push({ id: s.id, name: typeof s.name === "string" ? s.name : s.id, location: { lat, lng }, distanceAlongM: s.distanceAlongM });
  }
  return out;
}

function parseGps(p: Record<string, unknown>): GpsPayload | null {
  const { lat, lng, accuracy, speed, heading, distanceAlongM, offRouteM, lowConfidence } = p;
  if (!isNum(lat) || !isNum(lng) || !isNum(distanceAlongM)) return null;
  return {
    lat,
    lng,
    accuracy: isNum(accuracy) ? accuracy : Infinity,
    speed: isNum(speed) ? speed : null,
    heading: isNum(heading) ? heading : null,
    distanceAlongM,
    offRouteM: isNum(offRouteM) ? offRouteM : 0,
    lowConfidence: lowConfidence === true,
  };
}

/** The route the app chose, if usable (only Dr Darwin Brain needs it). */
export function parseRoute(raw: unknown): RouteSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.geometry)) return null;
  const geometry = r.geometry.filter((p): p is [number, number] => Array.isArray(p) && p.length === 2 && isNum(p[0]) && isNum(p[1]));
  if (geometry.length < 2) return null;
  return {
    geometry,
    distanceM: isNum(r.distanceM) ? r.distanceM : 0,
    durationS: isNum(r.durationS) ? r.durationS : 0,
    provider: isStr(r.provider) ? r.provider : "",
  };
}

/**
 * Applies one event from a connected driver. Events that can never apply are answered
 * ok with `ignored`, because `ok: false` makes the app retry them forever.
 */
export function handleEvent(raw: unknown, socketDriverId: string, deps: { coordinator: Coordinator; dedupe: Dedupe; log: Log; now: number }): EventAck {
  const { coordinator, dedupe, log, now } = deps;
  const evt = parseEvent(raw);
  if (typeof evt === "string") {
    log(`ignored event from ${socketDriverId}: ${evt}`);
    return { ok: true, ignored: evt };
  }
  if (evt.driverId !== socketDriverId) {
    log(`ignored ${evt.type} from ${socketDriverId}: driverId ${evt.driverId} does not match the connection`);
    return { ok: true, ignored: "driver mismatch" };
  }
  // GPS is never queued or re-sent by the app, so it skips the repeat check.
  if (evt.type !== "gps" && !dedupe.first(evt.eventId, now)) return { ok: true, duplicate: true };

  const { tripId, payload } = evt;
  const needsTrip = evt.type !== "duty_changed";
  if (needsTrip && !tripId) return { ok: true, ignored: "missing tripId" };
  const trip = tripId as string;

  switch (evt.type) {
    case "duty_changed":
      log(`${evt.driverId} is ${payload.onDuty ? "on" : "off"} duty`);
      break;
    case "trip_started":
    case "hospital_changed": {
      const signals = parseSignals(payload.signals);
      if (!signals) return { ok: true, ignored: "bad signals" };
      const route = parseRoute(payload.route);
      if (evt.type === "trip_started") coordinator.startTrip(evt.driverId, trip, signals, now, route);
      else coordinator.changeRoute(trip, signals, now, route);
      break;
    }
    case "gps": {
      const gps = parseGps(payload);
      if (!gps) return { ok: true, ignored: "bad gps" };
      coordinator.gps(trip, gps, now);
      break;
    }
    case "signals_released": {
      const ids = Array.isArray(payload.signalIds) ? payload.signalIds.filter(isStr) : [];
      coordinator.releaseSignals(trip, ids);
      break;
    }
    case "signal_passed_gps":
      if (isStr(payload.signalId)) coordinator.passedByApp(trip, payload.signalId, now);
      break;
    case "hospital_arrival":
      log(`trip ${trip} arrived at hospital${payload.confirmedByDriver ? " (confirmed by driver, GPS not near)" : ""}`);
      break;
    case "trip_completed":
    case "trip_cancelled":
      coordinator.endTrip(trip, evt.type === "trip_completed" ? "completed" : "cancelled");
      break;
  }
  return { ok: true };
}
