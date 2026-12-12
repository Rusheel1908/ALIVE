/**
 * Junction cameras.
 *
 *   POST /api/camera/check?tripId=...  multipart form, passed unchanged to Dr Darwin Eye's POST /check:
 *       junction  the signal id (as in the trip's signal list)
 *       image | images  one photo or several frames;  audio  optional WAV
 *     The eye decides whether a real ambulance is there. If it is, the signal is marked passed
 *     and verified for the live trip that expects it.
 *
 *   POST /api/camera/passage  { signalId, tripId? }
 *     For a camera that has already decided by itself (or for tests and the demo).
 */
import { Readable } from "node:stream";
import { Router, type NextFunction, type Request, type Response } from "express";
import type { Coordinator } from "./coordinator.js";
import type { Log } from "./liveLog.js";

/** What Dr Darwin Eye answers (dr-darwin/eye/app.py). */
export type EyeResult = { junction: string; ambulance: boolean; confidence: number; label: string; clues?: Record<string, number | null> };

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const EYE_TIMEOUT_MS = 30_000;

export function cameraRoutes(deps: { coordinator: Coordinator; log: Log; eyeUrl: string; cameraKey: string }): Router {
  const { coordinator, log, eyeUrl, cameraKey } = deps;
  const r = Router();

  const cameraOnly = (req: Request, res: Response, next: NextFunction) => {
    if (cameraKey && req.get("x-camera-key") !== cameraKey) {
      res.status(401).json({ ok: false, error: "bad camera key" });
      return;
    }
    next();
  };

  const passage = (signalId: string, tripId: string | undefined, how: string) => {
    const matched = coordinator.cameraPassage(signalId, Date.now(), tripId);
    log(`camera at ${signalId}: ambulance passage ${how}, ${matched ? "confirmed" : "but no live trip expects it"}`, "camera", { signalId, tripId });
    return matched;
  };

  r.post("/api/camera/passage", cameraOnly, (req, res) => {
    const { signalId, tripId } = req.body ?? {};
    if (typeof signalId !== "string" || !signalId) {
      res.status(400).json({ ok: false, error: "signalId required" });
      return;
    }
    res.json({ ok: true, matched: passage(signalId, typeof tripId === "string" ? tripId : undefined, "reported") });
  });

  r.post("/api/camera/check", cameraOnly, async (req, res) => {
    const type = req.get("content-type") ?? "";
    if (!type.startsWith("multipart/form-data")) {
      res.status(400).json({ ok: false, error: "send multipart/form-data with junction and image(s), as for the eye's /check" });
      return;
    }
    if (Number(req.get("content-length") ?? 0) > MAX_UPLOAD_BYTES) {
      res.status(413).json({ ok: false, error: "upload too large" });
      return;
    }

    let answer: globalThis.Response;
    try {
      answer = await fetch(`${eyeUrl}/check`, {
        method: "POST",
        headers: { "content-type": type },
        body: Readable.toWeb(req) as ReadableStream,
        duplex: "half",
        signal: AbortSignal.timeout(EYE_TIMEOUT_MS),
      } as RequestInit);
    } catch (e) {
      log(`camera check failed: Dr Darwin Eye at ${eyeUrl} not reachable (${(e as Error).message})`, "camera");
      res.status(502).json({ ok: false, error: "eye_unavailable" });
      return;
    }

    const body = (await answer.json().catch(() => null)) as (EyeResult & { detail?: unknown }) | null;
    if (!answer.ok || !body || typeof body.junction !== "string") {
      res.status(answer.ok ? 502 : answer.status).json({ ok: false, error: "eye_error", detail: body?.detail ?? null });
      return;
    }

    const tripId = typeof req.query.tripId === "string" ? req.query.tripId : undefined;
    const confidence = `${Math.round(body.confidence * 100)}%`;
    if (!body.ambulance) {
      log(`camera at ${body.junction}: eye sees no ambulance (${body.label}, ${confidence})`, "camera", { signalId: body.junction });
      res.json({ ok: true, ambulance: false, matched: false, eye: body });
      return;
    }
    const matched = passage(body.junction, tripId, `seen by the eye (${confidence})`);
    res.json({ ok: true, ambulance: true, matched, eye: body });
  });

  return r;
}
