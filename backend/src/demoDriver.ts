/**
 * Opt-in demo account, so the stage demo always has a driver who can sign in, even on a fresh database.
 * Off unless DEMO_DRIVER=true, and refused when NODE_ENV=production.
 * Only driver details: employee ID DEMO001, a fake 9000000xxx mobile, Victoria Hospital, approved.
 */
import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { hashPin, isValidPin } from "./auth.js";
import type { Log } from "./liveLog.js";

export const DEMO_EMPLOYEE_ID = "DEMO001";
export const DEMO_MOBILE = "9000000001";

export type DemoDriverOptions = { enabled: boolean; pin: string; production: boolean };

export type DemoSeedResult = "off" | "refused" | "exists" | "created";

/** Creates the approved demo driver once. Leaves an existing DEMO001 untouched. */
export async function seedDemoDriver(db: DatabaseSync, o: DemoDriverOptions, log: Log = () => {}, now = Date.now()): Promise<DemoSeedResult> {
  if (!o.enabled) return "off";
  if (o.production) {
    log("DEMO_DRIVER is ignored in production (NODE_ENV=production)", "auth");
    return "refused";
  }
  if (!isValidPin(o.pin)) {
    log("DEMO_DRIVER_PIN must be 4 digits: demo driver not created", "auth");
    return "refused";
  }
  if (db.prepare("SELECT 1 FROM drivers WHERE employee_id = ?").get(DEMO_EMPLOYEE_ID)) {
    log(`demo driver ${DEMO_EMPLOYEE_ID} already exists (left as it is)`, "auth");
    return "exists";
  }
  if (db.prepare("SELECT 1 FROM drivers WHERE mobile = ?").get(DEMO_MOBILE)) {
    log(`demo driver not created: mobile ${DEMO_MOBILE} belongs to another driver`, "auth");
    return "refused";
  }
  const salt = randomBytes(16).toString("hex");
  const pinHash = await hashPin(o.pin, salt);
  db.prepare(
    "INSERT INTO drivers (driver_id, full_name, mobile, employee_id, hospital_id, approval, created_at, approved_at, pin_hash, pin_salt) VALUES (?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?)",
  ).run(`drv_${randomBytes(6).toString("hex")}`, "Demo Driver", DEMO_MOBILE, DEMO_EMPLOYEE_ID, "victoria", now, now, pinHash, salt);
  log(`demo driver ${DEMO_EMPLOYEE_ID} created and approved (DEMO_DRIVER=true)`, "auth");
  return "created";
}
