import { Router, type NextFunction, type Request, type Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { AuthError, type AuthErrorCode, type AuthService } from "./auth.js";
import { registeredHospitals } from "./hospitals.js";

const STATUS: Record<AuthErrorCode, number> = {
  invalid_mobile: 400,
  invalid_pin: 400,
  missing_fields: 400,
  otp_invalid: 400,
  otp_expired: 400,
  duplicate_employee: 409,
  duplicate_mobile: 409,
  wrong_credentials: 401,
  unauthorized: 401,
  rejected: 403,
  not_found: 404,
  locked: 423,
  too_many_requests: 429,
  sms_failed: 503,
};

const bearer = (req: Request) => req.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];

export const sameText = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Runs a handler and turns AuthError into `{ error: code }` with a matching HTTP status. */
const handle =
  (fn: (req: Request, res: Response) => unknown) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const out = await fn(req, res);
      if (!res.headersSent) res.json(out ?? { ok: true });
    } catch (e) {
      if (!(e instanceof AuthError)) return next(e);
      if (e.retryAfterS) res.set("Retry-After", String(e.retryAfterS));
      res.status(STATUS[e.code]).json({ error: e.code, ...(e.retryAfterS ? { retryAfterS: e.retryAfterS } : {}) });
    }
  };

/**
 * /api/auth/...  for the driver app (one route per method of the app's AuthService)
 * /api/admin/... for the hospital admin, with the x-admin-key header
 * /api/hospitals the hospitals a driver can register with
 */
/** Lets a request through only with the right x-admin-key header (and never when no key is set). */
export const adminOnly = (adminKey: string) => (req: Request, res: Response, next: NextFunction) => {
  const key = req.get("x-admin-key") ?? "";
  if (!adminKey || !sameText(key, adminKey)) {
    res.status(adminKey ? 401 : 403).json({ error: adminKey ? "unauthorized" : "admin routes are off (set ADMIN_KEY)" });
    return;
  }
  next();
};

export function authRoutes(auth: AuthService, adminKey: string): Router {
  const r = Router();
  const me = (req: Request) => auth.session(bearer(req));

  r.get("/api/hospitals", (_req, res) => {
    res.json(registeredHospitals);
  });

  r.post("/api/auth/otp", handle((req) => auth.requestOtp(req.body?.mobile, req.body?.purpose)));
  r.post("/api/auth/otp/verify", handle((req) => auth.verifyOtp(req.body?.requestId, req.body?.code)));
  r.post("/api/auth/register", handle(async (req) => ({ driver: await auth.register(req.body ?? {}, req.body?.otpRequestId) })));
  r.get(
    "/api/auth/drivers/:driverId/approval",
    handle((req) => {
      let own = false;
      try {
        own = me(req).session.driverId === req.params.driverId;
      } catch {
        // no session: answered with the mobile number masked
      }
      return { driver: auth.checkApproval(req.params.driverId, own) };
    }),
  );
  r.post("/api/auth/login", handle((req) => auth.login(req.body?.employeeId, req.body?.pin)));
  r.get("/api/auth/me", handle((req) => me(req)));
  r.post("/api/auth/logout", handle((req) => auth.logout(bearer(req))));
  r.post("/api/auth/reset-pin", handle((req) => auth.resetPin(req.body?.employeeId, req.body?.mobile, req.body?.otpRequestId, req.body?.newPin)));
  r.patch("/api/auth/me", handle((req) => ({ driver: auth.updateName(me(req).session.driverId, req.body?.fullName) })));
  r.post("/api/auth/me/mobile", handle((req) => ({ driver: auth.changeMobile(me(req).session.driverId, req.body?.newMobile, req.body?.otpRequestId) })));

  // ---------- hospital admin ----------
  const admin = adminOnly(adminKey);
  r.get("/api/admin/drivers", admin, handle((req) => auth.listDrivers(req.query.approval)));
  r.post("/api/admin/drivers/:driverId/approve", admin, handle((req) => ({ driver: auth.setApproval(String(req.params.driverId), "approved") })));
  r.post("/api/admin/drivers/:driverId/reject", admin, handle((req) => ({ driver: auth.setApproval(String(req.params.driverId), "rejected") })));

  return r;
}
