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
import { DemoEngine, isScenarioId, type DemoSettings } from "./demoEngine.js";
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
  const getDemoRoute = () => {
    try {
      return (demoRoute ??= loadDemoRoute(deps.demoRoutePath ?? config.demoRoutePath));
    } catch {
      return null;
    }
  };
  app.get("/api/demo/route", (_req, res) => {
    const route = getDemoRoute();
    if (route) res.json(route);
    else res.status(404).json({ error: "demo_route_missing" });
  });

  // The demo engine plays scenarios over the demo route, separately from live trips. It is run
  // from the control room (below) and reports to it; the scenario list is public and read-only.
  let demoEngine: DemoEngine | null = null;
  const getDemoEngine = () => {
    const route = getDemoRoute();
    if (route) demoEngine ??= new DemoEngine(route, (event, payload) => control.emit(event, payload), { log: (text) => log(text, "system") });
    return demoEngine;
  };
  app.get("/api/demo/scenarios", (_req, res) => {
    const engine = getDemoEngine();
    if (engine) res.json(engine.scenarios());
    else res.status(404).json({ error: "demo_route_missing" });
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

    // Demo engine: start { scenario, settings? }, pause, resume, stop. Each acks with the status.
    const demoStatus = getDemoEngine()?.status();
    if (demoStatus) socket.emit("demo:status", demoStatus);
    socket.on("demo:start", (raw: unknown, ack?: unknown) => {
      const reply = typeof ack === "function" ? ack : () => {};
      const engine = getDemoEngine();
      const req = (raw ?? {}) as { scenario?: unknown; settings?: unknown };
      if (!engine) return reply({ error: "demo_route_missing" });
      if (!isScenarioId(req.scenario)) return reply({ error: "unknown_scenario" });
      reply({ status: engine.start(req.scenario, demoOverrides(req.settings)) });
    });
    for (const cmd of ["pause", "resume", "stop"] as const) {
      socket.on(`demo:${cmd}`, (ack?: unknown) => {
        const status = getDemoEngine()?.[cmd]() ?? null;
        if (typeof ack === "function") ack({ status });
      });
    }
  });

  liveLog.subscribe((entry) => control.emit("log", entry));
  // Trip positions change with every GPS fix, so the control room gets a fresh copy each second.
  const tripsTimer = setInterval(() => {
    if (control.sockets.size) control.emit("trips", coordinator.trips());
  }, 1_000);
  httpServer.on("close", () => {
    clearInterval(tripsTimer);
    demoEngine?.stop();
  });

  return { app, httpServer, io, coordinator, auth, trips, liveLog, setNetwork };
}

/** Only known numeric settings (positive, finite) and a signal id are taken from the control room. */
function demoOverrides(raw: unknown): Partial<DemoSettings> {
  if (!raw || typeof raw !== "object") return {};
  const out: Partial<DemoSettings> = {};
  const numeric = ["speed", "requestLeadS", "greenLeadS", "restoreAfterS", "confirmTimeoutS", "failureWaitS", "offlineFromM", "offlineToM"] as const;
  for (const k of numeric) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0 && (k !== "speed" || v > 0)) out[k] = v;
  }
  const id = (raw as Record<string, unknown>).failedSignalId;
  if (typeof id === "string" && /^S\d{2}$/.test(id)) out.failedSignalId = id;
  return out;
}
