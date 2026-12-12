/**
 * Fake ambulance drive for the demo and for testing the server without a phone.
 * Connects like the driver app, starts a trip along a straight 2 km road in Bengaluru with
 * 4 signals, sends GPS as it drives, and prints every signal status the server sends back.
 *
 *   npm run fake-drive                      drive at 12 m/s (about 43 km/h), in real time
 *   npm run fake-drive -- --speed 40        drive faster for a quick check
 *   npm run fake-drive -- --camera          also report each passage as the camera would
 *   npm run fake-drive -- --eye-image a.jpg at each signal, send this photo through Dr Darwin Eye
 *                                           (POST /api/camera/check), as a junction camera would
 *   npm run fake-drive -- --stall 900       stop at 900 m so the signal ahead times out
 *   BACKEND_URL=http://host:4000 npm run fake-drive
 *
 * It signs in as test driver FAKE001 (PIN 1234). The first time, it registers that driver using
 * the development OTP and approves it with ADMIN_KEY, so run it with the server's ADMIN_KEY set
 * (or with AUTO_APPROVE_S on the server).
 */
import { io } from "socket.io-client";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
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
const eyeImageArg = args.indexOf("--eye-image");
const eyeImage = eyeImageArg >= 0 ? args[eyeImageArg + 1] : undefined;
const eyePhoto = eyeImage ? new Blob([readFileSync(eyeImage)], { type: "image/jpeg" }) : undefined;

// A straight road heading east from Bengaluru city centre: 1° of longitude here is about 108.5 km.
const start = { lat: 12.9716, lng: 77.5946 };
const lengthM = 2_000;
const pointAt = (m: number) => ({ lat: start.lat, lng: start.lng + m / 108_500 });
const signals = [400, 900, 1_300, 1_750].map((m, i) => ({ id: `fake-${i + 1}`, name: `Fake signal ${i + 1} (${m} m)`, location: pointAt(m), distanceAlongM: m }));

const tripId = `ALV-FAKE-${randomBytes(3).toString("hex").toUpperCase()}`;

async function api(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(url + path, { method, headers: { "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

/** Signs in as the test driver, registering and approving it the first time. */
async function signIn(): Promise<{ token: string; driverId: string }> {
  const creds = { employeeId: "FAKE001", pin: "1234" };
  let login = await api("POST", "/api/auth/login", creds);
  if (login.body.error === "wrong_credentials") {
    const mobile = "9000000001";
    const otp = await api("POST", "/api/auth/otp", { mobile, purpose: "register" });
    if (!otp.body.devCode) throw new Error(`cannot register the test driver: ${JSON.stringify(otp.body)} (the server needs OTP_DEV_CODES on)`);
    await api("POST", "/api/auth/otp/verify", { requestId: otp.body.requestId, code: otp.body.devCode });
    const reg = await api("POST", "/api/auth/register", { fullName: "Fake Driver", mobile, hospitalId: "victoria", ...creds, otpRequestId: otp.body.requestId });
    if (reg.status !== 200) throw new Error(`register failed: ${JSON.stringify(reg.body)}`);
    console.log(`registered test driver ${reg.body.driver.driverId}`);
    login = await api("POST", "/api/auth/login", creds);
  }
  if (login.status !== 200) throw new Error(`login failed: ${JSON.stringify(login.body)}`);
  const { token, driverId } = login.body.session;
  if (login.body.driver.approval !== "approved") {
    const approved = await api("POST", `/api/admin/drivers/${driverId}/approve`, {}, { "x-admin-key": process.env.ADMIN_KEY ?? "" });
    if (approved.status !== 200) throw new Error("the test driver is not approved: set ADMIN_KEY to the server's admin key, or AUTO_APPROVE_S on the server");
  }
  return { token, driverId };
}

const { token, driverId } = await signIn().catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});
const socket = io(url, { auth: { token, driverId }, transports: ["websocket"] });

const t0 = Date.now();
const stamp = () => `+${((Date.now() - t0) / 1000).toFixed(1)}s`.padStart(7);
const nameOf = (id: string) => signals.find((s) => s.id === id)?.name ?? id;

const send = (type: AliveEventType, payload: Record<string, unknown>) =>
  new Promise<EventAck>((resolve) =>
    socket.timeout(5_000).emit("alive:event", { eventId: randomBytes(8).toString("hex"), type, driverId, tripId, at: Date.now(), payload }, (err: unknown, ack: EventAck) =>
      resolve(err ? { ok: false } : ack),
    ),
  );

let everConnected = false;
socket.on("connect_error", (e) => {
  if (everConnected) return; // network switched off: socket.io keeps retrying, like the app
  console.error(`cannot reach ${url}: ${e.message}`);
  process.exit(1);
});
socket.on("disconnect", (reason) => {
  if (reason !== "io client disconnect") console.log(`${stamp()}  lost the server (${reason}), retrying`);
});

socket.on("signal:status", (m: SignalStatusMessage) => {
  console.log(`${stamp()}  ${nameOf(m.signalId).padEnd(28)} ${m.state}${m.verified ? " ✔ verified" : ""}  [${m.source}]`);
});

socket.on("connect", async () => {
  if (everConnected) {
    console.log(`${stamp()}  reconnected`);
    return;
  }
  everConnected = true;
  console.log(`connected to ${url}, trip ${tripId}, ${speedMps} m/s${camera ? ", camera on" : ""}${eyeImage ? `, eye photo ${basename(eyeImage)}` : ""}`);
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
    // Like the app, GPS is only sent while connected (only the newest position matters).
    if (socket.connected) socket.emit("alive:event", {
      eventId: randomBytes(8).toString("hex"),
      type: "gps",
      driverId,
      tripId,
      at: Date.now(),
      payload: { ...p, accuracy: 8, speed: stalled ? 0 : speedMps, heading: 90, distanceAlongM: along, offRouteM: 0, lowConfidence: false },
    });

    if (eyePhoto) {
      for (const s of signals) {
        if (!passed.has(s.id) && along >= s.distanceAlongM) {
          passed.add(s.id);
          const form = new FormData();
          form.set("junction", s.id);
          form.set("image", eyePhoto, basename(eyeImage!));
          const res = await fetch(`${url}/api/camera/check?tripId=${tripId}`, { method: "POST", body: form });
          const out = (await res.json().catch(() => ({}))) as { ambulance?: boolean; eye?: { label: string; confidence: number }; error?: string };
          console.log(
            `${stamp()}  eye at ${s.name}: ${res.ok ? `${out.ambulance ? "ambulance" : "no ambulance"} (${out.eye?.label}, ${Math.round((out.eye?.confidence ?? 0) * 100)}%)` : `failed: ${out.error ?? res.status}`}`,
          );
        }
      }
    } else if (camera) {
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
