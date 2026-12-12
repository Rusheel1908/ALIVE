/**
 * Message contract between the driver app and the server (Socket.IO).
 * Mirrors frontend/src/services/coordination.ts: change both together.
 *
 *   app → server   "alive:event"    AliveEvent, answered with EventAck (gps events need no answer)
 *   server → app   "signal:status"  SignalStatusMessage, the only source of signal states
 *
 * The app connects with handshake auth { token, driverId }.
 */

export type AliveEventType =
  | "duty_changed"
  | "trip_started"
  | "gps"
  | "hospital_changed"
  | "signals_released"
  | "signal_passed_gps"
  | "hospital_arrival"
  | "trip_completed"
  | "trip_cancelled";

export const ALIVE_EVENT_TYPES: readonly AliveEventType[] = [
  "duty_changed",
  "trip_started",
  "gps",
  "hospital_changed",
  "signals_released",
  "signal_passed_gps",
  "hospital_arrival",
  "trip_completed",
  "trip_cancelled",
];

export type AliveEvent = {
  /** Unique per event, so events re-sent after a reconnect are applied once. */
  eventId: string;
  type: AliveEventType;
  driverId: string;
  tripId: string | null;
  at: number;
  payload: Record<string, unknown>;
};

/**
 * `ok: false` makes the app keep the event and retry it, so it is only for failures that may pass.
 * An event that can never be applied is answered `ok: true` with `ignored` set, so it does not
 * block the app's queue.
 */
export type EventAck = { ok: boolean; duplicate?: boolean; ignored?: string };

export type SignalState = "waiting" | "priority_requested" | "turning_green" | "green_confirmed" | "passed";

export type SignalStatusMessage = {
  tripId: string;
  signalId: string;
  state: SignalState;
  /** true only when confirmed by the signal controller or the camera. */
  verified: boolean;
  source?: string;
  at: number;
};

// ---------- payloads the app sends (see frontend/src/state/trip.ts) ----------

export type LatLng = { lat: number; lng: number };

export type SignalSummary = { id: string; name: string; location: LatLng; distanceAlongM: number };

export type RouteSummary = { distanceM: number; durationS: number; provider: string; geometry: [number, number][] };

/** trip_started and hospital_changed */
export type RoutePayload = { route: RouteSummary | null; signals: SignalSummary[] };

export type GpsPayload = {
  lat: number;
  lng: number;
  accuracy: number;
  speed: number | null;
  heading: number | null;
  distanceAlongM: number;
  offRouteM: number;
  lowConfidence: boolean;
};
