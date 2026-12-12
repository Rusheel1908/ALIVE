import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { AuthService, type AuthOptions } from "../src/auth.js";
import { openDb } from "../src/db.js";
import { DEMO_EMPLOYEE_ID, DEMO_MOBILE, seedDemoDriver } from "../src/demoDriver.js";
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
const on = { enabled: true, pin: "1234", production: false };

test("demo driver: off by default, refused in production or with a bad PIN", async () => {
  const db = openDb(":memory:");
  assert.equal(await seedDemoDriver(db, { ...on, enabled: false }), "off");
  assert.equal(await seedDemoDriver(db, { ...on, production: true }), "refused");
  assert.equal(await seedDemoDriver(db, { ...on, pin: "12" }), "refused");
  assert.equal(new AuthService(db, opts).listDrivers().length, 0);
});

test("demo driver: created approved on a fresh database, once, and can sign in", async () => {
  const db = openDb(":memory:");
  assert.equal(await seedDemoDriver(db, on), "created");
  assert.equal(await seedDemoDriver(db, { ...on, pin: "9999" }), "exists"); // a second startup changes nothing
  const auth = new AuthService(db, opts);
  const [d] = auth.listDrivers();
  assert.equal(auth.listDrivers().length, 1);
  assert.deepEqual(
    { employeeId: d.employeeId, fullName: d.fullName, hospitalId: d.hospitalId, mobile: d.mobile, approval: d.approval },
    { employeeId: DEMO_EMPLOYEE_ID, fullName: "Demo Driver", hospitalId: "victoria", mobile: DEMO_MOBILE, approval: "approved" },
  );
  assert.match(d.mobile, /^9000000\d{3}$/);
  const { driver } = await auth.login("demo001", "1234");
  assert.equal(driver.approval, "approved");
  await assert.rejects(auth.login("DEMO001", "9999"), { code: "wrong_credentials" });
});

test("login: unknown ID and wrong PIN give the same status and body, then the right PIN works", async () => {
  const db = openDb(":memory:");
  await seedDemoDriver(db, on);
  const { httpServer } = createAliveServer({ db, log: () => {}, adminKey: "secret" });
  await new Promise<void>((r) => httpServer.listen(0, r));
  const base = `http://localhost:${(httpServer.address() as AddressInfo).port}`;
  const login = async (employeeId: string, pin: string) => {
    const res = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ employeeId, pin }) });
    return { status: res.status, body: await res.json() };
  };
  try {
    const unknownId = await login("NOBODY99", "1234");
    const wrongPin = await login("DEMO001", "0000");
    assert.deepEqual(unknownId, { status: 401, body: { error: "wrong_credentials" } });
    assert.deepEqual(wrongPin, unknownId);
    const ok = await login("DEMO001", "1234");
    assert.equal(ok.status, 200);
    assert.equal(ok.body.driver.employeeId, "DEMO001");

    // The good login reset the counter: 4 more wrong PINs still do not lock (limit is 5 in a row).
    for (let i = 0; i < 4; i++) assert.equal((await login("DEMO001", "0000")).body.error, "wrong_credentials");
    assert.equal((await login("DEMO001", "1234")).status, 200);
  } finally {
    httpServer.close();
  }
});
