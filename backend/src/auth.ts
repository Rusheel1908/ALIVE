/**
 * Driver accounts: OTP, registration, approval, PIN login, sessions.
 * Mirrors the AuthService interface in frontend/src/services/auth.ts, with the same error codes.
 */
import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { DatabaseSync } from "node:sqlite";
import { config } from "./config.js";
import { isRegisteredHospital } from "./hospitals.js";
import type { Log } from "./liveLog.js";
import type { SmsSender } from "./sms.js";

const scryptAsync = promisify(scrypt) as (pin: string, salt: string, keylen: number) => Promise<Buffer>;

export type AuthErrorCode =
  | "invalid_mobile"
  | "invalid_pin"
  | "missing_fields"
  | "duplicate_employee"
  | "duplicate_mobile"
  | "otp_invalid"
  | "otp_expired"
  | "wrong_credentials"
  | "locked"
  | "not_found"
  | "rejected"
  // new on the server, not yet known to the app:
  | "too_many_requests"
  | "unauthorized"
  | "sms_failed";

export class AuthError extends Error {
  constructor(
    readonly code: AuthErrorCode,
    readonly retryAfterS?: number,
  ) {
    super(code);
  }
}

export type Approval = "pending" | "approved" | "rejected";
export type OtpPurpose = "register" | "reset_pin" | "change_mobile";
const PURPOSES: OtpPurpose[] = ["register", "reset_pin", "change_mobile"];

/** What the app sees of a driver (same shape as the app's Driver type). */
export type Driver = {
  driverId: string;
  fullName: string;
  mobile: string;
  employeeId: string;
  hospitalId: string;
  approval: Approval;
  createdAt: number;
  approvedAt?: number;
};

export type Session = { token: string; driverId: string; expiresAt: number };
export type OtpRequest = { requestId: string; expiresAt: number; devCode?: string };
export type RegisterInput = { fullName: string; mobile: string; hospitalId: string; employeeId: string; pin: string };

type DriverRow = {
  driver_id: string;
  full_name: string;
  mobile: string;
  employee_id: string;
  hospital_id: string;
  approval: Approval;
  created_at: number;
  approved_at: number | null;
  pin_hash: string;
  pin_salt: string;
  failed_attempts: number;
  locked_until: number;
};

type OtpRow = { request_id: string; mobile: string; purpose: OtpPurpose; code_hash: string; created_at: number; expires_at: number; attempts: number; verified: number };

export type AuthOptions = Pick<
  typeof config,
  "otpDevCodes" | "autoApproveS" | "sessionHours" | "otpTtlS" | "otpCooldownS" | "otpPerHour" | "otpMaxAttempts" | "loginMaxAttempts" | "loginLockS"
>;

export const isValidMobile = (m: unknown): m is string => typeof m === "string" && /^[6-9]\d{9}$/.test(m);
export const isValidPin = (p: unknown): p is string => typeof p === "string" && /^\d{4}$/.test(p);
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const sameHex = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
export const hashPin = async (pin: string, salt: string) => (await scryptAsync(pin, salt, 32)).toString("hex");

export class AuthService {
  constructor(
    private db: DatabaseSync,
    private opts: AuthOptions = config,
    private now: () => number = Date.now,
    private log: Log = () => {},
    private sms: SmsSender | null = null,
  ) {}

  // ---------- OTP ----------

  async requestOtp(mobile: unknown, purpose: unknown): Promise<OtpRequest> {
    if (!isValidMobile(mobile)) throw new AuthError("invalid_mobile");
    if (!PURPOSES.includes(purpose as OtpPurpose)) throw new AuthError("missing_fields");
    const now = this.now();
    const recent = this.db
      .prepare("SELECT created_at FROM otps WHERE mobile = ? AND created_at > ? ORDER BY created_at DESC")
      .all(mobile, now - 3_600_000) as { created_at: number }[];
    if (recent.length) {
      const wait = Math.ceil((recent[0].created_at + this.opts.otpCooldownS * 1000 - now) / 1000);
      if (wait > 0) throw new AuthError("too_many_requests", wait);
    }
    if (recent.length >= this.opts.otpPerHour) {
      throw new AuthError("too_many_requests", Math.ceil((recent[recent.length - 1].created_at + 3_600_000 - now) / 1000));
    }
    const requestId = randomBytes(12).toString("hex");
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const expiresAt = now + this.opts.otpTtlS * 1000;
    this.db.prepare("DELETE FROM otps WHERE expires_at < ?").run(now - 3_600_000);
    this.db
      .prepare("INSERT INTO otps (request_id, mobile, purpose, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(requestId, mobile, purpose as string, sha256(`${requestId}:${code}`), now, expiresAt);
    const masked = `******${mobile.slice(-4)}`;
    if (this.sms) {
      try {
        await this.sms.sendOtp(mobile, code, Math.max(1, Math.round(this.opts.otpTtlS / 60)));
        this.log(`OTP for ${masked} (${purpose}) sent by SMS (${this.sms.name})`, "auth");
      } catch (e) {
        // The driver never got this code: drop it, so it neither works nor counts towards the limits.
        this.db.prepare("DELETE FROM otps WHERE request_id = ?").run(requestId);
        this.log(`OTP SMS to ${masked} failed (${this.sms.name}): ${(e as Error).message}`, "auth");
        throw new AuthError("sms_failed");
      }
    } else if (!this.opts.otpDevCodes) {
      this.db.prepare("DELETE FROM otps WHERE request_id = ?").run(requestId);
      this.log(`OTP for ${masked} not sent: no SMS gateway (SMS_PROVIDER) and OTP_DEV_CODES is off`, "auth");
      throw new AuthError("sms_failed");
    }
    if (this.opts.otpDevCodes) {
      this.log(`OTP for ${masked} (${purpose}): ${code}  [development code]`, "auth");
      return { requestId, expiresAt, devCode: code };
    }
    return { requestId, expiresAt };
  }

  verifyOtp(requestId: unknown, code: unknown): void {
    const otp = typeof requestId === "string" ? this.otp(requestId) : undefined;
    if (!otp || otp.attempts >= this.opts.otpMaxAttempts) throw new AuthError("otp_invalid");
    if (otp.expires_at < this.now()) throw new AuthError("otp_expired");
    const ok = sameHex(sha256(`${otp.request_id}:${text(code)}`), otp.code_hash);
    this.db.prepare("UPDATE otps SET attempts = attempts + 1, verified = verified OR ? WHERE request_id = ?").run(ok ? 1 : 0, otp.request_id);
    if (!ok) throw new AuthError("otp_invalid");
  }

  // ---------- registration and approval ----------

  async register(input: Partial<Record<keyof RegisterInput, unknown>>, otpRequestId: unknown): Promise<Driver> {
    const fullName = text(input.fullName);
    const employeeId = text(input.employeeId).toUpperCase();
    const hospitalId = text(input.hospitalId);
    if (!fullName || !employeeId || !hospitalId || !isRegisteredHospital(hospitalId)) throw new AuthError("missing_fields");
    if (!isValidMobile(input.mobile)) throw new AuthError("invalid_mobile");
    if (!isValidPin(input.pin)) throw new AuthError("invalid_pin");
    const mobile = input.mobile;
    if (this.db.prepare("SELECT 1 FROM drivers WHERE employee_id = ?").get(employeeId)) throw new AuthError("duplicate_employee");
    if (this.db.prepare("SELECT 1 FROM drivers WHERE mobile = ?").get(mobile)) throw new AuthError("duplicate_mobile");
    const salt = randomBytes(16).toString("hex");
    const pinHash = await hashPin(input.pin, salt);
    this.consumeOtp(otpRequestId, mobile, "register");
    const driverId = `drv_${randomBytes(6).toString("hex")}`;
    try {
      this.db
        .prepare(
          "INSERT INTO drivers (driver_id, full_name, mobile, employee_id, hospital_id, approval, created_at, pin_hash, pin_salt) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)",
        )
        .run(driverId, fullName, mobile, employeeId, hospitalId, this.now(), pinHash, salt);
    } catch (e) {
      // Another registration with the same details finished while the PIN was being hashed.
      const msg = String((e as Error).message);
      if (msg.includes("drivers.employee_id")) throw new AuthError("duplicate_employee");
      if (msg.includes("drivers.mobile")) throw new AuthError("duplicate_mobile");
      throw e;
    }
    this.log(`driver ${driverId} (${employeeId}) registered, waiting for approval`, "auth", { driverId });
    return this.toDriver(this.row(driverId)!);
  }

  /** Approval status. Without the driver's own session the mobile number is masked. */
  checkApproval(driverId: unknown, ownSession = false): Driver {
    const row = typeof driverId === "string" ? this.row(driverId) : undefined;
    if (!row) throw new AuthError("not_found");
    const d = this.toDriver(this.autoApprove(row));
    return ownSession ? d : { ...d, mobile: `******${d.mobile.slice(-4)}` };
  }

  listDrivers(approval?: unknown): Driver[] {
    const rows = (
      typeof approval === "string" && approval
        ? this.db.prepare("SELECT * FROM drivers WHERE approval = ? ORDER BY created_at").all(approval)
        : this.db.prepare("SELECT * FROM drivers ORDER BY created_at").all()
    ) as DriverRow[];
    return rows.map((r) => this.toDriver(r));
  }

  setApproval(driverId: string, approval: "approved" | "rejected"): Driver {
    if (!this.row(driverId)) throw new AuthError("not_found");
    this.db.prepare("UPDATE drivers SET approval = ?, approved_at = ? WHERE driver_id = ?").run(approval, approval === "approved" ? this.now() : null, driverId);
    if (approval === "rejected") this.db.prepare("DELETE FROM sessions WHERE driver_id = ?").run(driverId);
    this.log(`driver ${driverId} ${approval}`, "auth", { driverId });
    return this.toDriver(this.row(driverId)!);
  }

  // ---------- sign in ----------

  async login(employeeIdRaw: unknown, pin: unknown): Promise<{ session: Session; driver: Driver }> {
    const employeeId = text(employeeIdRaw).toUpperCase();
    const row = this.db.prepare("SELECT * FROM drivers WHERE employee_id = ?").get(employeeId) as DriverRow | undefined;
    const pinText = typeof pin === "string" ? pin : "";
    if (!row) {
      await hashPin(pinText || "0000", "timing"); // same work either way, so timing does not reveal accounts
      throw new AuthError("wrong_credentials");
    }
    const now = this.now();
    if (row.locked_until > now) throw new AuthError("locked", Math.ceil((row.locked_until - now) / 1000));
    if (row.approval === "rejected") throw new AuthError("rejected");
    if (!sameHex(await hashPin(pinText, row.pin_salt), row.pin_hash)) {
      const failed = row.failed_attempts + 1;
      const lock = failed >= this.opts.loginMaxAttempts;
      this.db
        .prepare("UPDATE drivers SET failed_attempts = ?, locked_until = ? WHERE driver_id = ?")
        .run(lock ? 0 : failed, lock ? now + this.opts.loginLockS * 1000 : 0, row.driver_id);
      throw lock ? new AuthError("locked", this.opts.loginLockS) : new AuthError("wrong_credentials");
    }
    this.db.prepare("UPDATE drivers SET failed_attempts = 0, locked_until = 0 WHERE driver_id = ?").run(row.driver_id);
    const token = randomBytes(32).toString("base64url");
    const expiresAt = now + this.opts.sessionHours * 3_600_000;
    this.db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now);
    this.db.prepare("INSERT INTO sessions (token_hash, driver_id, created_at, expires_at) VALUES (?, ?, ?, ?)").run(sha256(token), row.driver_id, now, expiresAt);
    return { session: { token, driverId: row.driver_id, expiresAt }, driver: this.toDriver(this.autoApprove(row)) };
  }

  /** The session and driver for a token, or throws unauthorized. */
  session(token: unknown): { session: Session; driver: Driver } {
    if (typeof token !== "string" || !token) throw new AuthError("unauthorized");
    const s = this.db.prepare("SELECT driver_id, expires_at FROM sessions WHERE token_hash = ?").get(sha256(token)) as
      | { driver_id: string; expires_at: number }
      | undefined;
    if (!s || s.expires_at < this.now()) throw new AuthError("unauthorized");
    const row = this.row(s.driver_id);
    if (!row || row.approval === "rejected") throw new AuthError("unauthorized");
    return { session: { token, driverId: s.driver_id, expiresAt: s.expires_at }, driver: this.toDriver(this.autoApprove(row)) };
  }

  logout(token: unknown): void {
    if (typeof token === "string") this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
  }

  async resetPin(employeeIdRaw: unknown, mobile: unknown, otpRequestId: unknown, newPin: unknown): Promise<void> {
    if (!isValidPin(newPin)) throw new AuthError("invalid_pin");
    if (!isValidMobile(mobile)) throw new AuthError("invalid_mobile");
    const row = this.db.prepare("SELECT * FROM drivers WHERE employee_id = ? AND mobile = ?").get(text(employeeIdRaw).toUpperCase(), mobile) as DriverRow | undefined;
    if (!row) throw new AuthError("not_found");
    const salt = randomBytes(16).toString("hex");
    const pinHash = await hashPin(newPin, salt);
    this.consumeOtp(otpRequestId, mobile, "reset_pin");
    this.db.prepare("UPDATE drivers SET pin_hash = ?, pin_salt = ?, failed_attempts = 0, locked_until = 0 WHERE driver_id = ?").run(pinHash, salt, row.driver_id);
    // A new PIN signs out every device.
    this.db.prepare("DELETE FROM sessions WHERE driver_id = ?").run(row.driver_id);
  }

  // ---------- profile ----------

  updateName(driverId: string, fullName: unknown): Driver {
    const name = text(fullName);
    if (!name) throw new AuthError("missing_fields");
    this.db.prepare("UPDATE drivers SET full_name = ? WHERE driver_id = ?").run(name, driverId);
    return this.toDriver(this.row(driverId)!);
  }

  changeMobile(driverId: string, newMobile: unknown, otpRequestId: unknown): Driver {
    if (!isValidMobile(newMobile)) throw new AuthError("invalid_mobile");
    if (this.db.prepare("SELECT 1 FROM drivers WHERE mobile = ? AND driver_id <> ?").get(newMobile, driverId)) throw new AuthError("duplicate_mobile");
    this.consumeOtp(otpRequestId, newMobile, "change_mobile");
    this.db.prepare("UPDATE drivers SET mobile = ? WHERE driver_id = ?").run(newMobile, driverId);
    return this.toDriver(this.row(driverId)!);
  }

  // ---------- internals ----------

  private row(driverId: string): DriverRow | undefined {
    return this.db.prepare("SELECT * FROM drivers WHERE driver_id = ?").get(driverId) as DriverRow | undefined;
  }

  private otp(requestId: string): OtpRow | undefined {
    return this.db.prepare("SELECT * FROM otps WHERE request_id = ?").get(requestId) as OtpRow | undefined;
  }

  private consumeOtp(requestId: unknown, mobile: string, purpose: OtpPurpose): void {
    const otp = typeof requestId === "string" ? this.otp(requestId) : undefined;
    if (!otp || !otp.verified || otp.mobile !== mobile || otp.purpose !== purpose) throw new AuthError("otp_invalid");
    // A verified OTP stays usable for its own lifetime plus a few minutes to finish the form.
    if (otp.expires_at + 10 * 60_000 < this.now()) throw new AuthError("otp_expired");
    this.db.prepare("DELETE FROM otps WHERE request_id = ?").run(otp.request_id);
  }

  private autoApprove(row: DriverRow): DriverRow {
    if (row.approval !== "pending" || this.opts.autoApproveS <= 0 || this.now() - row.created_at < this.opts.autoApproveS * 1000) return row;
    this.setApproval(row.driver_id, "approved");
    return this.row(row.driver_id)!;
  }

  private toDriver(r: DriverRow): Driver {
    return {
      driverId: r.driver_id,
      fullName: r.full_name,
      mobile: r.mobile,
      employeeId: r.employee_id,
      hospitalId: r.hospital_id,
      approval: r.approval,
      createdAt: r.created_at,
      ...(r.approved_at ? { approvedAt: r.approved_at } : {}),
    };
  }
}
