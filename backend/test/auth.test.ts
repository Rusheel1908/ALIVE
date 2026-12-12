import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { io as connect } from "socket.io-client";
import { AuthError, AuthService, type AuthOptions } from "../src/auth.js";
import { openDb } from "../src/db.js";
import { createAliveServer } from "../src/server.js";

const opts: AuthOptions = {
  otpDevCodes: true,
  autoApproveS: 0,
  sessionHours: 12,
  otpTtlS: 300,
  otpCooldownS: 30,
  otpPerHour: 5,
  otpMaxAttempts: 5,
  loginMaxAttempts: 5,
  loginLockS: 300,
};

function setup(over: Partial<AuthOptions> = {}) {
  let clock = 1_000_000;
  const auth = new AuthService(openDb(":memory:"), { ...opts, ...over }, () => clock);
  const advance = (ms: number) => (clock += ms);
  const otp = async (mobile: string, purpose: "register" | "reset_pin" | "change_mobile") => {
    const r = await auth.requestOtp(mobile, purpose);
    auth.verifyOtp(r.requestId, r.devCode);
    advance(opts.otpCooldownS * 1000);
    return r.requestId;
  };
  const register = async (mobile = "9876543210", employeeId = "emp1") =>
    auth.register({ fullName: "Asha", mobile, hospitalId: "victoria", employeeId, pin: "1234" }, await otp(mobile, "register"));
  return { auth, advance, otp, register };
}

const code = async (p: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof p === "function" ? p() : p);
  } catch (e) {
    if (e instanceof AuthError) return e.code;
    throw e;
  }
  return "no error";
};

test("register needs a verified OTP for that mobile, then waits for approval", async () => {
  const { auth, register } = setup();
  const r = await auth.requestOtp("9876543210", "register");
  assert.equal(await code(auth.register({ fullName: "A", mobile: "9876543210", hospitalId: "victoria", employeeId: "E", pin: "1234" }, r.requestId)), "otp_invalid");
  const d = await register("9123456780");
  assert.equal(d.approval, "pending");
  assert.equal(d.employeeId, "EMP1");
});

test("duplicates, bad input and unknown hospitals are refused", async () => {
  const { auth, register, otp } = setup();
  await register("9876543210", "E1");
  assert.equal(await code(register("9876543211", "e1")), "duplicate_employee");
  assert.equal(await code(register("9876543210", "E2")), "duplicate_mobile");
  assert.equal(await code(auth.requestOtp("12345", "register")), "invalid_mobile");
  assert.equal(
    await code(auth.register({ fullName: "A", mobile: "9000000001", hospitalId: "nowhere", employeeId: "E9", pin: "1234" }, await otp("9000000001", "register"))),
    "missing_fields",
  );
});

test("OTP: wrong code, expiry, attempt limit and request limits", async () => {
  const { auth, advance } = setup();
  const r = await auth.requestOtp("9876543210", "register");
  assert.throws(() => auth.verifyOtp(r.requestId, "nope"), { code: "otp_invalid" });
  await assert.rejects(auth.requestOtp("9876543210", "register"), { code: "too_many_requests" }); // cooldown
  for (let i = 0; i < 4; i++) assert.throws(() => auth.verifyOtp(r.requestId, "nope"));
  assert.throws(() => auth.verifyOtp(r.requestId, r.devCode), { code: "otp_invalid" }); // used up its attempts

  advance(31_000);
  const r2 = await auth.requestOtp("9876543210", "register");
  advance(301_000);
  assert.throws(() => auth.verifyOtp(r2.requestId, r2.devCode), { code: "otp_expired" });

  for (let i = 0; i < 3; i++) {
    advance(31_000);
    await auth.requestOtp("9876543210", "register");
  }
  advance(31_000);
  await assert.rejects(auth.requestOtp("9876543210", "register"), { code: "too_many_requests" }); // 5 per hour
});

test("login: wrong PIN locks after 5 tries, sessions work and expire", async () => {
  const { auth, advance, register } = setup();
  const d = await register();
  assert.equal(await code(auth.login("nobody", "1234")), "wrong_credentials");
  for (let i = 0; i < 4; i++) assert.equal(await code(auth.login("EMP1", "0000")), "wrong_credentials");
  assert.equal(await code(auth.login("EMP1", "0000")), "locked");
  assert.equal(await code(auth.login("EMP1", "1234")), "locked");
  advance(301_000);
  const { session, driver } = await auth.login(" emp1 ", "1234");
  assert.equal(driver.driverId, d.driverId);
  assert.equal(auth.session(session.token).driver.driverId, d.driverId);
  auth.logout(session.token);
  assert.throws(() => auth.session(session.token), { code: "unauthorized" });
  const again = await auth.login("EMP1", "1234");
  advance(12 * 3_600_000 + 1);
  assert.throws(() => auth.session(again.session.token), { code: "unauthorized" });
});

test("approval: masked without a session, admin approve or reject, optional auto-approve", async () => {
  const { auth, register } = setup();
  const d = await register();
  assert.equal(auth.checkApproval(d.driverId).mobile, "******3210");
  assert.equal(auth.checkApproval(d.driverId, true).mobile, "9876543210");
  assert.equal(auth.setApproval(d.driverId, "approved").approval, "approved");
  const { session } = await auth.login("EMP1", "1234");
  auth.setApproval(d.driverId, "rejected");
  assert.throws(() => auth.session(session.token), { code: "unauthorized" });
  assert.equal(await code(auth.login("EMP1", "1234")), "rejected");

  const auto = setup({ autoApproveS: 4 });
  const d2 = await auto.register();
  assert.equal(auto.auth.checkApproval(d2.driverId).approval, "pending");
  auto.advance(4_000);
  assert.equal(auto.auth.checkApproval(d2.driverId).approval, "approved");
});

test("reset PIN signs out every device; change mobile needs an OTP for the new number", async () => {
  const { auth, otp, register } = setup();
  const d = await register();
  const { session } = await auth.login("EMP1", "1234");
  assert.equal(await code(auth.resetPin("EMP1", "9000000000", await otp("9000000000", "reset_pin"), "5678")), "not_found");
  await auth.resetPin("EMP1", "9876543210", await otp("9876543210", "reset_pin"), "5678");
  assert.throws(() => auth.session(session.token), { code: "unauthorized" });
  await auth.login("EMP1", "5678");

  const wrongOtp = await otp("9222222222", "change_mobile");
  assert.throws(() => auth.changeMobile(d.driverId, "9111111111", wrongOtp), { code: "otp_invalid" });
  assert.equal(auth.changeMobile(d.driverId, "9111111111", await otp("9111111111", "change_mobile")).mobile, "9111111111");
  assert.equal(auth.updateName(d.driverId, "  Asha K ").fullName, "Asha K");
});

test("HTTP and socket: full sign-up, admin approval, and only approved sessions may connect", async (t) => {
  const { httpServer } = createAliveServer({ db: openDb(":memory:"), log: () => {}, adminKey: "secret" });
  await new Promise<void>((r) => httpServer.listen(0, r));
  t.after(() => new Promise<void>((r) => httpServer.close(() => r())));
  const base = `http://localhost:${(httpServer.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, { method, headers: { "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const canConnect = (auth: Record<string, string>) =>
    new Promise<boolean>((resolve) => {
      const s = connect(base, { auth, transports: ["websocket"], reconnection: false });
      s.on("connect", () => (s.close(), resolve(true)));
      s.on("connect_error", () => (s.close(), resolve(false)));
    });

  assert.equal((await call("GET", "/api/hospitals")).body.length, 16);
  const otp = await call("POST", "/api/auth/otp", { mobile: "9876543210", purpose: "register" });
  assert.equal(otp.status, 200);
  assert.equal((await call("POST", "/api/auth/otp/verify", { requestId: otp.body.requestId, code: "000000" })).body.error, "otp_invalid");
  await call("POST", "/api/auth/otp/verify", { requestId: otp.body.requestId, code: otp.body.devCode });
  const reg = await call("POST", "/api/auth/register", { fullName: "Asha", mobile: "9876543210", hospitalId: "victoria", employeeId: "E1", pin: "1234", otpRequestId: otp.body.requestId });
  const driverId = reg.body.driver.driverId;
  assert.equal(reg.body.driver.approval, "pending");

  const login = await call("POST", "/api/auth/login", { employeeId: "E1", pin: "1234" });
  const token = login.body.session.token;
  const bearer = { authorization: `Bearer ${token}` };
  assert.equal((await call("GET", "/api/auth/me", undefined, bearer)).body.driver.driverId, driverId);
  assert.equal((await call("GET", "/api/auth/me")).status, 401);
  assert.equal(await canConnect({ token, driverId }), false); // still pending

  assert.equal((await call("POST", `/api/admin/drivers/${driverId}/approve`, {}, { "x-admin-key": "wrong" })).status, 401);
  assert.equal((await call("GET", "/api/admin/drivers?approval=pending", undefined, { "x-admin-key": "secret" })).body.length, 1);
  await call("POST", `/api/admin/drivers/${driverId}/approve`, {}, { "x-admin-key": "secret" });
  assert.equal((await call("GET", `/api/auth/drivers/${driverId}/approval`)).body.driver.approval, "approved");

  assert.equal(await canConnect({ token, driverId }), true);
  assert.equal(await canConnect({ token, driverId: "drv_someoneelse" }), false);
  assert.equal(await canConnect({ token: "made-up", driverId }), false);

  assert.equal((await call("PATCH", "/api/auth/me", { fullName: "Asha K" }, bearer)).body.driver.fullName, "Asha K");
  await call("POST", "/api/auth/logout", {}, bearer);
  assert.equal(await canConnect({ token, driverId }), false);
});
