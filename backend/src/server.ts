import { createServer } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import express from "express";
import cors from "cors";
import { Server } from "socket.io";
import { AuthError, AuthService } from "./auth.js";
import { authRoutes } from "./authRoutes.js";
import { cameraRoutes } from "./camera.js";
import { config } from "./config.js";
import { Coordinator, type Log } from "./coordinator.js";
import { Dedupe, handleEvent } from "./events.js";
import { smsSenderFromConfig, type SmsSender } from "./sms.js";
import { TripService } from "./trips.js";

/** Builds the HTTP and Socket.IO server without starting it (tests start it on a free port). */
export function createAliveServer(deps: {
  db: DatabaseSync;
  log: Log;
  auth?: AuthService;
  adminKey?: string;
  eyeUrl?: string;
  trips?: TripService;
  sms?: SmsSender | null;
}) {
  const { db, log } = deps;
  const sms = deps.sms === undefined ? smsSenderFromConfig(config) : deps.sms;
  const auth = deps.auth ?? new AuthService(db, config, Date.now, log, sms);
  const trips = deps.trips ?? new TripService(db, log);

  const app = express();
  app.use(cors({ origin: config.clientOrigin }));
  app.use(express.json({ limit: "1mb" }));

  const httpServer = createServer(app);
  const io = new Server(httpServer, { cors: { origin: config.clientOrigin } });

  const driverRoom = (driverId: string) => `driver:${driverId}`;
  const coordinator = new Coordinator((driverId, msg) => io.to(driverRoom(driverId)).emit("signal:status", msg), log, trips);
  const dedupe = new Dedupe(db);

  // Live trips from before a restart carry on where they were.
  const restored = trips.liveRuns(Date.now());
  coordinator.restore(restored);
  if (restored.length) log(`restored ${restored.length} live trip(s) from the database`);

  const signedInDriver = (req: express.Request, res: express.Response): string | null => {
    try {
      return auth.session(req.get("authorization")?.match(/^Bearer (.+)$/i)?.[1]).session.driverId;
    } catch {
      res.status(401).json({ error: "unauthorized" });
      return null;
    }
  };

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "alive-backend" });
  });

  app.use(authRoutes(auth, deps.adminKey ?? config.adminKey));

  /** Live trips and their signal states, for debugging and the demo. */
  app.get("/api/trips", (_req, res) => {
    res.json(coordinator.trips());
  });

  /** The signed-in driver's finished trips, newest first, with the server's stats and calculated time saved. */
  app.get("/api/trips/history", (req, res) => {
    const driver = signedInDriver(req, res);
    if (!driver) return;
    res.json({ trips: trips.history(driver, Number(req.query.limit) || 100) });
  });

  /** One of the signed-in driver's trips. */
  app.get("/api/trips/:tripId", (req, res) => {
    const driver = signedInDriver(req, res);
    if (!driver) return;
    const trip = trips.get(String(req.params.tripId));
    if (!trip || trip.driverId !== driver) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.json({ trip });
  });

  app.use(cameraRoutes({ coordinator, log, eyeUrl: deps.eyeUrl ?? config.eyeUrl, cameraKey: config.cameraKey }));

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
      let result;
      try {
        result = handleEvent(raw, driverId, { coordinator, dedupe, log, now: Date.now(), trips });
      } catch (e) {
        // For example the database is busy: the app keeps the event and sends it again.
        log(`event from ${driverId} failed: ${(e as Error).message}`);
        result = { ok: false };
      }
      if (typeof ack === "function") ack(result);
    });

    socket.on("disconnect", (reason) => log(`driver ${driverId} disconnected (${reason})`));
  });

  return { app, httpServer, io, coordinator, auth, trips };
}
