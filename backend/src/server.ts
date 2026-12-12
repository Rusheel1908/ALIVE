import { createServer } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import express from "express";
import cors from "cors";
import { Server } from "socket.io";
import { AuthError, AuthService } from "./auth.js";
import { authRoutes } from "./authRoutes.js";
import { config } from "./config.js";
import { Coordinator, type Log } from "./coordinator.js";
import { Dedupe, handleEvent } from "./events.js";

/** Builds the HTTP and Socket.IO server without starting it (tests start it on a free port). */
export function createAliveServer(deps: { db: DatabaseSync; log: Log; auth?: AuthService; adminKey?: string }) {
  const { db, log } = deps;
  const auth = deps.auth ?? new AuthService(db, config, Date.now, log);

  const app = express();
  app.use(cors({ origin: config.clientOrigin }));
  app.use(express.json({ limit: "1mb" }));

  const httpServer = createServer(app);
  const io = new Server(httpServer, { cors: { origin: config.clientOrigin } });

  const driverRoom = (driverId: string) => `driver:${driverId}`;
  const coordinator = new Coordinator((driverId, msg) => io.to(driverRoom(driverId)).emit("signal:status", msg), log);
  const dedupe = new Dedupe();

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "alive-backend" });
  });

  app.use(authRoutes(auth, deps.adminKey ?? config.adminKey));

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

  // Driver connections: the app sends { token, driverId } from its login session.
  // Only approved drivers with a live session may connect.
  io.use((socket, next) => {
    const { token, driverId } = socket.handshake.auth ?? {};
    try {
      const { session, driver } = auth.session(token);
      if (session.driverId !== driverId) throw new AuthError("unauthorized");
      if (driver.approval !== "approved") throw new AuthError("unauthorized");
      socket.data.driverId = driverId;
      next();
    } catch {
      next(new Error("unauthorized"));
    }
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

  return { app, httpServer, io, coordinator, auth };
}
