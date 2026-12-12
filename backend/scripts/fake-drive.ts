/**
 * Fake ambulance drive for the demo and for testing the server without a phone.
 * Connects like the driver app, starts a trip along a straight 2 km road in Bengaluru with
 * 4 signals, sends GPS as it drives, and prints every signal status the server sends back.
 *
 *   npm run fake-drive                      drive at 12 m/s (about 43 km/h), in real time
 *   npm run fake-drive -- --speed 40        drive faster for a quick check
 *   npm run fake-drive -- --camera          also report each passage as the camera would
 *   npm run fake-drive -- --stall 900       stop at 900 m so the signal ahead times out
 *   BACKEND_URL=http://host:4000 npm run fake-drive
 */
import { io } from "socket.io-client";
import { randomBytes } from "node:crypto";
import type { AliveEventType, EventAck, SignalStatusMessage } from "../src/contract.js";

const url = process.env.BACKEND_URL ?? "http://localhost:4000";
const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const value = (name: string, fallback: number) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && Number.isFinite(Number(args[i + 1])) ? Number(args[i + 1]) : fallback;
};

const speedMps = value("speed", 12);
const stallAtM = value("stall", Infinity);
const camera = flag("camera");

// A straight road heading east from Bengaluru city centre: 1° of longitude here is about 108.5 km.
const start = { lat: 12.9716, lng: 77.5946 };
const lengthM = 2_000;
const pointAt = (m: number) => ({ lat: start.lat, lng: start.lng + m / 108_500 });
const signals = [400, 900, 1_300, 1_750].map((m, i) => ({ id: `fake-${i + 1}`, name: `Fake signal ${i + 1} (${m} m)`, location: pointAt(m), distanceAlongM: m }));

const driverId = "drv_fakedrive";
const tripId = `ALV-FAKE-${randomBytes(3).toString("hex").toUpperCase()}`;
const socket = io(url, { auth: { token: "fake-drive", driverId }, transports: ["websocket"] });

const t0 = Date.now();
const stamp = () => `+${((Date.now() - t0) / 1000).toFixed(1)}s`.padStart(7);
const nameOf = (id: string) => signals.find((s) => s.id === id)?.name ?? id;

const send = (type: AliveEventType, payload: Record<string, unknown>) =>
  new Promise<EventAck>((resolve) =>
    socket.timeout(5_000).emit("alive:event", { eventId: randomBytes(8).toString("hex"), type, driverId, tripId, at: Date.now(), payload }, (err: unknown, ack: EventAck) =>
      resolve(err ? { ok: false } : ack),
    ),
  );

socket.on("connect_error", (e) => {
  console.error(`cannot reach ${url}: ${e.message}`);
  process.exit(1);
});

socket.on("signal:status", (m: SignalStatusMessage) => {
  console.log(`${stamp()}  ${nameOf(m.signalId).padEnd(28)} ${m.state}${m.verified ? " ✔ verified" : ""}  [${m.source}]`);
});

socket.on("connect", async () => {
  console.log(`connected to ${url}, trip ${tripId}, ${speedMps} m/s${camera ? ", camera on" : ""}`);
  const ack = await send("trip_started", {
    start,
    hospital: { id: "fake-hospital", name: "Fake Hospital", location: pointAt(lengthM) },
    route: { distanceM: lengthM, durationS: lengthM / speedMps, provider: "fake", geometry: [start, pointAt(lengthM)].map((p) => [p.lat, p.lng]) },
    signals,
  });
  if (!ack.ok) throw new Error("trip_started was not accepted");

  const stepS = 1;
  let along = 0;
  let stalledFor = 0;
  const passed = new Set<string>();
  const timer = setInterval(async () => {
    const stalled = along >= stallAtM;
    if (stalled) stalledFor += stepS;
    else along = Math.min(lengthM, along + speedMps * stepS);
    const p = pointAt(along);
    socket.emit("alive:event", {
      eventId: randomBytes(8).toString("hex"),
      type: "gps",
      driverId,
      tripId,
      at: Date.now(),
      payload: { ...p, accuracy: 8, speed: stalled ? 0 : speedMps, heading: 90, distanceAlongM: along, offRouteM: 0, lowConfidence: false },
    });

    if (camera) {
      for (const s of signals) {
        if (!passed.has(s.id) && along >= s.distanceAlongM) {
          passed.add(s.id);
          const res = await fetch(`${url}/api/camera/passage`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ signalId: s.id, tripId }) });
          if (!res.ok) console.log(`${stamp()}  camera report for ${s.name} failed: HTTP ${res.status}`);
        }
      }
    }

    const done = along >= lengthM || stalledFor >= 60;
    if (done) {
      clearInterval(timer);
      await send(along >= lengthM ? "hospital_arrival" : "trip_cancelled", along >= lengthM ? { distanceToHospitalM: 0, confirmedByDriver: false } : {});
      if (along >= lengthM) await send("trip_completed", {});
      console.log(`${stamp()}  ${along >= lengthM ? "arrived at hospital, trip completed" : "stalled for 60 s, trip cancelled"}`);
      socket.close();
    }
  }, stepS * 1000);
});
