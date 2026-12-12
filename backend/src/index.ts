import "dotenv/config";
import { createServer } from "node:http";
import express from "express";
import cors from "cors";
import { Server } from "socket.io";
import { config } from "./config.js";
import { Coordinator } from "./coordinator.js";
import { Dedupe, handleEvent } from "./events.js";

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

const app = express();
app.use(cors({ origin: config.clientOrigin }));
app.use(express.json());

const httpServer = createServer(app);
const io = new Server(httpServer, { cors: { origin: config.clientOrigin } });

const driverRoom = (driverId: string) => `driver:${driverId}`;
const coordinator = new Coordinator((driverId, msg) => io.to(driverRoom(driverId)).emit("signal:status", msg), log);
const dedupe = new Dedupe();

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "alive-backend" });
});

/** Live trips and their signal states, for debugging and the demo. */
app.get("/api/trips", (_req, res) => {
  res.json(coordinator.trips());
});

/** The camera at a signal (Dr Darwin Eye) reports that an ambulance went through. */
app.post("/api/camera/passage", (req, res) => {
  if (config.cameraKey && req.get("x-camera-key") !== config.cameraKey) {
    res.status(401).json({ ok: false, error: "bad camera key" });
    return;
  }
  const { signalId, tripId } = req.body ?? {};
  if (typeof signalId !== "string" || !signalId) {
    res.status(400).json({ ok: false, error: "signalId required" });
    return;
  }
  const matched = coordinator.cameraPassage(signalId, Date.now(), typeof tripId === "string" ? tripId : undefined);
  log(`camera at ${signalId}: ambulance passage ${matched ? "confirmed" : "reported, but no live trip expects it"}`);
  res.json({ ok: true, matched });
});

// Driver connections. The app sends { token, driverId } when it connects.
// Tokens are not checked yet: the app still signs drivers in on the phone (no login API yet).
io.use((socket, next) => {
  const { token, driverId } = socket.handshake.auth ?? {};
  if (typeof token !== "string" || !token || typeof driverId !== "string" || !driverId) {
    next(new Error("unauthorized"));
    return;
  }
  socket.data.driverId = driverId;
  next();
});

io.on("connection", (socket) => {
  const driverId: string = socket.data.driverId;
  log(`driver ${driverId} connected (${socket.id})`);
  void socket.join(driverRoom(driverId));

  // After a reconnect the app gets the current signal states straight away.
  for (const msg of coordinator.snapshot(driverId, Date.now())) socket.emit("signal:status", msg);

  socket.on("alive:event", (raw: unknown, ack?: unknown) => {
    const result = handleEvent(raw, driverId, { coordinator, dedupe, log, now: Date.now() });
    if (typeof ack === "function") ack(result);
  });

  socket.on("disconnect", (reason) => log(`driver ${driverId} disconnected (${reason})`));
});

setInterval(() => coordinator.tick(Date.now()), config.tickMs);

httpServer.listen(config.port, () => {
  log(`ALIVE backend listening on http://localhost:${config.port}`);
});
