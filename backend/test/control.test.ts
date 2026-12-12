import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { io as connect, type Socket } from "socket.io-client";
import { openDb } from "../src/db.js";
import type { LogEntry } from "../src/liveLog.js";
import { createAliveServer } from "../src/server.js";

const once = <T>(s: Socket, event: string) => new Promise<T>((r) => s.once(event, r));

test("control room: needs the admin key, gets the log live, and the network switch cuts drivers off", async (t) => {
  const alive = createAliveServer({ db: openDb(":memory:"), adminKey: "secret" });
  await new Promise<void>((r) => alive.httpServer.listen(0, r));
  const base = `http://localhost:${(alive.httpServer.address() as AddressInfo).port}`;
  const sockets: Socket[] = [];
  t.after(() => {
    sockets.forEach((s) => s.close());
    alive.io.close();
  });
  const open = (path: string, auth: Record<string, string>, reconnect = false) => {
    const s = connect(base + path, {
      auth,
      forceNew: true, // own connection each, as on separate devices
      transports: ["websocket"],
      reconnection: reconnect,
      reconnectionDelay: 50,
      reconnectionDelayMax: 100,
      ...(path === "/control" ? { query: { role: "control" } } : {}),
    });
    sockets.push(s);
    return s;
  };
  const connects = (s: Socket) => new Promise<boolean>((r) => (s.once("connect", () => r(true)), s.once("connect_error", () => r(false))));

  // A signed-in, approved driver.
  const otp = await alive.auth.requestOtp("9876543210", "register");
  alive.auth.verifyOtp(otp.requestId, otp.devCode);
  const d = await alive.auth.register({ fullName: "A", mobile: "9876543210", hospitalId: "victoria", employeeId: "E1", pin: "1234" }, otp.requestId);
  alive.auth.setApproval(d.driverId, "approved");
  const { session } = await alive.auth.login("E1", "1234");
  const driverAuth = { token: session.token, driverId: d.driverId };

  assert.equal(await connects(open("/control", { adminKey: "wrong" })), false);
  const room = open("/control", { adminKey: "secret" });
  const backlog = once<LogEntry[]>(room, "log:backlog");
  assert.equal(await connects(room), true);
  assert.ok((await backlog).some((e) => e.kind === "auth" && e.text.includes("approved")));

  const driver = open("/", driverAuth, true); // retries like the app
  const seen = once<LogEntry>(room, "log");
  assert.equal(await connects(driver), true);
  assert.deepEqual([(await seen).kind, (await seen).driverId], ["driver", d.driverId]);

  // Switch off: the driver loses the link as in a real network fault, keeps retrying and fails;
  // the control room stays connected.
  const dropped = once<string>(driver, "disconnect");
  const state = await new Promise<{ online: boolean }>((r) => room.emit("network:set", false, r));
  assert.equal(state.online, false);
  assert.equal(await dropped, "transport close");
  await new Promise((r) => driver.io.once("reconnect_error", r)); // retrying, and failing while off
  assert.equal(driver.active, true, "the client still intends to reconnect");
  assert.equal(room.connected, true);

  // Switch on (over HTTP this time): the driver comes back by itself.
  const back = once(driver, "connect");
  const res = await fetch(`${base}/api/admin/network`, { method: "POST", headers: { "content-type": "application/json", "x-admin-key": "secret" }, body: '{"online":true}' });
  assert.equal(((await res.json()) as { online: boolean }).online, true);
  await back;
  assert.ok(alive.liveLog.recent().some((e) => e.kind === "network" && e.text.includes("OFF")));
});
