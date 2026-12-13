const num = (name: string, fallback: number) => {
  const raw = process.env[name];
  return raw !== undefined && raw !== "" && Number.isFinite(Number(raw)) ? Number(raw) : fallback;
};

export const config = {
  port: num("PORT", 4000),
  clientOrigin: process.env.CLIENT_ORIGIN ?? "http://localhost:5173",
  /** The 3D hardware simulation view (frontend `npm run dev:hardware`), also allowed to call the server. Empty = off. */
  hardwareOrigin: process.env.HARDWARE_ORIGIN ?? "http://localhost:5181",
  /** The PVGIS irradiance profile used by the hardware view's solar model. */
  solarProfilePath: process.env.SOLAR_PROFILE_PATH ?? "data/solar-blr.json",
  /** If set, camera reports must send it in the x-camera-key header. */
  cameraKey: process.env.CAMERA_KEY ?? "",
  /** Dr Darwin Eye, which checks camera frames for a real ambulance. */
  eyeUrl: (process.env.EYE_URL ?? "http://localhost:8000").replace(/\/+$/, ""),
  /** Dr Darwin Brain, which plans the LoRa relay and the ETA to each signal. Empty = off. */
  brainUrl: (process.env.BRAIN_URL ?? "").replace(/\/+$/, ""),

  // ---------- driver accounts ----------
  dbPath: process.env.DB_PATH ?? "data/alive.db",
  /** The shared demo route (built by scripts/build-demo-route.ts), served at GET /api/demo/route. */
  demoRoutePath: process.env.DEMO_ROUTE_PATH ?? "data/demo-route.json",
  /** Needed for the hospital admin routes (approve / reject drivers). Empty turns them off. */
  adminKey: process.env.ADMIN_KEY ?? "",
  /**
   * Returns the OTP in the response (as `devCode`) and prints it in the server log, for development.
   * On by default only while no SMS gateway is set (SMS_PROVIDER); OTP_DEV_CODES=true|false overrides.
   */
  otpDevCodes: process.env.OTP_DEV_CODES ? process.env.OTP_DEV_CODES === "true" : !process.env.SMS_PROVIDER,

  // ---------- SMS gateway for OTPs (see src/sms.ts) ----------
  /** msg91 or twilio. Empty = no SMS is sent. */
  smsProvider: (process.env.SMS_PROVIDER ?? "").trim().toLowerCase(),
  smsTimeoutMs: num("SMS_TIMEOUT_MS", 10_000),
  /** MSG91 (India): auth key, and the id of the DLT-approved OTP template set up in MSG91. */
  msg91AuthKey: process.env.MSG91_AUTH_KEY ?? "",
  msg91TemplateId: process.env.MSG91_TEMPLATE_ID ?? "",
  /** Name of the template variable that holds the code, as written in the MSG91 template (##otp##). */
  msg91OtpVar: process.env.MSG91_OTP_VAR || "otp",
  /** Twilio: account SID, auth token, and the sender (a phone number, or a Messaging Service SID starting MG). */
  twilioAccountSid: process.env.TWILIO_ACCOUNT_SID ?? "",
  twilioAuthToken: process.env.TWILIO_AUTH_TOKEN ?? "",
  twilioFrom: process.env.TWILIO_FROM ?? "",
  /** Approve new drivers automatically after this many seconds (0 = only the admin approves). */
  autoApproveS: num("AUTO_APPROVE_S", 0),
  sessionHours: num("SESSION_HOURS", 12),
  otpTtlS: num("OTP_TTL_S", 300),
  /** Least time between two OTPs to one mobile, and most OTPs per mobile per hour. */
  otpCooldownS: num("OTP_COOLDOWN_S", 30),
  otpPerHour: num("OTP_PER_HOUR", 5),
  otpMaxAttempts: num("OTP_MAX_ATTEMPTS", 5),
  /** Wrong PINs in a row before the account is locked, and for how long. */
  loginMaxAttempts: num("LOGIN_MAX_ATTEMPTS", 5),
  loginLockS: num("LOGIN_LOCK_S", 300),
  /** Seeds the approved demo driver DEMO001 at startup (src/demoDriver.ts). Never in production. */
  demoDriver: process.env.DEMO_DRIVER === "true",
  demoDriverPin: process.env.DEMO_DRIVER_PIN || "1234",

  /** How often junction timers are checked. */
  tickMs: num("TICK_MS", 500),
  /** Simulated LoRa delay for the alert to hop from one signal to the next. */
  loraHopMs: num("LORA_HOP_MS", 400),
  /** A signal turns green when the ambulance is this many seconds away... */
  greenLeadS: num("GREEN_LEAD_S", 15),
  /** ...or this close, whichever comes first. */
  greenLeadM: num("GREEN_LEAD_M", 150),
  /** Simulated time for a signal controller to switch to green and report it. */
  controllerConfirmMs: num("CONTROLLER_CONFIRM_MS", 2_000),
  /** Ambulance counts as past a signal this far beyond it (matches the app). */
  passMarginM: num("PASS_MARGIN_M", 25),
  /** Speed assumed when the app sends none (m/s, about 30 km/h). */
  defaultSpeedMps: num("DEFAULT_SPEED_MPS", 8),
  /** A green signal goes back to normal after 2× the expected arrival time, never sooner than this. */
  minHoldS: num("MIN_HOLD_S", 10),
  /** After a timeout, wait this long before turning the same signal green again. */
  regreenCooldownS: num("REGREEN_COOLDOWN_S", 30),
  /** With no GPS for longer than this, position is no longer estimated forward. */
  deadReckonMaxS: num("DEAD_RECKON_MAX_S", 120),
  /** Remember event ids this long to ignore repeats. */
  dedupeTtlMs: num("DEDUPE_TTL_MS", 6 * 3_600_000),
  /** A live trip not updated for this long is not restored after a restart (it is closed as abandoned). */
  liveTripMaxAgeH: num("LIVE_TRIP_MAX_AGE_H", 6),

  // ---------- calculated time saved (see src/timeSaved.ts) ----------
  /**
   * Usual signal timing, used where a junction has no timing of its own in SIGNAL_TIMINGS_PATH.
   * A vehicle arriving at a random moment waits red² / (2 × cycle) on average: 80 s red in a
   * 120 s cycle gives about 27 s.
   */
  signalCycleS: num("SIGNAL_CYCLE_S", 120),
  signalRedS: num("SIGNAL_RED_S", 80),
  /** Optional JSON file: { "<signalId>": { "cycleS": 150, "redS": 100 }, ... } */
  signalTimingsPath: process.env.SIGNAL_TIMINGS_PATH ?? "",
  /** GPS within this distance of a signal counts as being at it. */
  signalZoneM: num("SIGNAL_ZONE_M", 150),
  /** Below this speed the ambulance counts as stopped. */
  stoppedSpeedMps: num("STOPPED_SPEED_MPS", 1.5),
  /** GPS gaps longer than this are not counted (the ambulance's speed in the gap is unknown). */
  maxGpsGapS: num("MAX_GPS_GAP_S", 15),
};
