const num = (name: string, fallback: number) => {
  const raw = process.env[name];
  return raw !== undefined && raw !== "" && Number.isFinite(Number(raw)) ? Number(raw) : fallback;
};

export const config = {
  port: num("PORT", 4000),
  clientOrigin: process.env.CLIENT_ORIGIN ?? "http://localhost:5173",
  /** If set, camera reports must send it in the x-camera-key header. */
  cameraKey: process.env.CAMERA_KEY ?? "",
  /** Dr Darwin Eye, which checks camera frames for a real ambulance. */
  eyeUrl: (process.env.EYE_URL ?? "http://localhost:8000").replace(/\/+$/, ""),
  /** Dr Darwin Brain, which plans the LoRa relay and the ETA to each signal. Empty = off. */
  brainUrl: (process.env.BRAIN_URL ?? "").replace(/\/+$/, ""),

  // ---------- driver accounts ----------
  dbPath: process.env.DB_PATH ?? "data/alive.db",
  /** Needed for the hospital admin routes (approve / reject drivers). Empty turns them off. */
  adminKey: process.env.ADMIN_KEY ?? "",
  /**
   * There is no SMS gateway yet, so by default the OTP is returned in the response (as `devCode`)
   * and printed in the server log. Set OTP_DEV_CODES=false once a real SMS sender is connected.
   */
  otpDevCodes: process.env.OTP_DEV_CODES !== "false",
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
};
