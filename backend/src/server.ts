import { createServer } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import express from "express";
import cors from "cors";
import { Server } from "socket.io";
import { AuthError, AuthService } from "./auth.js";
import { adminOnly, authRoutes, sameText } from "./authRoutes.js";
import { cameraRoutes } from "./camera.js";
import { config } from "./config.js";
import { Coordinator } from "./coordinator.js";
import { loadDemoRoute, type DemoRoute } from "./demoRoute.js";
import { Dedupe, handleEvent } from "./events.js";
import { LiveLog, type Log } from "./liveLog.js";
import { smsSenderFromConfig, type SmsSender } from "./sms.js";
import { TripService } from "./trips.js";

/** Builds the HTTP and Socket.IO server without starting it (tests start it on a free port). */
export function createAliveServer(deps: {
  db: DatabaseSync;
  log?: Log;
  auth?: AuthService;
  adminKey?: string;
  eyeUrl?: string;
  demoRoutePath?: string;
  trips?: TripService;
  sms?: SmsSender | null;
}) {
  const { db } = deps;
  const adminKey = deps.adminKey ?? config.adminKey;
  const liveLog = new LiveLog();
  const log: Log = (text, kind, meta) => {
    liveLog.add(text, kind, meta);
    deps.log?.(text, kind, meta);
  };
  const sms = deps.sms === undefined ? smsSenderFromConfig(config) : deps.sms;
  const auth = deps.auth ?? new AuthService(db, config, Date.now, log, sms);
  const trips = deps.trips ?? new TripService(db, log);

  const app = express();
  app.use(cors({ origin: config.clientOrigin }));
  app.use(express.json({ limit: "1mb" }));

  const httpServer = createServer(app);
  // linkOnline is the demo network switch (below). While it is off, new connections fail at the
  // transport level, which clients treat as a network fault and keep retrying (a refusal in the
  // auth check would make them give up). The control room connects with role=control and is
  // never cut off.
  let linkOnline = true;
  const io = new Server(httpServer, {
    cors: { origin: config.clientOrigin },
    allowRequest: (req, done) => done(null, linkOnline || new URL(req.url ?? "/", "http://x").searchParams.get("role") === "control"),
  });
  const control = io.of("/control");

  const driverRoom = (driverId: string) => `driver:${driverId}`;
  const coordinator = new Coordinator((driverId, msg) => io.to(driverRoom(driverId)).emit("signal:status", msg), log, trips);
  const dedupe = new Dedupe(db);

  // Live trips from before a restart carry on where they were.
  const restored = trips.liveRuns(Date.now());
  coordinator.restore(restored);
  if (restored.length) log(`restored ${restored.length} live trip(s) from the database`, "trip");

  const signedInDriver = (req: express.Request, res: express.Response): string | null => {
    try {
      return auth.session(req.get("authorization")?.match(/^Bearer (.+)$/i)?.[1]).session.driverId;
    } catch {
      res.status(401).json({ error: "unauthorized" });
      return null;
    }
  };

  // ---------- network switch (demo) ----------
  // Off = the phones lose their link to the server. The app keeps its events and retries; the
  // signals keep going on the LoRa relay and the estimated position. On = the app reconnects
  // and sends what it kept.
  const setNetwork = (online: boolean) => {
    if (online === linkOnline) return;
    linkOnline = online;
    log(online ? "network switch ON: phones can reach the server again" : "network switch OFF: phones cut off from the server, signals continue on LoRa", "network");
    // Drop the connection itself (not a server "disconnect"), so the app sees a network fault and retries.
    if (!online) for (const s of io.of("/").sockets.values()) s.conn.close();
    control.emit("network", { online });
  };

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "alive-backend" });
  });

  app.use(authRoutes(auth, adminKey));

  /** The shared demo route and its 5 demo signals (read-only, no sign-in). Read once, then cached. */
  let demoRoute: DemoRoute | null = null;
  app.get("/api/demo/route", (_req, res) => {
    try {
      demoRoute ??= loadDemoRoute(deps.demoRoutePath ?? config.demoRoutePath);
      res.json(demoRoute);
    } catch {
      res.status(404).json({ error: "demo_route_missing" });
    }
  });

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

  app.get("/api/admin/network", adminOnly(adminKey), (_req, res) => {
    res.json({ online: linkOnline });
  });
  app.post("/api/admin/network", adminOnly(adminKey), (req, res) => {
    if (typeof req.body?.online !== "boolean") {
      res.status(400).json({ error: "send { online: true | false }" });
      return;
    }
    setNetwork(req.body.online);
    res.json({ online: linkOnline });
  });

  app.use(cameraRoutes({ coordinator, log, eyeUrl: deps.eyeUrl ?? config.eyeUrl, cameraKey: config.cameraKey }));

  // ---------- driver app ----------
  // The app sends { token, driverId } from its login session. Only approved drivers with a live
  // session may connect.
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
    log(`driver ${driverId} connected`, "driver", { driverId });
    void socket.join(driverRoom(driverId));

    // After a reconnect the app gets the current signal states straight away.
    for (const msg of coordinator.snapshot(driverId, Date.now())) socket.emit("signal:status", msg);

    socket.on("alive:event", (raw: unknown, ack?: unknown) => {
      let result;
      try {
        result = handleEvent(raw, driverId, { coordinator, dedupe, log, now: Date.now(), trips });
      } catch (e) {
        // For example the database is busy: the app keeps the event and sends it again.
        log(`event from ${driverId} failed: ${(e as Error).message}`, "driver", { driverId });
        result = { ok: false };
      }
      if (typeof ack === "function") ack(result);
    });

    socket.on("disconnect", (reason) => log(`driver ${driverId} disconnected (${reason})`, "driver", { driverId }));
  });

  // ---------- control room ----------
  // Live log, live trips and the network switch, for the demo. Needs the admin key.
  control.use((socket, next) => {
    const key = socket.handshake.auth?.adminKey;
    if (!adminKey || typeof key !== "string" || !sameText(key, adminKey)) next(new Error(adminKey ? "unauthorized" : "control room is off (set ADMIN_KEY)"));
    else next();
  });

  control.on("connection", (socket) => {
    socket.emit("log:backlog", liveLog.recent());
    socket.emit("network", { online: linkOnline });
    socket.emit("trips", coordinator.trips());
    socket.on("network:set", (online: unknown, ack?: unknown) => {
      if (typeof online === "boolean") setNetwork(online);
      if (typeof ack === "function") ack({ online: linkOnline });
    });
  });

  liveLog.subscribe((entry) => control.emit("log", entry));
  // Trip positions change with every GPS fix, so the control room gets a fresh copy each second.
  const tripsTimer = setInterval(() => {
    if (control.sockets.size) control.emit("trips", coordinator.trips());
  }, 1_000);
  httpServer.on("close", () => clearInterval(tripsTimer));

  return { app, httpServer, io, coordinator, auth, trips, liveLog, setNetwork };
}
